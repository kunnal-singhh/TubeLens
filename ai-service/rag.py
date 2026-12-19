from __future__ import annotations

import json
import os
import re
import shutil
import threading
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import faiss
from dotenv import load_dotenv
from langchain_community.docstore.in_memory import InMemoryDocstore
from langchain_community.embeddings import HuggingFaceEmbeddings
from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import PromptTemplate
from langchain_core.runnables import RunnableLambda, RunnableParallel, RunnablePassthrough
from langchain_groq import ChatGroq
from langchain_text_splitters import RecursiveCharacterTextSplitter
from youtube_transcript_api import (
    InvalidVideoId,
    IpBlocked,
    NoTranscriptFound,
    RequestBlocked,
    TranscriptsDisabled,
    VideoUnavailable,
    YouTubeTranscriptApi,
)

BASE_DIR = Path(__file__).resolve().parent
ENV_PATH = BASE_DIR / ".env"

if ENV_PATH.is_file():
    load_dotenv(ENV_PATH, override=False, encoding="utf-8-sig")

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

def _env_int(name: str, default: int, *, min_value: int, max_value: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(min_value, min(value, max_value))


DEFAULT_GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b").strip() or "openai/gpt-oss-120b"
DEFAULT_EMBEDDING_MODEL = (
    os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-mpnet-base-v2").strip()
    or "sentence-transformers/all-mpnet-base-v2"
)
DEFAULT_CHUNK_SIZE = _env_int("CHUNK_SIZE", 1000, min_value=200, max_value=8000)
DEFAULT_CHUNK_OVERLAP = min(
    _env_int("CHUNK_OVERLAP", 200, min_value=0, max_value=4000),
    DEFAULT_CHUNK_SIZE - 1,
)
DEFAULT_RETRIEVER_K = _env_int("RETRIEVER_K", 4, min_value=1, max_value=12)
_cache_override = os.getenv("RAG_CACHE_DIR", "").strip()
CACHE_DIR = Path(_cache_override) if _cache_override else (BASE_DIR / ".cache" / "videos")

QA_PROMPT = PromptTemplate(
    template=(
        "You are a helpful assistant answering questions about a YouTube video.\n"
        "Answer ONLY from the provided transcript context.\n"
        "If the context is insufficient to answer the question, say you don't know.\n"
        "Cite approximate timestamps (like [mm:ss]) when relevant.\n\n"
        "Context:\n{context}\n\n"
        "Question: {question}"
    ),
    input_variables=["context", "question"],
)

SUMMARY_MAP_PROMPT = PromptTemplate(
    template=(
        "Summarize the key points from this excerpt of a YouTube video transcript in concise bullet points. "
        "Only include facts present in the excerpt.\n\n"
        "Excerpt:\n{context}"
    ),
    input_variables=["context"],
)

SUMMARY_REDUCE_PROMPT = PromptTemplate(
    template=(
        "Combine these chronological section summaries of a YouTube video into one clear, structured summary "
        "with a brief overview followed by the main topics discussed. Do not invent facts outside the notes.\n\n"
        "Section summaries:\n{notes}"
    ),
    input_variables=["notes"],
)


class RAGError(Exception):
    """Base error with an HTTP status code for API mapping."""

    def __init__(self, message: str, status_code: int = 500):
        super().__init__(message)
        self.status_code = status_code


class InvalidInputError(RAGError):
    def __init__(self, message: str):
        super().__init__(message, status_code=400)


class TranscriptNotFoundError(RAGError):
    def __init__(self, message: str):
        super().__init__(message, status_code=404)


class RateLimitedError(RAGError):
    def __init__(self, message: str):
        super().__init__(message, status_code=429)


class ConfigurationError(RAGError):
    def __init__(self, message: str):
        super().__init__(message, status_code=503)


class UpstreamLLMError(RAGError):
    def __init__(self, message: str):
        super().__init__(message, status_code=502)


@dataclass
class IndexedVideo:
    video_id: str
    language: str
    char_count: int
    chunk_count: int
    duration_seconds: float
    vector_store: FAISS
    chunks: list[Document]
    title: str | None = None
    author: str | None = None
    thumbnail_url: str | None = None

    def metadata_dict(self, *, cached: bool) -> dict[str, Any]:
        return {
            "video_id": self.video_id,
            "language": self.language,
            "title": self.title or f"YouTube Video ({self.video_id})",
            "author": self.author or "YouTube",
            "thumbnail_url": self.thumbnail_url
            or f"https://i.ytimg.com/vi/{self.video_id}/hqdefault.jpg",
            "char_count": self.char_count,
            "chunk_count": self.chunk_count,
            "duration_seconds": round(self.duration_seconds, 2),
            "cached": cached,
        }


def fetch_video_metadata(video_id: str) -> dict[str, str]:
    """Fetch title, channel name, and thumbnail via YouTube oEmbed (no API key needed)."""
    fallback = {
        "title": f"YouTube Video ({video_id})",
        "author": "YouTube",
        "thumbnail_url": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
    }
    oembed_url = (
        "https://www.youtube.com/oembed?url="
        + urllib.parse.quote(f"https://www.youtube.com/watch?v={video_id}", safe="")
        + "&format=json"
    )
    try:
        req = urllib.request.Request(oembed_url, headers={"User-Agent": "TubeLens/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status != 200:
                return fallback
            data = json.loads(resp.read().decode("utf-8"))
            return {
                "title": str(data.get("title") or fallback["title"]).strip(),
                "author": str(data.get("author_name") or fallback["author"]).strip(),
                "thumbnail_url": str(data.get("thumbnail_url") or fallback["thumbnail_url"]).strip(),
            }
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return fallback


def format_timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def extract_video_id(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        raise InvalidInputError("Provide a YouTube video ID or URL.")

    if VIDEO_ID_RE.match(raw):
        return raw

    parsed = urlparse(raw)
    host = (parsed.hostname or "").lower().removeprefix("www.").removeprefix("m.")
    candidate: str | None = None

    if host == "youtu.be":
        parts = [p for p in parsed.path.split("/") if p]
        candidate = parts[0] if parts else None
    elif host in ("youtube.com", "music.youtube.com"):
        if parsed.path == "/watch":
            candidate = parse_qs(parsed.query).get("v", [None])[0]
        else:
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in ("embed", "shorts", "live", "v"):
                candidate = parts[1]

    if candidate and VIDEO_ID_RE.match(candidate):
        return candidate

    raise InvalidInputError(
        "Invalid YouTube URL or video ID. Expected an 11-character ID or a valid YouTube link."
    )


def fetch_transcript_segments(video_id: str, language: str = "en") -> list[dict[str, Any]]:
    try:
        fetched = YouTubeTranscriptApi().fetch(video_id, languages=[language])
    except (TranscriptsDisabled, NoTranscriptFound) as exc:
        raise TranscriptNotFoundError(
            f"No '{language}' transcript is available for video '{video_id}'."
        ) from exc
    except (InvalidVideoId, VideoUnavailable) as exc:
        raise TranscriptNotFoundError(
            f"Video '{video_id}' is invalid or unavailable."
        ) from exc
    except (RequestBlocked, IpBlocked) as exc:
        raise RateLimitedError(
            "YouTube blocked the transcript request from this network/IP. Try again later."
        ) from exc

    segments: list[dict[str, Any]] = []
    for snippet in fetched:
        text = (snippet.text or "").replace("\n", " ").strip()
        if not text:
            continue
        start = float(getattr(snippet, "start", 0.0) or 0.0)
        duration = float(getattr(snippet, "duration", 0.0) or 0.0)
        segments.append({"text": text, "start": start, "end": start + duration})

    if not segments:
        raise TranscriptNotFoundError(
            f"The '{language}' transcript for video '{video_id}' is empty."
        )
    return segments


def build_timestamped_chunks(
    video_id: str,
    segments: list[dict[str, Any]],
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
) -> tuple[list[Document], int, float]:
    """Build overlapping text chunks while mapping each chunk back to transcript timestamps."""
    parts: list[str] = []
    char_spans: list[tuple[int, int, float, float]] = []
    cursor = 0

    for seg in segments:
        text = seg["text"]
        if parts:
            cursor += 1  # space separator
        start_char = cursor
        end_char = start_char + len(text)
        parts.append(text)
        char_spans.append((start_char, end_char, seg["start"], seg["end"]))
        cursor = end_char

    full_text = " ".join(parts)
    duration_seconds = max((s["end"] for s in segments), default=0.0)

    splitter = RecursiveCharacterTextSplitter(
        chunk_size=chunk_size,
        chunk_overlap=chunk_overlap,
    )
    raw_chunks = splitter.split_text(full_text)

    docs: list[Document] = []
    search_from = 0
    for idx, chunk_text in enumerate(raw_chunks):
        pos = full_text.find(chunk_text, search_from)
        if pos == -1:
            pos = full_text.find(chunk_text)
        if pos == -1:
            start_time, end_time = 0.0, duration_seconds
        else:
            chunk_end = pos + len(chunk_text)
            overlapping = [
                (st, en)
                for (cs, ce, st, en) in char_spans
                if ce >= pos and cs <= chunk_end
            ]
            if overlapping:
                start_time = min(item[0] for item in overlapping)
                end_time = max(item[1] for item in overlapping)
            else:
                start_time, end_time = 0.0, duration_seconds
            search_from = max(0, pos + 1)

        ts_seconds = int(start_time)
        docs.append(
            Document(
                page_content=chunk_text,
                metadata={
                    "video_id": video_id,
                    "chunk_index": idx,
                    "start_time": round(start_time, 2),
                    "end_time": round(end_time, 2),
                    "timestamp": format_timestamp(start_time),
                    "timestamp_url": f"https://www.youtube.com/watch?v={video_id}&t={ts_seconds}s",
                },
            )
        )

    return docs, len(full_text), duration_seconds


def format_docs_with_timestamps(docs: list[Document]) -> str:
    formatted: list[str] = []
    for doc in docs:
        ts = doc.metadata.get("timestamp", "00:00")
        formatted.append(f"[{ts}] {doc.page_content}")
    return "\n\n".join(formatted)


class YouTubeRAGService:
    def __init__(
        self,
        *,
        cache_dir: Path = CACHE_DIR,
        embedding_model: str = DEFAULT_EMBEDDING_MODEL,
        groq_model: str = DEFAULT_GROQ_MODEL,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
    ):
        self.cache_dir = Path(cache_dir)
        self.embedding_model = embedding_model
        self.groq_model = groq_model
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap

        self._embeddings: HuggingFaceEmbeddings | None = None
        self._embed_lock = threading.Lock()
        self._videos_lock = threading.Lock()
        self._videos: dict[str, IndexedVideo] = {}

    def _cache_key(self, video_id: str, language: str) -> str:
        safe_lang = re.sub(r"[^A-Za-z0-9_-]", "", language or "en").lower() or "en"
        return f"{video_id}__{safe_lang}"

    def _video_dir(self, video_id: str, language: str) -> Path:
        # video_id is strictly validated to [A-Za-z0-9_-]{11}
        return self.cache_dir / self._cache_key(video_id, language)

    def get_api_key(self) -> str:
        if ENV_PATH.is_file():
            load_dotenv(ENV_PATH, override=False, encoding="utf-8-sig")
        key = os.getenv("GROQ_API_KEY", "").strip()
        if not key:
            raise ConfigurationError(
                "GROQ_API_KEY is not configured. Set it in ai-service/.env or environment variables."
            )
        return key

    def is_api_key_configured(self) -> bool:
        if ENV_PATH.is_file():
            load_dotenv(ENV_PATH, override=False, encoding="utf-8-sig")
        return bool(os.getenv("GROQ_API_KEY", "").strip())

    def get_embeddings(self) -> HuggingFaceEmbeddings:
        with self._embed_lock:
            if self._embeddings is None:
                self._embeddings = HuggingFaceEmbeddings(model_name=self.embedding_model)
            return self._embeddings

    def build_llm(self, *, temperature: float = 0.2) -> ChatGroq:
        return ChatGroq(
            model=self.groq_model,
            temperature=temperature,
            api_key=self.get_api_key(),
        )

    def _save_to_disk(self, entry: IndexedVideo) -> None:
        vdir = self._video_dir(entry.video_id, entry.language)
        vdir.mkdir(parents=True, exist_ok=True)

        # Save raw FAISS index (no pickle / allow_dangerous_deserialization needed)
        faiss.write_index(entry.vector_store.index, str(vdir / "index.faiss"))

        chunks_payload = [
            {"page_content": doc.page_content, "metadata": doc.metadata}
            for doc in entry.chunks
        ]
        (vdir / "chunks.json").write_text(
            json.dumps(chunks_payload, ensure_ascii=False), encoding="utf-8"
        )
        (vdir / "meta.json").write_text(
            json.dumps(entry.metadata_dict(cached=True), ensure_ascii=False),
            encoding="utf-8",
        )

    def _load_from_disk(self, video_id: str, language: str) -> IndexedVideo | None:
        vdir = self._video_dir(video_id, language)
        index_file = vdir / "index.faiss"
        chunks_file = vdir / "chunks.json"
        meta_file = vdir / "meta.json"
        if not (index_file.is_file() and chunks_file.is_file() and meta_file.is_file()):
            return None

        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        raw_chunks = json.loads(chunks_file.read_text(encoding="utf-8"))
        chunks = [
            Document(page_content=item["page_content"], metadata=item["metadata"])
            for item in raw_chunks
        ]
        index = faiss.read_index(str(index_file))
        docstore_dict = {str(i): doc for i, doc in enumerate(chunks)}
        index_to_docstore_id = {i: str(i) for i in range(len(chunks))}
        vector_store = FAISS(
            embedding_function=self.get_embeddings(),
            index=index,
            docstore=InMemoryDocstore(docstore_dict),
            index_to_docstore_id=index_to_docstore_id,
        )
        return IndexedVideo(
            video_id=meta["video_id"],
            language=meta["language"],
            char_count=meta["char_count"],
            chunk_count=meta["chunk_count"],
            duration_seconds=meta["duration_seconds"],
            vector_store=vector_store,
            chunks=chunks,
            title=meta.get("title"),
            author=meta.get("author"),
            thumbnail_url=meta.get("thumbnail_url"),
        )

    def index_video(
        self,
        video_url_or_id: str,
        *,
        language: str = "en",
        force_refresh: bool = False,
    ) -> tuple[IndexedVideo, bool]:
        video_id = extract_video_id(video_url_or_id)
        lang = (language or "en").strip().lower() or "en"
        key = self._cache_key(video_id, lang)

        with self._videos_lock:
            if not force_refresh:
                if key in self._videos:
                    return self._videos[key], True
                disk_entry = self._load_from_disk(video_id, lang)
                if disk_entry is not None:
                    self._videos[key] = disk_entry
                    return disk_entry, True

            segments = fetch_transcript_segments(video_id, language=lang)
            meta = fetch_video_metadata(video_id)
            chunks, char_count, duration_seconds = build_timestamped_chunks(
                video_id,
                segments,
                chunk_size=self.chunk_size,
                chunk_overlap=self.chunk_overlap,
            )
            vector_store = FAISS.from_documents(chunks, self.get_embeddings())
            entry = IndexedVideo(
                video_id=video_id,
                language=lang,
                char_count=char_count,
                chunk_count=len(chunks),
                duration_seconds=duration_seconds,
                vector_store=vector_store,
                chunks=chunks,
                title=meta["title"],
                author=meta["author"],
                thumbnail_url=meta["thumbnail_url"],
            )
            self._save_to_disk(entry)
            self._videos[key] = entry
            return entry, False

    def get_transcript(
        self,
        video_url_or_id: str,
        *,
        language: str = "en",
        query: str | None = None,
    ) -> dict[str, Any]:
        entry, cached = self.index_video(video_url_or_id, language=language)
        needle = (query or "").strip().lower()
        chunks_out: list[dict[str, Any]] = []
        for doc in entry.chunks:
            if needle and needle not in doc.page_content.lower():
                continue
            chunks_out.append(
                {
                    "chunk_index": doc.metadata.get("chunk_index"),
                    "start_time": doc.metadata.get("start_time"),
                    "end_time": doc.metadata.get("end_time"),
                    "timestamp": doc.metadata.get("timestamp"),
                    "timestamp_url": doc.metadata.get("timestamp_url"),
                    "text": doc.page_content,
                }
            )
        return {
            "video_id": entry.video_id,
            "language": entry.language,
            "title": entry.title or f"YouTube Video ({entry.video_id})",
            "author": entry.author or "YouTube",
            "duration_seconds": round(entry.duration_seconds, 2),
            "total_chunks": len(entry.chunks),
            "matched_chunks": len(chunks_out),
            "query": query or "",
            "cached": cached,
            "chunks": chunks_out,
        }

    def ask(
        self,
        video_url_or_id: str,
        question: str,
        *,
        k: int = DEFAULT_RETRIEVER_K,
        language: str = "en",
    ) -> dict[str, Any]:
        clean_question = (question or "").strip()
        if not clean_question:
            raise InvalidInputError("Question must not be empty.")
        top_k = max(1, min(int(k), 12))

        entry, cached = self.index_video(video_url_or_id, language=language)
        retriever = entry.vector_store.as_retriever(
            search_type="similarity",
            search_kwargs={"k": min(top_k, len(entry.chunks))},
        )
        retrieved_docs = retriever.invoke(clean_question)

        parallel_chain = RunnableParallel(
            {
                "context": RunnableLambda(lambda _: format_docs_with_timestamps(retrieved_docs)),
                "question": RunnablePassthrough(),
            }
        )
        chain = parallel_chain | QA_PROMPT | self.build_llm(temperature=0.2) | StrOutputParser()

        try:
            answer = chain.invoke(clean_question)
        except RAGError:
            raise
        except Exception as exc:
            raise UpstreamLLMError(f"LLM generation failed: {exc}") from exc

        sources = [
            {
                "chunk_index": doc.metadata.get("chunk_index"),
                "start_time": doc.metadata.get("start_time"),
                "end_time": doc.metadata.get("end_time"),
                "timestamp": doc.metadata.get("timestamp"),
                "timestamp_url": doc.metadata.get("timestamp_url"),
                "snippet": doc.page_content[:280],
            }
            for doc in retrieved_docs
        ]

        return {
            "video_id": entry.video_id,
            "language": entry.language,
            "question": clean_question,
            "answer": answer,
            "cached": cached,
            "sources": sources,
        }

    def summarize(
        self,
        video_url_or_id: str,
        *,
        language: str = "en",
        max_sections: int = 8,
    ) -> dict[str, Any]:
        """Summarize across the entire video via chronological map-reduce sampling."""
        entry, cached = self.index_video(video_url_or_id, language=language)
        total_chunks = len(entry.chunks)
        max_sections = max(1, min(int(max_sections), 12))

        if total_chunks <= max_sections:
            sampled = entry.chunks
        else:
            step = (total_chunks - 1) / (max_sections - 1)
            indices = sorted({round(i * step) for i in range(max_sections)})
            sampled = [entry.chunks[i] for i in indices]

        llm = self.build_llm(temperature=0.2)
        map_chain = SUMMARY_MAP_PROMPT | llm | StrOutputParser()
        reduce_chain = SUMMARY_REDUCE_PROMPT | llm | StrOutputParser()

        try:
            if len(sampled) == 1:
                summary = map_chain.invoke({"context": format_docs_with_timestamps(sampled)})
            else:
                notes = map_chain.batch(
                    [{"context": format_docs_with_timestamps([doc])} for doc in sampled],
                    config={"max_concurrency": 4},
                )
                combined_notes = "\n\n".join(
                    f"[{doc.metadata.get('timestamp', '00:00')}]\n{note}"
                    for doc, note in zip(sampled, notes)
                )
                summary = reduce_chain.invoke({"notes": combined_notes})
        except RAGError:
            raise
        except Exception as exc:
            raise UpstreamLLMError(f"Summarization failed: {exc}") from exc

        return {
            "video_id": entry.video_id,
            "language": entry.language,
            "summary": summary,
            "chunks_sampled": len(sampled),
            "total_chunks": total_chunks,
            "duration_seconds": round(entry.duration_seconds, 2),
            "cached": cached,
        }

    def list_videos(self) -> list[dict[str, Any]]:
        results: dict[str, dict[str, Any]] = {}
        if self.cache_dir.is_dir():
            for child in sorted(self.cache_dir.iterdir()):
                meta_file = child / "meta.json"
                if child.is_dir() and meta_file.is_file():
                    meta = json.loads(meta_file.read_text(encoding="utf-8"))
                    key = self._cache_key(meta["video_id"], meta.get("language", "en"))
                    results[key] = meta
        with self._videos_lock:
            for key, entry in self._videos.items():
                results[key] = entry.metadata_dict(cached=True)
        return list(results.values())

    def delete_video(self, video_url_or_id: str, *, language: str | None = None) -> int:
        video_id = extract_video_id(video_url_or_id)
        removed = 0
        with self._videos_lock:
            keys_to_remove = [
                k
                for k in list(self._videos.keys())
                if k.startswith(f"{video_id}__")
                and (language is None or k == self._cache_key(video_id, language))
            ]
            for k in keys_to_remove:
                self._videos.pop(k, None)
                removed += 1

            if self.cache_dir.is_dir():
                for child in list(self.cache_dir.iterdir()):
                    if child.is_dir() and child.name.startswith(f"{video_id}__"):
                        if language is None or child.name == self._cache_key(video_id, language):
                            shutil.rmtree(child, ignore_errors=True)
                            removed = max(removed, 1)
        return removed
