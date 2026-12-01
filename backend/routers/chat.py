from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from typing import Dict, List, Optional
import json
import time
import uuid
from database import conversation_title, get_db, SessionLocal
from models import ChatFolder, Conversation, Document, ChatMessage, User
from schemas import ChatRequest, ChatResponse, ChatMessage as ChatMessageSchema
from services.rag_service import rag_service, format_sources, balanced_collection_sources
from services.document_service import collection_source_names
from services.groq_service import (
    chat_with_document,
    chat_with_knowledge_base,
    build_document_messages,
    build_knowledge_base_messages,
    normalize_citations,
    AIServiceError
)
from services.streaming import stream_answer, streaming_response
from services.auth_service import get_current_user, get_user_document

router = APIRouter(prefix="/api/chat", tags=["chat"])


def save_exchange(
    db: Session,
    user_id: str,
    document_id: Optional[str],
    user_text: str,
    model_text: str,
    is_knowledge_base: bool,
    sources: Optional[List[Dict]] = None,
    persona: Optional[str] = None,
    conversation_id: Optional[str] = None,
) -> str:
    """Persist a user message and the model's reply (with its cited sources); return the model message ID."""
    now_ms = int(time.time() * 1000)
    model_msg_id = f"{uuid.uuid4().hex}_model"

    db.add(ChatMessage(
        id=f"{uuid.uuid4().hex}_user",
        document_id=document_id,
        user_id=user_id,
        role="user",
        text=user_text,
        timestamp=now_ms,
        is_knowledge_base=is_knowledge_base,
        conversation_id=conversation_id,
    ))
    db.add(ChatMessage(
        id=model_msg_id,
        document_id=document_id,
        user_id=user_id,
        role="model",
        text=normalize_citations(model_text),
        timestamp=now_ms + 1,
        is_knowledge_base=is_knowledge_base,
        sources=json.dumps(sources) if sources else None,
        persona=persona,
        conversation_id=conversation_id,
    ))
    if conversation_id:
        db.query(Conversation).filter(Conversation.id == conversation_id).update({Conversation.updated_at: now_ms + 1})
    db.commit()
    return model_msg_id


def conversation_to_dict(c: Conversation) -> Dict:
    return {
        "id": c.id,
        "title": c.title,
        "document_id": "ALL" if c.is_knowledge_base else c.document_id,
        "folder_id": c.folder_id,
        "created_at": c.created_at,
        "updated_at": c.updated_at,
    }


def resolve_conversation(db: Session, user: User, request: ChatRequest, document_id: Optional[str]) -> Conversation:
    """
    The chat thread a message goes into: the one the client names, a new one ("New chat"),
    or - for clients that don't send either - the latest chat about this document.
    """
    is_kb = document_id is None
    if request.conversation_id and not request.new_conversation:
        conversation = db.query(Conversation).filter(
            Conversation.id == request.conversation_id, Conversation.user_id == user.id).first()
        if conversation is None:
            raise HTTPException(status_code=404, detail="Chat not found")
        if conversation.is_knowledge_base != is_kb or (not is_kb and conversation.document_id != document_id):
            raise HTTPException(status_code=400, detail="This chat belongs to a different document. Start a new chat.")
        return conversation
    if not request.new_conversation:
        latest = db.query(Conversation).filter(
            Conversation.user_id == user.id, Conversation.is_knowledge_base == is_kb,
            Conversation.document_id == document_id if not is_kb else Conversation.document_id.is_(None),
        ).order_by(Conversation.updated_at.desc()).first()
        if latest:
            return latest
    now = int(time.time() * 1000)
    conversation = Conversation(id=uuid.uuid4().hex, user_id=user.id, document_id=document_id, is_knowledge_base=is_kb,
                                title=conversation_title(request.message), folder_id=None, created_at=now, updated_at=now)
    db.add(conversation)
    db.commit()
    db.refresh(conversation)
    return conversation


# How each AI personality answers in a one-to-one chat
CHAT_PERSONAS = {
    "explainer": ("Maya", "You are Maya, the Explainer: you explain clearly and patiently, step by step, "
                  "with a concrete example or analogy, then check understanding with one short question."),
    "skeptic": ("Leo", "You are Leo, the Skeptic: you answer accurately, then question assumptions - ask 'how do we know?', "
                "point out weak evidence or common misconceptions, and challenge the student's claims politely."),
    "novice": ("Zoe", "You are Zoe, the Curious Beginner learning alongside the student: explain in very simple words, "
               "admit what is tricky, and ask the student to explain one part back to you in their own words."),
    "devil": ("Omar", "You are Omar, the Devil's Advocate: give the answer, then argue an opposite or alternative view "
              "to stress-test it, and ask the student to defend their position with evidence from the document."),
}


def with_persona(messages: List[Dict], persona: Optional[str]) -> List[Dict]:
    """Give the system prompt one of the AI personalities (sources and citations rules stay the same)."""
    if persona not in CHAT_PERSONAS or not messages:
        return messages
    name, style = CHAT_PERSONAS[persona]
    first = dict(messages[0])
    first["content"] = (f"{first['content']}\n\nPERSONALITY: {style} Stay accurate and grounded in the provided sources, "
                        f"keep citing them as [n], speak in first person as {name}, and keep the reply focused.")
    return [first] + messages[1:]


def get_chat_document(db: Session, user: User, document_id: Optional[str]) -> Document:
    if not document_id:
        raise HTTPException(status_code=400, detail="document_id is required")
    return get_user_document(db, user, document_id)


def all_document_ids(db: Session, user: User) -> List[str]:
    rows = db.query(Document.id, Document.type).filter(Document.user_id == user.id).all()
    # Collections repeat their source files' text; searching both would fill the answer's
    # source slots with duplicates, so they're only searched when there's nothing else
    ids = [doc_id for doc_id, doc_type in rows if doc_type != "collection"] or [doc_id for doc_id, _ in rows]
    if not ids:
        raise HTTPException(status_code=400, detail="No documents in knowledge base")
    return ids


def retrieval_query(request: ChatRequest) -> str:
    """
    Text to search the documents with. Follow-ups like "explain more" or "only the second file"
    say little on their own, so the previous question is searched together with the new one.
    """
    previous = next((str(m.get("text") or "") for m in reversed(request.history or [])
                     if isinstance(m, dict) and m.get("role") == "user" and str(m.get("text") or "").strip()), "")
    return f"{previous[:300]}\n{request.message}" if previous else request.message


async def document_sources(query: str, document: Document) -> List[Dict]:
    """Sources for a question about one document; collections get passages from every file in them."""
    names = collection_source_names(document.content) if document.type == "collection" else []
    if len(names) > 1:
        sources = await run_in_threadpool(balanced_collection_sources, query, document.id, names)
        if sources:
            return sources
    return await find_sources(query, [document.id])


async def find_sources(query: str, document_ids: List[str]) -> List[Dict]:
    # Embedding is CPU-bound, run it off the event loop
    return await run_in_threadpool(rag_service.get_sources, query, document_ids)


@router.post("/document", response_model=ChatResponse)
async def chat_document(
    request: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Answer a question about one document. The closest chunks from the vector store are sent
    to the LLM as numbered sources, so the reply can cite them as [1], [2]..."""
    document = get_chat_document(db, user, request.document_id)
    conversation = resolve_conversation(db, user, request, document.id)
    sources = await document_sources(retrieval_query(request), document)

    try:
        response_text = await chat_with_document(
            history=request.history,
            content=document.content,
            message=request.message,
            rag_context=format_sources(sources)
        )
    except AIServiceError as e:
        raise HTTPException(status_code=502, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Chat error: {str(e)}")

    response_text = normalize_citations(response_text)
    model_msg_id = save_exchange(db, user.id, document.id, request.message, response_text, False, sources,
                                 conversation_id=conversation.id)
    return ChatResponse(message=response_text, chat_id=model_msg_id, conversation_id=conversation.id)


@router.post("/knowledge-base", response_model=ChatResponse)
async def chat_knowledge_base(
    request: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Chat with all documents (knowledge base) using RAG."""
    conversation = resolve_conversation(db, user, request, None)
    sources = await find_sources(retrieval_query(request), all_document_ids(db, user))

    try:
        response_text = await chat_with_knowledge_base(
            history=request.history,
            message=request.message,
            rag_context=format_sources(sources, include_titles=True)
        )
    except AIServiceError as e:
        raise HTTPException(status_code=502, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Chat error: {str(e)}")

    response_text = normalize_citations(response_text)
    model_msg_id = save_exchange(db, user.id, None, request.message, response_text, True, sources,
                                 conversation_id=conversation.id)
    return ChatResponse(message=response_text, chat_id=model_msg_id, conversation_id=conversation.id)


def _persist_callback(user_id: str, document_id: Optional[str], user_text: str, is_knowledge_base: bool, sources: List[Dict],
                      persona: Optional[str] = None, conversation_id: Optional[str] = None):
    """Save the streamed exchange with a fresh session (the request-scoped one may be closed by then)."""
    def persist(text: str) -> Optional[str]:
        db = SessionLocal()
        try:
            return save_exchange(db, user_id, document_id, user_text, text, is_knowledge_base, sources, persona,
                                 conversation_id=conversation_id)
        finally:
            db.close()
    return persist


@router.post("/document/stream")
async def chat_document_stream(
    request: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Chat with a specific document, streaming NDJSON events:
    {"type": "sources", "sources": [...]} first, then deltas, then done/error.
    """
    document = get_chat_document(db, user, request.document_id)
    conversation = resolve_conversation(db, user, request, document.id)
    sources = await document_sources(retrieval_query(request), document)
    messages = with_persona(build_document_messages(request.history, document.content, request.message, format_sources(sources)), request.persona)

    return streaming_response(stream_answer(
        messages,
        on_finish=_persist_callback(user.id, document.id, request.message, False, sources, request.persona, conversation.id),
        prelude=[{"type": "conversation", "conversation": conversation_to_dict(conversation)}, {"type": "sources", "sources": sources}],
    ))


@router.post("/knowledge-base/stream")
async def chat_knowledge_base_stream(
    request: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Chat with all documents (knowledge base), streaming NDJSON events with sources first."""
    conversation = resolve_conversation(db, user, request, None)
    sources = await find_sources(retrieval_query(request), all_document_ids(db, user))
    messages = with_persona(build_knowledge_base_messages(request.history, request.message, format_sources(sources, include_titles=True)), request.persona)

    return streaming_response(stream_answer(
        messages,
        on_finish=_persist_callback(user.id, None, request.message, True, sources, request.persona, conversation.id),
        prelude=[{"type": "conversation", "conversation": conversation_to_dict(conversation)}, {"type": "sources", "sources": sources}],
    ))


def _to_schema(messages: List[ChatMessage]) -> List[ChatMessageSchema]:
    return [
        ChatMessageSchema(
            id=msg.id,
            role=msg.role,
            text=msg.text,
            timestamp=msg.timestamp,
            sources=json.loads(msg.sources) if msg.sources else None,
            persona=getattr(msg, "persona", None),
        )
        for msg in messages
    ]


@router.get("/history", response_model=List[ChatMessageSchema])
def get_knowledge_base_history(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get knowledge base chat history."""
    messages = db.query(ChatMessage).filter(
        ChatMessage.is_knowledge_base == True,
        ChatMessage.user_id == user.id
    ).order_by(ChatMessage.timestamp).all()

    return _to_schema(messages)


@router.get("/history/{doc_id}", response_model=List[ChatMessageSchema])
def get_chat_history(
    doc_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get chat history for a document."""
    get_user_document(db, user, doc_id)
    messages = db.query(ChatMessage).filter(
        ChatMessage.document_id == doc_id,
        ChatMessage.user_id == user.id
    ).order_by(ChatMessage.timestamp).all()

    return _to_schema(messages)


# ---------------------------------------------------------------------------------------------
# Sidebar: chat threads and folders (like ChatGPT / Claude)
# ---------------------------------------------------------------------------------------------

class ConversationUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    folder_id: Optional[str] = None  # send null to take the chat out of its folder


class FolderRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)


def _owned_conversation(db: Session, user: User, conversation_id: str) -> Conversation:
    conversation = db.query(Conversation).filter(Conversation.id == conversation_id, Conversation.user_id == user.id).first()
    if conversation is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    return conversation


def _owned_folder(db: Session, user: User, folder_id: str) -> ChatFolder:
    folder = db.query(ChatFolder).filter(ChatFolder.id == folder_id, ChatFolder.user_id == user.id).first()
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found")
    return folder


@router.get("/sidebar")
def chat_sidebar(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The user's folders and chats (newest first) for the sidebar."""
    doc_titles = {d.id: d.title for d in db.query(Document.id, Document.title).filter(Document.user_id == user.id).all()}
    conversations = db.query(Conversation).filter(Conversation.user_id == user.id).order_by(Conversation.updated_at.desc()).all()
    folders = db.query(ChatFolder).filter(ChatFolder.user_id == user.id).order_by(ChatFolder.created_at).all()
    items = []
    for c in conversations:
        if not c.is_knowledge_base and c.document_id not in doc_titles:
            continue  # its document was deleted
        item = conversation_to_dict(c)
        item["document_title"] = "All documents" if c.is_knowledge_base else doc_titles[c.document_id]
        items.append(item)
    return {"folders": [{"id": f.id, "name": f.name} for f in folders], "conversations": items}


@router.get("/conversations/{conversation_id}/messages", response_model=List[ChatMessageSchema])
def conversation_messages(conversation_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _owned_conversation(db, user, conversation_id)
    messages = db.query(ChatMessage).filter(ChatMessage.conversation_id == conversation_id).order_by(ChatMessage.timestamp).all()
    return _to_schema(messages)


@router.patch("/conversations/{conversation_id}")
def update_conversation(conversation_id: str, request: ConversationUpdate, user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)):
    """Rename a chat and/or move it into (or out of) a folder."""
    conversation = _owned_conversation(db, user, conversation_id)
    if request.title is not None:
        conversation.title = " ".join(request.title.split())[:120] or conversation.title
    if "folder_id" in request.model_fields_set:
        if request.folder_id:
            _owned_folder(db, user, request.folder_id)
        conversation.folder_id = request.folder_id or None
    db.commit()
    return conversation_to_dict(conversation)


@router.delete("/conversations/{conversation_id}")
def delete_conversation(conversation_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    conversation = _owned_conversation(db, user, conversation_id)
    db.query(ChatMessage).filter(ChatMessage.conversation_id == conversation.id).delete(synchronize_session=False)
    db.delete(conversation)
    db.commit()
    return {"message": "Chat deleted"}


@router.post("/folders")
def create_folder(request: FolderRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    folder = ChatFolder(id=uuid.uuid4().hex, user_id=user.id, name=" ".join(request.name.split()), created_at=int(time.time() * 1000))
    db.add(folder)
    db.commit()
    return {"id": folder.id, "name": folder.name}


@router.patch("/folders/{folder_id}")
def rename_folder(folder_id: str, request: FolderRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    folder = _owned_folder(db, user, folder_id)
    folder.name = " ".join(request.name.split())
    db.commit()
    return {"id": folder.id, "name": folder.name}


@router.delete("/folders/{folder_id}")
def delete_folder(folder_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Delete a folder; its chats are kept and move out of it."""
    folder = _owned_folder(db, user, folder_id)
    db.query(Conversation).filter(Conversation.folder_id == folder.id).update({Conversation.folder_id: None}, synchronize_session=False)
    db.delete(folder)
    db.commit()
    return {"message": "Folder deleted"}
