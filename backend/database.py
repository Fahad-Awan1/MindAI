from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker, declarative_base
from config import get_settings

settings = get_settings()

database_url = settings.resolved_database_url

engine = create_engine(
    database_url,
    connect_args={"check_same_thread": False} if database_url.startswith("sqlite") else {}
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db():
    """FastAPI dependency: one database session per request, always closed afterwards."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Initialize database tables and add columns introduced after a table was created."""
    import models  # Import models to register them
    Base.metadata.create_all(bind=engine)
    _add_missing_columns()
    _group_old_messages_into_conversations()


# Columns added to existing tables after their first release: (table, column, SQL type)
_ADDED_COLUMNS = [
    ("chat_messages", "sources", "TEXT"),
    ("chat_messages", "persona", "VARCHAR"),
    # Accounts: owner of each row (existing rows are claimed by the first account created)
    ("documents", "user_id", "VARCHAR"),
    ("chat_messages", "user_id", "VARCHAR"),
    ("study_sets", "user_id", "VARCHAR"),
    ("study_activities", "user_id", "VARCHAR"),
    # Email verification: accounts that existed before it count as verified (DEFAULT 1 fills existing rows)
    ("users", "email_verified", "BOOLEAN NOT NULL DEFAULT 1"),
    ("users", "google_sub", "VARCHAR"),
    ("users", "token_version", "INTEGER NOT NULL DEFAULT 0"),
    # Chat threads (several conversations per document, folders in the sidebar)
    ("chat_messages", "conversation_id", "VARCHAR"),
]


def _add_missing_columns():
    """Minimal migration: create_all() never alters existing tables, so add new columns here."""
    inspector = inspect(engine)
    with engine.begin() as conn:
        for table, column, sql_type in _ADDED_COLUMNS:
            if table in inspector.get_table_names():
                existing = {c["name"] for c in inspector.get_columns(table)}
                if column not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}"))
                    print(f"Added column {table}.{column}")


def conversation_title(text: str, limit: int = 60) -> str:
    """A short title for a chat, from its first question."""
    title = " ".join((text or "").split())
    if len(title) <= limit:
        return title or "New chat"
    cut = title[:limit].rsplit(" ", 1)[0]
    return (cut or title[:limit]) + "…"


def _group_old_messages_into_conversations():
    """
    Messages saved before chat threads existed have no conversation: give each user's chat about
    a document (and their knowledge-base chat) one conversation, titled after its first question.
    """
    import uuid
    from models import ChatMessage, Conversation

    db = SessionLocal()
    try:
        orphans = db.query(ChatMessage).filter(ChatMessage.conversation_id.is_(None), ChatMessage.user_id.isnot(None))             .order_by(ChatMessage.timestamp).all()
        if not orphans:
            return
        groups = {}
        for m in orphans:
            key = (m.user_id, None if m.is_knowledge_base else m.document_id, bool(m.is_knowledge_base))
            groups.setdefault(key, []).append(m)
        for (user_id, document_id, is_kb), messages in groups.items():
            first_question = next((m.text for m in messages if m.role == "user"), "")
            conversation = Conversation(
                id=uuid.uuid4().hex, user_id=user_id, document_id=document_id, is_knowledge_base=is_kb,
                title=conversation_title(first_question), folder_id=None,
                created_at=messages[0].timestamp, updated_at=messages[-1].timestamp,
            )
            db.add(conversation)
            for m in messages:
                m.conversation_id = conversation.id
        db.commit()
        print(f"[OK] Grouped earlier chat messages into {len(groups)} conversations")
    finally:
        db.close()
