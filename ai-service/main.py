from __future__ import annotations

import os
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from rag import DEFAULT_RETRIEVER_K, RAGError, YouTubeRAGService

app = FastAPI(
    title="TubeLens AI Service",
    description="YouTube transcript indexing, timestamped RAG Q&A, and full-video summarization.",
    version="1.0.0",
)

raw_origins = (
    os.getenv("ALLOWED_ORIGINS", "").strip()
    or "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,http://localhost:4173,http://127.0.0.1:4173,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5000"
)
allowed_origins = [origin.strip() for origin in raw_origins.split(",") if origin.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

rag_service = YouTubeRAGService()


class IndexRequest(BaseModel):
    video_url_or_id: str = Field(..., min_length=1, description="YouTube URL or 11-char video ID")
    language: str = Field("en", min_length=2, max_length=10)
    force_refresh: bool = False


class AskRequest(BaseModel):
    video_url_or_id: str = Field(..., min_length=1, description="YouTube URL or 11-char video ID")
    question: str = Field(..., min_length=1, description="Question to answer from the transcript")
    k: int = Field(DEFAULT_RETRIEVER_K, ge=1, le=12)
    language: str = Field("en", min_length=2, max_length=10)


class SummarizeRequest(BaseModel):
    video_url_or_id: str = Field(..., min_length=1, description="YouTube URL or 11-char video ID")
    language: str = Field("en", min_length=2, max_length=10)
    max_sections: int = Field(8, ge=1, le=12)


@app.exception_handler(RAGError)
async def rag_error_handler(_request: Any, exc: RAGError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "groq_model": rag_service.groq_model,
        "embedding_model": rag_service.embedding_model,
        "api_key_configured": rag_service.is_api_key_configured(),
        "indexed_videos": len(rag_service.list_videos()),
    }


@app.post("/index")
def index_video(payload: IndexRequest) -> dict[str, Any]:
    entry, cached = rag_service.index_video(
        payload.video_url_or_id,
        language=payload.language,
        force_refresh=payload.force_refresh,
    )
    return entry.metadata_dict(cached=cached)


@app.post("/ask")
def ask_question(payload: AskRequest) -> dict[str, Any]:
    return rag_service.ask(
        payload.video_url_or_id,
        payload.question,
        k=payload.k,
        language=payload.language,
    )


@app.post("/summarize")
def summarize_video(payload: SummarizeRequest) -> dict[str, Any]:
    return rag_service.summarize(
        payload.video_url_or_id,
        language=payload.language,
        max_sections=payload.max_sections,
    )


@app.get("/videos")
def list_videos() -> dict[str, Any]:
    videos = rag_service.list_videos()
    return {"count": len(videos), "videos": videos}


@app.get("/videos/{video_id}/transcript")
def get_transcript(
    video_id: str,
    language: str = Query(default="en", min_length=2, max_length=10),
    q: str | None = Query(default=None, description="Optional case-insensitive filter"),
) -> dict[str, Any]:
    return rag_service.get_transcript(video_id, language=language, query=q)


@app.delete("/videos/{video_id}")
def delete_video(
    video_id: str,
    language: str | None = Query(default=None, description="Optional language code to delete"),
) -> dict[str, Any]:
    removed = rag_service.delete_video(video_id, language=language)
    if removed == 0:
        raise HTTPException(status_code=404, detail=f"No cached index found for '{video_id}'.")
    return {"deleted": True, "video_id": video_id, "language": language}
