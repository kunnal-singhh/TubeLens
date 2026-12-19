import cors from 'cors'
import express from 'express'
import { callAiService, HttpError } from './aiClient.js'
import { config } from './config.js'
import {
  appendChatTurn,
  clearChatHistory,
  deleteVideoState,
  getAllVideoStates,
  getVideoState,
  saveSummary,
} from './store.js'

const app = express()

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || config.allowedOrigins.includes(origin)) {
        callback(null, true)
        return
      }
      callback(new HttpError(403, `Origin ${origin} is not allowed by CORS`))
    },
    credentials: true,
  }),
)
app.use(express.json({ limit: '1mb' }))

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next)

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/

function assertVideoId(rawId) {
  const id = String(rawId || '').trim()
  if (!VIDEO_ID_RE.test(id)) {
    throw new HttpError(400, 'Invalid YouTube video ID. Expected an 11-character ID.')
  }
  return id
}

// Health check covering both Express backend and Python AI service
app.get(
  '/api/health',
  asyncHandler(async (_req, res) => {
    let ai = { status: 'unreachable' }
    try {
      ai = await callAiService('/health', { timeoutMs: 4000 })
    } catch (err) {
      ai = { status: 'unreachable', error: err.message }
    }
    res.json({
      status: ai.status === 'ok' ? 'ok' : 'degraded',
      backend: 'ok',
      ai_service_url: config.aiServiceUrl,
      ai_service: ai,
    })
  }),
)

// List indexed videos merged with persisted chat/summary counts
app.get(
  '/api/videos',
  asyncHandler(async (_req, res) => {
    const [aiList, states] = await Promise.all([
      callAiService('/videos'),
      getAllVideoStates(),
    ])
    const videos = (aiList.videos || [])
      .map((video) => {
        const state = states[video.video_id]
        return {
          ...video,
          message_count: state ? state.messages.length : 0,
          has_summary: Boolean(state && state.summary),
          updated_at: state ? state.updated_at : null,
        }
      })
      .sort((a, b) => {
        const ta = a.updated_at ? Date.parse(a.updated_at) : 0
        const tb = b.updated_at ? Date.parse(b.updated_at) : 0
        return tb - ta
      })
    res.json({ count: videos.length, videos })
  }),
)

// Index a YouTube video URL or 11-char ID
app.post(
  '/api/videos/index',
  asyncHandler(async (req, res) => {
    const videoUrlOrId = String(req.body?.video_url_or_id || '').trim()
    const language = String(req.body?.language || 'en').trim() || 'en'
    const forceRefresh = Boolean(req.body?.force_refresh)

    if (!videoUrlOrId) {
      throw new HttpError(400, 'Please enter a YouTube URL or 11-character video ID.')
    }

    const indexed = await callAiService('/index', {
      method: 'POST',
      body: {
        video_url_or_id: videoUrlOrId,
        language,
        force_refresh: forceRefresh,
      },
    })

    const state = await getVideoState(indexed.video_id)
    res.json({
      ...indexed,
      message_count: state.messages.length,
      has_summary: Boolean(state.summary),
      updated_at: state.updated_at,
    })
  }),
)

// Load persisted chat history and summary for a video
app.get(
  '/api/videos/:videoId/state',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const state = await getVideoState(videoId)
    res.json(state)
  }),
)

// Fetch & search timestamped transcript chunks
app.get(
  '/api/videos/:videoId/transcript',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const language = String(req.query.language || 'en').trim() || 'en'
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    const params = new URLSearchParams({ language })
    if (q) params.set('q', q)

    const transcript = await callAiService(
      `/videos/${encodeURIComponent(videoId)}/transcript?${params.toString()}`,
    )
    res.json(transcript)
  }),
)

// Ask a question against an indexed video and persist the Q&A turn
app.post(
  '/api/videos/:videoId/ask',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const question = String(req.body?.question || '').trim()
    const language = String(req.body?.language || 'en').trim() || 'en'
    const rawK = Number(req.body?.k ?? 4)
    const k = Number.isFinite(rawK) ? Math.min(12, Math.max(1, Math.round(rawK))) : 4

    if (!question) {
      throw new HttpError(400, 'Question cannot be empty.')
    }

    const result = await callAiService('/ask', {
      method: 'POST',
      body: {
        video_url_or_id: videoId,
        question,
        k,
        language,
      },
    })

    const saved = await appendChatTurn(result.video_id, {
      question: result.question,
      answer: result.answer,
      sources: result.sources,
      language: result.language,
    })

    res.json({
      ...result,
      user_message: saved.userMessage,
      assistant_message: saved.assistantMessage,
    })
  }),
)

// Generate & persist a full-video chronological map-reduce summary
app.post(
  '/api/videos/:videoId/summarize',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const language = String(req.body?.language || 'en').trim() || 'en'
    const rawSections = Number(req.body?.max_sections ?? 8)
    const maxSections = Number.isFinite(rawSections)
      ? Math.min(12, Math.max(1, Math.round(rawSections)))
      : 8

    const result = await callAiService('/summarize', {
      method: 'POST',
      body: {
        video_url_or_id: videoId,
        language,
        max_sections: maxSections,
      },
    })

    const summaryRecord = await saveSummary(result.video_id, result)
    res.json(summaryRecord)
  }),
)

// Clear saved chat history for a video (keeps index & summary)
app.delete(
  '/api/videos/:videoId/chat',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const state = await clearChatHistory(videoId)
    res.json({ cleared: true, state })
  }),
)

// Delete video from AI service cache and local state store
app.delete(
  '/api/videos/:videoId',
  asyncHandler(async (req, res) => {
    const videoId = assertVideoId(req.params.videoId)
    const language = typeof req.query.language === 'string' ? req.query.language.trim() : ''
    const suffix = language ? `?language=${encodeURIComponent(language)}` : ''

    let aiResult = null
    try {
      aiResult = await callAiService(`/videos/${encodeURIComponent(videoId)}${suffix}`, {
        method: 'DELETE',
      })
    } catch (err) {
      if (err.status !== 404) throw err
    }

    await deleteVideoState(videoId)
    res.json({ deleted: true, video_id: videoId, ai_result: aiResult })
  }),
)

app.use((_req, res) => {
  res.status(404).json({ detail: 'API route not found.' })
})

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || 500
  const message = err.message || 'Internal server error'
  if (status >= 500) {
    console.error(`[backend] ${status}:`, message)
  }
  res.status(status).json({ detail: message })
})

app.listen(config.port, () => {
  console.log(
    `[TubeLens backend] Listening on http://localhost:${config.port} -> AI service at ${config.aiServiceUrl}`,
  )
})
