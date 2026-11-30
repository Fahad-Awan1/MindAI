from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, UploadFile, File
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from typing import List
import os
import time
import uuid
from database import SessionLocal, get_db
from models import Document, QuestionBankItem, User
from schemas import DocumentResponse, CombineDocumentsRequest
from services.document_service import process_document, delete_file, get_file_base64, extract_segments, document_segments, build_collection_content
from services.indexing import index_segments
from routers.audio import delete_overview_audio
from services.rag_service import rag_service
from services.groq_service import generate_summary
from services.auth_service import get_current_user, get_user_document

router = APIRouter(prefix="/api/documents", tags=["documents"])

# Supported file extensions mapped to document types
SUPPORTED_TYPES = {
    '.txt': 'text',
    '.md': 'markdown',
    '.pdf': 'pdf',
    '.docx': 'docx',
    '.pptx': 'pptx',
}

MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB


def to_response(document: Document, include_file_data: bool = False) -> DocumentResponse:
    """Build a DocumentResponse from a Document row."""
    doc_data = {
        "id": document.id,
        "title": document.title,
        "content": document.content or "",
        "type": document.type,
        "created_at": document.created_at,
        "summary": document.summary
    }

    # Only include the (potentially large) base64 file payload when explicitly requested
    if include_file_data and document.file_path and document.mime_type:
        base64_data = get_file_base64(document.file_path)
        if base64_data:
            doc_data["inline_data"] = {
                "data": base64_data,
                "mime_type": document.mime_type
            }

    return DocumentResponse(**doc_data)


@router.post("/upload", response_model=DocumentResponse)
async def upload_document(
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Upload and process a document.

    Flow:
    1. Identify file type (PDF, DOCX, TXT, etc.) and reject unsupported files.
    2. Read file content from the upload stream.
    3. Process content using `process_document` (extract text, save local copy).
    4. Create a database record for the document.
    5. Add the document to the RAG vector database.
    6. Generate a summary using the LLM.
    7. Return the document metadata and content to the client.
    """
    filename = file.filename or ""
    extension = os.path.splitext(filename.lower())[1]
    file_type = SUPPORTED_TYPES.get(extension)
    if not file_type:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type. Please upload a PDF, DOCX, PPTX, TXT or MD file."
        )

    file_path = None
    try:
        # Read file content
        file_content = await file.read()
        if not file_content:
            raise HTTPException(status_code=400, detail="The uploaded file is empty.")
        if len(file_content) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="File is too large (max 50 MB).")

        # Process document (CPU-bound, run off the event loop)
        text_content, file_path = await run_in_threadpool(process_document, file_content, file_type)

        # Create document record
        now_ms = int(time.time() * 1000)
        doc_id = uuid.uuid4().hex
        document = Document(
            id=doc_id,
            user_id=user.id,
            title=filename,
            content=text_content,
            file_path=file_path,
            mime_type=file.content_type if file_type not in ['text', 'markdown'] else None,
            type=file_type,
            created_at=now_ms,
            summary="Generating summary..."
        )

        db.add(document)
        db.commit()
        db.refresh(document)
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        if file_path:
            delete_file(file_path)
        print(f"Error uploading document: {e}")
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Failed to upload document: {str(e)}")

    # Add to RAG vector database with page/slide/section labels for citations
    # (parsing and embedding are CPU-bound, so run them off the event loop)
    if text_content:
        try:
            segments = await run_in_threadpool(extract_segments, file_content, file_type, text_content)
            await run_in_threadpool(index_segments, document, segments)
        except Exception as e:
            print(f"Error adding to RAG: {e}")

    # Generate summary
    try:
        document.summary = await generate_summary(text_content)
    except Exception as e:
        print(f"Error generating summary: {e}")
        document.summary = "Summary generation failed."
    db.commit()
    db.refresh(document)

    return to_response(document)


@router.post("/combine", response_model=DocumentResponse)
async def combine_documents(
    request: CombineDocumentsRequest,
    background_tasks: BackgroundTasks,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Combine several documents (e.g. a whole semester's lecture slides) into one collection.

    The collection is a normal document of type "collection", so every AI tool - quiz, exam paper,
    flashcards, study plan, mind map, chat - works across all of its files. Its text is a copy,
    so deleting a source file later doesn't change the collection.
    """
    ids = list(dict.fromkeys(request.document_ids))
    if len(ids) < 2:
        raise HTTPException(status_code=400, detail="Choose at least two documents to combine.")
    sources = [get_user_document(db, user, doc_id) for doc_id in ids]
    readable = [d for d in sources if (d.content or "").strip()]
    if len(readable) < 2:
        raise HTTPException(
            status_code=422,
            detail="At least two of the chosen documents need readable text (scanned or image-only files can't be combined)."
        )

    content = await run_in_threadpool(build_collection_content, readable)
    title = (request.title or "").strip() or f"{readable[0].title} + {len(readable) - 1} more"
    document = Document(
        id=uuid.uuid4().hex,
        user_id=user.id,
        title=title,
        content=content,
        file_path=None,
        mime_type=None,
        type="collection",
        created_at=int(time.time() * 1000),
        summary="Generating summary..."
    )
    db.add(document)
    db.commit()
    db.refresh(document)

    # Indexing and the summary can take a while for many large files, so they run after the
    # response is sent (a long request would be cut off by the tunnel and a retry would duplicate it)
    background_tasks.add_task(_finish_collection, document.id, [d.title for d in readable])
    return to_response(document)


async def _finish_collection(document_id: str, source_titles: List[str]) -> None:
    """Index a new collection for chat citations ("Lecture 3.pptx · Slide 4") and write its summary."""
    db = SessionLocal()
    try:
        document = db.query(Document).filter(Document.id == document_id).first()
        if not document:
            return
        try:
            segments = await run_in_threadpool(document_segments, document)
            await run_in_threadpool(index_segments, document, segments)
        except Exception as e:
            print(f"Error adding collection to RAG: {e}")
        try:
            summary = await generate_summary(document.content)
        except Exception as e:
            print(f"Error generating collection summary: {e}")
            summary = "Combined from: " + "; ".join(source_titles)
        # The collection may have been deleted meanwhile
        if db.query(Document).filter(Document.id == document_id).first():
            document.summary = summary
            db.commit()
    finally:
        db.close()


@router.get("", response_model=List[DocumentResponse])
def get_documents(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get the user's documents (without file payloads, to keep the response small)."""
    documents = db.query(Document).filter(Document.user_id == user.id).order_by(Document.created_at.desc()).all()
    return [to_response(doc) for doc in documents]


@router.get("/{doc_id}", response_model=DocumentResponse)
def get_document(
    doc_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get a specific document, including the original file data for binary files."""
    document = get_user_document(db, user, doc_id)
    return to_response(document, include_file_data=True)


@router.delete("/{doc_id}")
def delete_document(
    doc_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Delete a document."""
    document = get_user_document(db, user, doc_id)

    # Delete from RAG database
    try:
        rag_service.delete_document(doc_id)
    except Exception as e:
        print(f"Error deleting from RAG: {e}")

    # Delete rendered audio overviews and the original file
    for study_set in document.study_sets:
        delete_overview_audio(study_set)
    if document.file_path:
        delete_file(document.file_path)

    # Its question-bank items too, so bank quizzes ("shuffle", "missed", "due") don't keep serving them
    db.query(QuestionBankItem).filter(QuestionBankItem.user_id == user.id, QuestionBankItem.document_id == doc_id).delete(synchronize_session=False)

    # Delete from database (chat messages are removed via cascade)
    db.delete(document)
    db.commit()

    return {"message": "Document deleted successfully"}


@router.get("/{doc_id}/segments")
async def get_document_segments(doc_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The document's text split into labelled parts (pages, slides, sections) for the reader."""
    document = get_user_document(db, user, doc_id)
    segments = await run_in_threadpool(document_segments, document)
    return [{"index": i, "label": label, "text": text} for i, (label, text) in enumerate(segments)]
