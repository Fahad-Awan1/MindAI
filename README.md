<p align="center">
  <img src="frontend/public/logo.svg" alt="MindAI" width="320" />
</p>

# MindAI - Student Study Assistant

Final Year Project by Fahad Riaz, Zain Ul Abideen and Sahar Sultan.

MindAI is a study assistant for university students. You upload your lecture slides, PDFs and notes, and it
answers questions about them (with references to the page or slide), makes quizzes, exam papers, flashcards,
study plans and mind maps from them, and lets a group of students study together in a shared room.

It runs as a website, as an installable web app (PWA) and as an Android app (Capacitor).

## Features

- **Documents** - upload PDF, DOCX, PPTX, Markdown and text files. Several files (for example a whole semester's
  lectures) can be combined into one collection that every tool works on.
- **Chat with citations** - answers stream in and cite the page, slide or section they came from ([1], [2]).
  Clicking a citation opens that passage in the Reader. You can also ask across all of your documents at once.
- **Reader** - read a document and highlight text to get an explanation, a simpler version, a flashcard or a question.
- **Quizzes** - eight question types (MCQ, multi-select, true/false, fill in the blank, matching, ordering, numeric,
  short answer), difficulty and Bloom's-level control, questions spread over the whole document and linked to their
  source. Results are tracked per topic, and a quiz can focus on your weak topics.
- **Exam papers** - papers with sections (objective, short, long), marks, a time limit and a marking scheme.
  You can sit the paper and have it marked, with feedback per question.
- **Flashcards** - spaced repetition based on SM-2 (Again / Hard / Good / Easy) with a daily review queue.
- **Teach it back** - explain a concept in your own words (typed or spoken) and get it checked against the document.
- **Study planner and mind maps** - a day-by-day plan, and a Mermaid mind map of a document's topics.
- **Audio overview** - a short two-person podcast about a document, with a transcript.
- **Concept graph** - the concepts in your documents and how they connect.
- **Lecture-to-notes** - upload a recording, or paste a YouTube or article link, and get timestamped notes.
- **Study rooms** - real-time rooms with chat, shared documents, an @MindAI assistant and live quiz battles.
- **AI study group** - a discussion with four AI classmates (Maya, Leo, Zoe and Omar) who each take a different role.
- **Voice** - dictate questions (Whisper) and have answers read aloud.
- **Accounts** - sign up with email (verified with a code) or Google. Each user's documents and progress are private.
- **Progress** - streaks, activity, quiz scores over time, mastery per document and weak topics.

## Tech stack

| Part | Technology |
|---|---|
| Backend | Python 3.13, FastAPI, SQLAlchemy with SQLite |
| AI model | Groq API, `openai/gpt-oss-120b` (set with `GROQ_MODEL`) |
| Search (RAG) | Sentence-Transformers `all-MiniLM-L6-v2` embeddings, ChromaDB vector store, LangChain text splitter |
| Speech | Groq Whisper (speech to text), Orpheus (text to speech) |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Mermaid, Cytoscape |
| Mobile | Capacitor (Android) |
| Auth | bcrypt password hashing, JWT tokens, Google sign-in |

## How the document search (RAG) works

1. **Extract** - text is read from the file (PyPDF2, python-docx, python-pptx) and split into labelled parts
   (pages, slides or sections), so answers can say where they came from.
2. **Chunk** - each part is split into chunks of about 500 characters with a 50-character overlap
   (`RecursiveCharacterTextSplitter`).
3. **Embed** - every chunk is turned into a 384-dimensional vector with `all-MiniLM-L6-v2`, which runs locally.
4. **Store** - chunks, vectors and their labels are saved in ChromaDB (cosine distance, HNSW index).
5. **Retrieve** - the question is embedded the same way and the 5 closest chunks from the chosen documents are found.
6. **Generate** - those chunks are given to the model as numbered sources, and it answers using only them,
   citing them as [n].

Quizzes and exam papers don't use the first part of a document only: the document is split into passages and each
batch of questions is written from a different part of it, so the whole document is covered.

## Running locally

You need Python 3.13, Node.js 18 or newer, and a Groq API key (https://console.groq.com/keys).

**Backend**

```bash
cd backend
python -m venv venv
venv\Scripts\activate          # on Linux/macOS: source venv/bin/activate
pip install -r requirements.txt
copy .env.example .env         # on Linux/macOS: cp .env.example .env
# put your GROQ_API_KEY in .env
uvicorn main:app --reload
```

The API runs on http://localhost:8000 and its documentation is at http://localhost:8000/docs.

**Frontend** (in a second terminal)

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.

On Windows, `setup.ps1` does the backend and frontend installation in one go.

### Settings (`backend/.env`)

| Variable | Purpose |
|---|---|
| `GROQ_API_KEY` | Required. Key for the Groq API. |
| `GROQ_MODEL` | Model to use (default `openai/gpt-oss-120b`). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Email for verification and password-reset codes. Without them the codes are printed in the backend console. |
| `GOOGLE_CLIENT_IDS` | Google sign-in (see `docs/AUTH_SETUP.md`). |
| `DATABASE_URL`, `UPLOAD_DIR`, `CHROMA_PERSIST_DIR` | Where data is stored (defaults are inside `backend/`). |

## Studying with friends

The frontend dev server forwards API and WebSocket requests to the backend, so friends only need one address.

- **Same Wi-Fi:** open a study room and use *Invite classmates*. The link uses your computer's network address.
  If friends can't connect, allow Node.js through Windows Firewall.
- **Elsewhere:** expose the frontend with a tunnel (`cloudflared tunnel --url http://localhost:5173`) and share
  `https://<tunnel-address>/join/<code>`.

The Android app and hosting are described in `docs/MOBILE.md`.

## Project structure

```
MindAI/
├── backend/
│   ├── main.py              FastAPI app and startup tasks
│   ├── config.py            settings from .env
│   ├── models.py            database tables (SQLAlchemy)
│   ├── schemas.py           request/response models (Pydantic)
│   ├── routers/             API endpoints (auth, documents, chat, assessment, rooms, ...)
│   └── services/
│       ├── rag_service.py       chunking, embeddings and vector search
│       ├── groq_service.py      prompts and calls to the language model
│       ├── document_service.py  text extraction and collections
│       ├── assessment/          quiz and exam generation, validation and marking
│       └── ...                  auth, email, rooms, voice, lecture import
├── frontend/
│   ├── src/components/      screens and UI components
│   ├── src/services/api.ts  API client
│   └── android/             Capacitor Android project
└── docs/                    sign-in and mobile setup
```
