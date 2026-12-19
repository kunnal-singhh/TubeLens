const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    ...options,
  })

  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { detail: text }
    }
  }

  if (!res.ok) {
    const message = (data && (data.detail || data.message || data.error)) || `Request failed (${res.status})`
    const error = new Error(message)
    error.status = res.status
    throw error
  }

  return data
}

export const api = {
  getHealth: () => request('/api/health'),

  listVideos: () => request('/api/videos'),

  indexVideo: ({ videoUrlOrId, language = 'en', forceRefresh = false }) =>
    request('/api/videos/index', {
      method: 'POST',
      body: JSON.stringify({
        video_url_or_id: videoUrlOrId,
        language,
        force_refresh: forceRefresh,
      }),
    }),

  getVideoState: (videoId) => request(`/api/videos/${encodeURIComponent(videoId)}/state`),

  getTranscript: (videoId, { language = 'en', q = '' } = {}) => {
    const params = new URLSearchParams({ language })
    if (q.trim()) params.set('q', q.trim())
    return request(`/api/videos/${encodeURIComponent(videoId)}/transcript?${params.toString()}`)
  },

  askQuestion: (videoId, { question, k = 4, language = 'en' }) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question, k, language }),
    }),

  summarizeVideo: (videoId, { language = 'en', maxSections = 8 } = {}) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/summarize`, {
      method: 'POST',
      body: JSON.stringify({ language, max_sections: maxSections }),
    }),

  clearChat: (videoId) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/chat`, {
      method: 'DELETE',
    }),

  deleteVideo: (videoId, language = '') => {
    const suffix = language ? `?language=${encodeURIComponent(language)}` : ''
    return request(`/api/videos/${encodeURIComponent(videoId)}${suffix}`, {
      method: 'DELETE',
    })
  },
}
