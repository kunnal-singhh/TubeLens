# TubeLens — YouTube Transcript RAG Studio

TubeLens is a full-stack Retrieval-Augmented Generation (RAG) workspace for researching YouTube videos. Paste any YouTube URL or video ID to index its transcript into persistent local **FAISS** vectors, ask grounded questions with clickable **`[mm:ss]`** citations synced to an embedded player, generate chronological full-video summaries, and search the transcript.

---

## Table of Contents

1. [Key Features](#key-features)
2. [System Architecture](#system-architecture)
3. [How the Underlying Logic Works](#how-the-underlying-logic-works)
4. [Project Structure](#project-structure)
5. [Getting Started](#getting-started)
6. [Environment Variables](#environment-variables)
7. [API Reference](#api-reference)
8. [Prototyping Notebook](#prototyping-notebook)

---

## Key Features

- **Flexible YouTube Ingestion:** Accepts raw 11-character IDs, `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, and `/live/` URLs, plus multi-language transcript selection (`en`, `hi`, `es`, `fr`, `de`, `ja`).
- **Timestamp-Aligned Vector Indexing:** Preserves exact `start_time` and `end_time` spans across overlapping text chunks so every retrieved passage maps back to an exact moment in the video.
- **Two-Tier Pickle-Free Caching:** Keeps indexed videos in memory and persists raw FAISS indexes (`index.faiss`) alongside JSON chunk/metadata files—avoiding unsafe `pickle` deserialization.
- **Grounded Q&A with Clickable Citations:** Uses LangChain LCEL (`RunnableParallel` + Groq LLM) to answer strictly from retrieved transcript context; inline `[mm:ss]` citations and source cards seek the embedded YouTube player directly.
- **Chronological Full-Video Summarization:** Uses map-reduce sampling evenly across the entire transcript instead of standard top-*k* similarity search, preventing summaries from biasing toward only one part of a long video.
- **Persistent Workspace State:** The Express backend merges AI service index metadata with per-video chat history and summaries stored atomically on disk.

---

## System Architecture

TubeLens separates presentation, application state, and AI/ML execution into three focused services:

```mermaid
flowchart LR
    UI["React + Vite Frontend (:5173)\nPlayer, Chat, Summary, Transcript"]
    API["Express.js Backend (:5000)\nAPI Gateway, Validation, JSON Store"]
    AI["FastAPI AI Service (:8000)\nYouTube, FAISS, Sentence-Transformers, Groq"]

    UI -- "/api/* (Vite dev proxy)" --> API
    API -- "HTTP + JSON (AbortSignal timeout)" --> AI
    API -. "Reads/Writes atomic JSON" .-> Store[("backend/data/store.json")]
    AI -. "Reads/Writes FAISS + JSON" .-> Cache[("ai-service/.cache/videos/")]
```

| Layer | Directory | Port | Responsibility |
| :--- | :--- | :--- | :--- |
| **Frontend** | `frontend/` | `5173` | Dark research UI, YouTube nocookie embed player, timestamp seeking, markdown citation rendering, transcript search |
| **Backend Gateway** | `backend/` | `5000` | Request validation, CORS, upstream timeout/error handling, per-video chat & summary persistence |
| **AI Service** | `ai-service/` | `8000` | Transcript ingestion, oEmbed metadata, timestamped chunking, HuggingFace embeddings, FAISS retrieval, Groq generation |

---

## How the Underlying Logic Works

### 1. URL Parsing & Video Metadata (`ai-service/rag.py`)
- `extract_video_id()` validates raw 11-character IDs (`^[A-Za-z0-9_-]{11}$`) or parses `youtube.com`, `m.youtube.com`, `music.youtube.com`, and `youtu.be` URLs (including `/watch`, `/shorts`, `/embed`, `/live`, and `/v` routes). Invalid inputs raise `InvalidInputError` (`400`).
- `fetch_video_metadata()` queries YouTube's public oEmbed endpoint (with a 5-second timeout and no YouTube Data API key required) for the video's `title`, `author`, and `thumbnail_url`, falling back gracefully if oEmbed is unreachable.

### 2. Timestamp-Aligned Chunking (`build_timestamped_chunks`)
YouTube transcripts arrive as hundreds or thousands of short caption snippets (`text`, `start`, `duration`), while vector search works best on larger overlapping passages:
1. `fetch_transcript_segments()` fetches the captions for the requested language via `YouTubeTranscriptApi` and cleans line breaks.
2. Segments are concatenated with single spaces while recording a **character-span table**: `(start_char, end_char, start_sec, end_sec)` for every caption snippet.
3. `RecursiveCharacterTextSplitter` splits the full transcript using `chunk_size=1000` and `chunk_overlap=200`.
4. Each resulting chunk is matched back to its character range in the full text, and all overlapping caption spans are aggregated (`min(start_sec)`, `max(end_sec)`) to attach `chunk_index`, `start_time`, `end_time`, formatted `timestamp` (`mm:ss` or `h:mm:ss`), and deep-link `timestamp_url` (`https://www.youtube.com/watch?v=<id>&t=<sec>s`) to the LangChain `Document` metadata.

### 3. Embeddings & Pickle-Free FAISS Persistence (`YouTubeRAGService`)
- **Lazy Singleton Embeddings:** `sentence-transformers/all-mpnet-base-v2` is loaded once on first use behind a thread lock (`_embed_lock`) so the server starts fast without blocking `/health`.
- **Two-Tier Cache:** Requests for an already indexed `(video_id, language)` pair hit the in-memory `_videos` dictionary first, then fall back to disk at `ai-service/.cache/videos/{video_id}__{lang}/`:
  - `index.faiss` — raw FAISS index written via `faiss.write_index` / `faiss.read_index`
  - `chunks.json` — chunk text + timestamp metadata
  - `meta.json` — video metadata, duration, character count, and chunk count
- Because the vector store is reconstructed directly from `index.faiss` and JSON (`InMemoryDocstore`), it never uses Python `pickle` (`allow_dangerous_deserialization` is never needed). Passing `force_refresh: true` bypasses both caches and rebuilds the index.

### 4. Grounded Q&A Pipeline (`ask`)
When a user submits a question (with configurable retrieval depth `k`, clamped to `1..12`):
1. The video is resolved from cache (or indexed on demand).
2. FAISS similarity search retrieves the top-`k` chunks (`vector_store.as_retriever`).
3. `format_docs_with_timestamps()` prefixes each chunk with `[timestamp]` so the LLM can cite exact moments.
4. A LangChain LCEL chain (`RunnableParallel` → `QA_PROMPT` → `ChatGroq(model="openai/gpt-oss-120b", temperature=0.2)` → `StrOutputParser()`) generates a grounded answer—instructed to answer **only** from the transcript context and say *"I don't know"* when context is insufficient.
5. Both the generated answer and the `sources` array (chunk index, timestamps, YouTube deep link, snippet preview) are returned to the backend.

### 5. Chronological Map-Reduce Summarization (`summarize`)
Standard top-`k` vector retrieval only pulls chunks matching a query like *"summarize"*, missing most of a long video. Instead, `summarize()` performs full-timeline coverage:
1. Evenly samples up to `max_sections` (`1..12`, default `8`) chunks from start to finish across `entry.chunks`.
2. **Map phase:** Runs `SUMMARY_MAP_PROMPT` in parallel across sampled sections via `map_chain.batch(..., config={"max_concurrency": 4})`.
3. **Reduce phase:** Tags each section's bullet notes with its starting `[timestamp]` and feeds them into `SUMMARY_REDUCE_PROMPT` to produce one structured overview + main topics summary.

### 6. Express Gateway & Atomic Persistence (`backend/src/`)
- `aiClient.js` wraps `fetch` with `AbortSignal.timeout(REQUEST_TIMEOUT_MS)` (default `180000` ms to accommodate cold embedding loads) and maps unreachable/timeout states cleanly to HTTP `503` and `504`.
- `store.js` persists per-video `messages` (chat turns with sources) and `summary` in `backend/data/store.json` using atomic writes (write `store.json.tmp` → `fs.rename` to `store.json`) so crashes cannot corrupt saved state.
- `GET /api/videos` merges the AI service's indexed library with each video's `message_count` and `has_summary` flags from `store.json`.

### 7. Frontend Workspace & Player Sync (`frontend/src/`)
- **Optimistic Chat UI (`App.jsx`, `ChatTab.jsx`):** Appends the user message immediately while waiting on `/api/videos/:videoId/ask`, then swaps in the persisted message IDs and expandable source cards.
- **Timestamp Seeking (`MarkdownText.jsx`, `VideoPlayer.jsx`):** Parses inline `[mm:ss]` / `[h:mm:ss]` tokens in AI responses and summaries into interactive buttons. Clicking any inline citation, source chip, or transcript row updates `seekState` (`{ seconds, nonce }`), remounting the `youtube-nocookie.com/embed` iframe with `?start=<seconds>&autoplay=1`.
- **Lazy Transcript Search (`TranscriptTab.jsx`):** Fetches timestamped chunks only when the **Transcript** tab is opened and highlights keyword matches client-side.

---

## Project Structure

```text
TubeLens/
├── ai-service/
│   ├── main.py              # FastAPI endpoints, CORS, Pydantic models, RAGError handler
│   ├── rag.py               # YouTubeRAGService, URL/ID parser, timestamp chunker, FAISS + Groq chains
│   ├── notebook.ipynb       # Standalone prototype notebook used to develop the RAG pipeline
│   ├── requirements.txt     # Python dependencies (FastAPI, LangChain, FAISS, sentence-transformers)
│   └── .env.example         # AI service environment template
├── backend/
│   ├── src/
│   │   ├── index.js         # Express routes (/api/*), CORS, async error middleware
│   │   ├── aiClient.js      # HTTP client to FastAPI with timeout & error normalization
│   │   ├── store.js         # Atomic JSON persistence for chat history & summaries
│   │   └── config.js        # Port, AI URL, CORS origins, timeout, store path
│   ├── package.json         # Express, cors, dotenv (ESM + Node --watch)
│   └── .env.example         # Backend environment template
├── frontend/
│   ├── src/
│   │   ├── App.jsx          # Main workspace state, video switching, API orchestration
│   │   ├── api.js           # Fetch wrapper for /api/* endpoints
│   │   ├── index.css        # Dark studio UI styles & responsive mobile drawer
│   │   ├── utils/format.js  # Duration & timestamp parsing helpers
│   │   └── components/
│   │       ├── Sidebar.jsx        # Library list, URL indexer, language selector, service health pills
│   │       ├── VideoPlayer.jsx    # Embedded YouTube player synced to seekState
│   │       ├── ChatTab.jsx        # RAG chat UI, top-k selector, expandable source cards
│   │       ├── SummaryTab.jsx     # Full-video summary UI, section depth control, copy action
│   │       ├── TranscriptTab.jsx  # Searchable timestamped transcript browser
│   │       ├── MarkdownText.jsx   # Safe markdown & clickable [mm:ss] citation renderer
│   │       └── Icons.jsx          # Inline SVG icon set
│   ├── vite.config.js       # Vite config with /api proxy -> http://127.0.0.1:5000
│   ├── package.json
│   └── .env.example
└── README.md
```

---

## Getting Started

### Prerequisites
- **Python 3.11+** (tested on Python 3.13)
- **Node.js 18+** (uses Node `--watch` and global `fetch`; tested on Node 22)
- A **Groq API key** from [console.groq.com/keys](https://console.groq.com/keys)

### 1. Start the AI Service (`ai-service/`)
```powershell
cd ai-service
copy .env.example .env   # Add your GROQ_API_KEY inside .env
pip install -r requirements.txt
uvicorn main:app --reload
```
Runs at `http://127.0.0.1:8000` (Swagger docs at `http://127.0.0.1:8000/docs`).

### 2. Start the Express Backend (`backend/`)
```powershell
cd backend
npm install
npm run dev
```
Runs at `http://localhost:5000` and forwards AI calls to `http://127.0.0.1:8000`.

### 3. Start the React Frontend (`frontend/`)
```powershell
cd frontend
npm install
npm run dev
```
Runs at `http://localhost:5173` (Vite proxies `/api/*` requests to `http://127.0.0.1:5000`).

---

## Environment Variables

### `ai-service/.env`
| Variable | Default | Description |
| :--- | :--- | :--- |
| `GROQ_API_KEY` | *(required)* | Groq API key used by `ChatGroq` |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Groq chat model ID |
| `EMBEDDING_MODEL` | `sentence-transformers/all-mpnet-base-v2` | HuggingFace embedding model |
| `CHUNK_SIZE` | `1000` | Character size per transcript chunk |
| `CHUNK_OVERLAP` | `200` | Character overlap between adjacent chunks |
| `RETRIEVER_K` | `4` | Default number of chunks retrieved for Q&A |
| `ALLOWED_ORIGINS` | `http://localhost:5173,...` | Comma-separated CORS origins |
| `RAG_CACHE_DIR` | `ai-service/.cache/videos` | Optional directory override for FAISS disk cache |

### `backend/.env`
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `5000` | Express server port |
| `AI_SERVICE_URL` | `http://127.0.0.1:8000` | Base URL of the FastAPI AI service |
| `ALLOWED_ORIGINS` | `http://localhost:5173,...` | Comma-separated CORS origins |
| `REQUEST_TIMEOUT_MS` | `180000` | Upstream AI request timeout in milliseconds |

### `frontend/.env`
| Variable | Default | Description |
| :--- | :--- | :--- |
| `VITE_API_BASE_URL` | `""` *(uses Vite proxy)* | Optional backend URL when deployed separately from the API |

---

## API Reference

### Express Gateway (`/api/*`)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Combined Express + AI service health, model info, and API key status |
| `GET` | `/api/videos` | List indexed videos merged with persisted `message_count` and `has_summary` |
| `POST` | `/api/videos/index` | Index a YouTube URL or 11-char ID (`{ video_url_or_id, language, force_refresh }`) |
| `GET` | `/api/videos/:videoId/state` | Load persisted chat history and summary from `store.json` |
| `GET` | `/api/videos/:videoId/transcript?language=en&q=...` | Return timestamped transcript chunks (optionally filtered by substring `q`) |
| `POST` | `/api/videos/:videoId/ask` | Ask a grounded question (`{ question, k, language }`) and persist the Q&A turn |
| `POST` | `/api/videos/:videoId/summarize` | Generate & persist a chronological summary (`{ max_sections, language }`) |
| `DELETE` | `/api/videos/:videoId/chat` | Clear saved chat history for a video (keeps FAISS index & summary) |
| `DELETE` | `/api/videos/:videoId` | Evict video from memory/disk FAISS cache and remove saved state |

### FastAPI AI Service (Internal, `:8000`)
Exposes `GET /health`, `POST /index`, `POST /ask`, `POST /summarize`, `GET /videos`, `GET /videos/{video_id}/transcript`, and `DELETE /videos/{video_id}`. Domain errors map deterministically to HTTP status codes:
- `400` (`InvalidInputError`) — Malformed YouTube URL/ID or empty question
- `404` (`TranscriptNotFoundError`) — Transcript disabled, missing for language, or unavailable video
- `429` (`RateLimitedError`) — YouTube temporarily blocked transcript requests from the current IP
- `502` (`UpstreamLLMError`) — Groq API request failed
- `503` (`ConfigurationError`) — `GROQ_API_KEY` not configured

---

## Prototyping Notebook

`ai-service/notebook.ipynb` contains the standalone step-by-step RAG prototype (`Ingest → Split → Embed/FAISS → Retrieve → Augment → Generate → LCEL Chain`) used before extracting the production service into `rag.py` and `main.py`.
