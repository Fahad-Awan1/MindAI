import os
import base64
import re
import uuid
from typing import Optional
from PyPDF2 import PdfReader
from docx import Document as DocxDocument
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from io import BytesIO
from config import get_settings, BASE_DIR, resolve_path

settings = get_settings()


def ensure_upload_dir():
    """Ensure upload directory exists."""
    os.makedirs(settings.resolved_upload_dir, exist_ok=True)


def resolve_stored_path(file_path: str) -> str:
    """
    Resolve a stored file path to an absolute path.

    Paths are stored relative to the backend directory (e.g. "./uploads/x.pdf")
    so the project keeps working if it is moved or the server is started from
    a different working directory.
    """
    return resolve_path(file_path)


def extract_text_from_pdf(file_data: bytes) -> str:
    """Extract text from PDF file."""
    try:
        pdf_reader = PdfReader(BytesIO(file_data))
        pages = []
        for page in pdf_reader.pages:
            try:
                # extract_text() can return None for pages without a text layer
                pages.append(page.extract_text() or "")
            except Exception as e:
                print(f"Error extracting text from PDF page: {e}")
        return "\n".join(pages).strip()
    except Exception as e:
        print(f"Error extracting PDF text: {e}")
        return ""


def extract_text_from_docx(file_data: bytes) -> str:
    """Extract text from DOCX file (paragraphs and tables)."""
    try:
        doc = DocxDocument(BytesIO(file_data))
        parts = [paragraph.text for paragraph in doc.paragraphs if paragraph.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if cells:
                    parts.append(" | ".join(cells))
        return "\n".join(parts).strip()
    except Exception as e:
        print(f"Error extracting DOCX text: {e}")
        return ""


def _extract_shape_text(shape) -> list[str]:
    """Recursively extract text from a PPTX shape (handles groups and tables)."""
    texts = []
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        for sub_shape in shape.shapes:
            texts.extend(_extract_shape_text(sub_shape))
    elif getattr(shape, "has_table", False) and shape.has_table:
        for row in shape.table.rows:
            cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
            if cells:
                texts.append(" | ".join(cells))
    elif getattr(shape, "has_text_frame", False) and shape.has_text_frame:
        if shape.text_frame.text.strip():
            texts.append(shape.text_frame.text)
    return texts


def extract_text_from_pptx(file_data: bytes) -> str:
    """Extract text from PPTX file."""
    try:
        prs = Presentation(BytesIO(file_data))
        parts = []
        for slide in prs.slides:
            for shape in slide.shapes:
                parts.extend(_extract_shape_text(shape))
        return "\n".join(parts).strip()
    except Exception as e:
        print(f"Error extracting PPTX text: {e}")
        return ""


def process_document(file_content: bytes, file_type: str) -> tuple[str, Optional[str]]:
    """Extract the text of an uploaded file. Binary files (PDF, DOCX, PPTX) are also saved to disk;
    returns (text, file_path)."""
    if file_type in ['text', 'markdown']:
        # Text files - decode directly (utf-8-sig strips a BOM if present)
        try:
            return file_content.decode('utf-8-sig'), None
        except UnicodeDecodeError:
            # Fall back to latin-1, which can decode any byte sequence
            return file_content.decode('latin-1'), None

    extractors = {
        'pdf': extract_text_from_pdf,
        'docx': extract_text_from_docx,
        'pptx': extract_text_from_pptx,
    }
    extractor = extractors.get(file_type)
    if extractor is None:
        return "", None

    text_content = extractor(file_content)
    file_path = save_binary_file(file_content, file_type)
    return text_content, file_path


def save_binary_file(file_content: bytes, file_type: str) -> str:
    """Save binary file to disk and return its path (relative to the backend dir)."""
    ensure_upload_dir()
    filename = f"{uuid.uuid4().hex}.{file_type}"
    abs_path = os.path.join(settings.resolved_upload_dir, filename)

    with open(abs_path, 'wb') as f:
        f.write(file_content)

    try:
        rel = os.path.relpath(abs_path, BASE_DIR)
        if not rel.startswith(".."):
            return "./" + rel.replace(os.sep, "/")
    except ValueError:
        # Different drive on Windows - fall back to absolute path
        pass
    return abs_path


def load_binary_file(file_path: str) -> Optional[bytes]:
    """Load binary file from disk."""
    try:
        with open(resolve_stored_path(file_path), 'rb') as f:
            return f.read()
    except Exception as e:
        print(f"Error loading file: {e}")
        return None


def get_file_base64(file_path: str) -> Optional[str]:
    """Get base64 encoded file data."""
    file_data = load_binary_file(file_path)
    if file_data:
        return base64.b64encode(file_data).decode('utf-8')
    return None


def delete_file(file_path: str):
    """Delete file from disk."""
    try:
        abs_path = resolve_stored_path(file_path)
        if os.path.exists(abs_path):
            os.remove(abs_path)
    except Exception as e:
        print(f"Error deleting file: {e}")


# ---------------------------------------------------------------------------
# Segments: the document split into labelled parts (pages, slides, sections)
# so citations can point to where a passage came from.
# ---------------------------------------------------------------------------

Segment = tuple  # (label: Optional[str], text: str)


def _pdf_segments(file_data: bytes) -> list:
    reader = PdfReader(BytesIO(file_data))
    segments = []
    for i, page in enumerate(reader.pages, start=1):
        try:
            text = (page.extract_text() or "").strip()
        except Exception as e:
            print(f"Error extracting text from PDF page {i}: {e}")
            text = ""
        if text:
            segments.append((f"Page {i}", text))
    return segments


def _pptx_segments(file_data: bytes) -> list:
    prs = Presentation(BytesIO(file_data))
    segments = []
    for i, slide in enumerate(prs.slides, start=1):
        parts = []
        for shape in slide.shapes:
            parts.extend(_extract_shape_text(shape))
        text = "\n".join(parts).strip()
        if text:
            segments.append((f"Slide {i}", text))
    return segments


def _docx_segments(file_data: bytes) -> list:
    doc = DocxDocument(BytesIO(file_data))
    segments = []
    label, lines = None, []
    for paragraph in doc.paragraphs:
        text = paragraph.text.strip()
        if not text:
            continue
        style = (paragraph.style.name or "") if paragraph.style is not None else ""
        if style.startswith("Heading") or style == "Title":
            if lines:
                segments.append((label, "\n".join(lines)))
            label, lines = text[:80], [text]
        else:
            lines.append(text)
    if lines:
        segments.append((label, "\n".join(lines)))
    table_rows = []
    for table in doc.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
            if cells:
                table_rows.append(" | ".join(cells))
    if table_rows:
        segments.append(("Tables", "\n".join(table_rows)))
    return segments


def _text_segments(text: str) -> list:
    """Split Markdown/plain text at headings ('# ...')."""
    segments = []
    label, lines = None, []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            if any(l.strip() for l in lines):
                segments.append((label, "\n".join(lines).strip()))
            label, lines = stripped.lstrip("#").strip().removeprefix("📄").strip()[:80] or None, [line]
        else:
            lines.append(line)
    if any(l.strip() for l in lines):
        segments.append((label, "\n".join(lines).strip()))
    return segments


def extract_segments(file_content: bytes, file_type: str, fallback_text: str = "") -> list:
    """Labelled segments of a document; falls back to `fallback_text` as a single segment."""
    try:
        if file_type == "pdf":
            segments = _pdf_segments(file_content)
        elif file_type == "pptx":
            segments = _pptx_segments(file_content)
        elif file_type == "docx":
            segments = _docx_segments(file_content)
        else:
            segments = _text_segments(file_content.decode("utf-8-sig", errors="replace"))
    except Exception as e:
        print(f"Error extracting segments: {e}")
        segments = []
    if not segments and fallback_text.strip():
        segments = [(None, fallback_text.strip())]
    return segments


def document_segments(document) -> list:
    """Segments for a stored Document (re-reads the original file for PDF/DOCX/PPTX)."""
    if document.file_path and document.type in ("pdf", "docx", "pptx"):
        data = load_binary_file(document.file_path)
        if data:
            return extract_segments(data, document.type, document.content or "")
    return extract_segments((document.content or "").encode("utf-8"), "text", document.content or "")


def segments_to_text(segments: list) -> str:
    return "\n\n".join(text for _, text in segments).strip()


# ---------------------------------------------------------------------------
# Collections: several documents combined into one, so every AI tool (quiz, exam,
# flashcards, study plan, mind map, chat...) can work across a whole course.
# ---------------------------------------------------------------------------

# Each source file in a collection starts with a heading that begins with this marker.
# The text-segment splitter turns every "# ..." line into a labelled part, so citations
# read like "Lecture 3.pptx · Slide 4", and `fit_content` uses the marker to give every
# file a fair share of the text sent to the AI.
COLLECTION_SOURCE_MARK = "# 📄 "
_LABEL_TITLE_CHARS = 50
_NOTE_NAMES = 30          # file names listed in the note sent to the AI
_MIN_PART_CHARS = 250     # smallest useful excerpt per file
_UNUSABLE_SUMMARIES = {"generating summary...", "summary generation failed."}


def _short_title(title: str) -> str:
    title = " ".join((title or "Untitled").split())
    return title if len(title) <= _LABEL_TITLE_CHARS else title[:_LABEL_TITLE_CHARS - 1] + "…"


def _source_block(document) -> str:
    """One source document as headed parts: its summary first, then its pages/slides/sections."""
    if document.type == "collection":
        # Already made of marked sources - keep them as separate files
        return (document.content or "").strip()

    title = _short_title(document.title)
    parts = []
    summary = (document.summary or "").strip()
    if summary and summary.lower() not in _UNUSABLE_SUMMARIES and not summary.lower().startswith("no text could be extracted"):
        parts.append(("Overview", summary))
    for label, text in document_segments(document):
        text = (text or "").strip()
        if text.startswith("#"):
            # Markdown sections begin with their own heading; it is replaced by "Title · Label" below
            text = text.split("\n", 1)[1].strip() if "\n" in text else ""
        if text:
            parts.append((label, text))

    lines = []
    for i, (label, text) in enumerate(parts):
        heading = f"{title} · {label}" if label else title
        lines.append(f"{COLLECTION_SOURCE_MARK if i == 0 else '# '}{heading}\n{text}")
    return "\n\n".join(lines)


def build_collection_content(documents) -> str:
    """Text of a collection: every source document, each starting with a marked heading."""
    blocks = [_source_block(d) for d in documents]
    return "\n\n".join(b for b in blocks if b)


def _collection_parts(content: str) -> list:
    return [p.strip() for p in re.split(r"(?m)^(?=# 📄 )", content) if p.strip()]


def _part_name(part: str) -> str:
    first_line = part.splitlines()[0][len(COLLECTION_SOURCE_MARK):]
    return first_line.split(" · ")[0].strip()


def collection_source_names(content: Optional[str]) -> list:
    """Names of the files in a collection (empty for an ordinary document)."""
    content = content or ""
    if not content.startswith(COLLECTION_SOURCE_MARK):
        return []
    return list(dict.fromkeys(_part_name(p) for p in _collection_parts(content)))


def _sample(text: str, budget: int, windows: int = 3) -> str:
    """At most ~`budget` characters of `text`: its start (heading + overview) and evenly spread excerpts."""
    if len(text) <= budget:
        return text
    head_len = budget // 2
    head, rest = text[:head_len], text[head_len:]
    width = max(80, (budget - head_len) // windows)
    if len(rest) <= width * windows:
        return head + rest[:budget - head_len]
    span = len(rest) - width
    excerpts = [rest[round(i * span / (windows - 1)):][:width] for i in range(windows)]
    return head + "\n…\n" + "\n…\n".join(e.strip() for e in excerpts)


def fit_content(content: Optional[str], limit: int) -> str:
    """
    Up to `limit` characters of a document for an AI prompt.

    Ordinary documents are cut at `limit`. Collections give every source file an equal share
    (its overview plus excerpts from across the whole file) and tell the AI to cover all files,
    so a quiz from 20 lectures doesn't only ask about the first one.
    """
    content = content or ""
    if not content.startswith(COLLECTION_SOURCE_MARK):
        return content[:limit]
    parts = _collection_parts(content)
    if len(parts) < 2:
        return content[:limit]
    total = len(parts)
    names = [_part_name(p) for p in parts]
    listed = "; ".join(names[:_NOTE_NAMES]) + (f"; and {total - _NOTE_NAMES} more" if total > _NOTE_NAMES else "")
    note = (f"[This material combines {total} files: {listed}. "
            f"Use ALL of them, spreading your output evenly across the files - do not focus only on the first one.]\n\n")
    room = max(0, limit - len(note))
    # Too many files for each to get a useful excerpt: use an evenly spread selection of them
    keep = max(1, min(total, room // _MIN_PART_CHARS))
    if keep < total:
        parts = [parts[round(i * (total - 1) / (keep - 1))] for i in range(keep)] if keep > 1 else parts[:1]
    budget = room // len(parts)
    return (note + "\n\n".join(_sample(p, budget) for p in parts))[:limit]
