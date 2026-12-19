import { useState } from 'react'
import { formatDuration } from '../utils/format.js'
import { IconLogo, IconTrash } from './Icons.jsx'

const LANGUAGES = [
  { code: 'en', label: 'EN' },
  { code: 'hi', label: 'HI' },
  { code: 'es', label: 'ES' },
  { code: 'fr', label: 'FR' },
  { code: 'de', label: 'DE' },
  { code: 'ja', label: 'JA' },
]

export default function Sidebar({
  health,
  videos,
  selectedVideoId,
  onSelectVideo,
  onIndexVideo,
  onDeleteVideo,
  indexing,
  isOpen,
  onClose,
}) {
  const [urlInput, setUrlInput] = useState('')
  const [language, setLanguage] = useState('en')

  const handleSubmit = async (e) => {
    e.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed || indexing) return
    const ok = await onIndexVideo(trimmed, language)
    if (ok) {
      setUrlInput('')
    }
  }

  const aiOk = health?.ai_service?.status === 'ok'
  const keyOk = Boolean(health?.ai_service?.api_key_configured)
  const backendOk = health?.backend === 'ok'

  return (
    <>
      {isOpen && <div className="sidebar-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside className={`sidebar ${isOpen ? 'sidebar-open' : ''}`}>
        <div className="sidebar-header">
          <div className="brand">
            <span className="brand-icon">
              <IconLogo size={22} />
            </span>
            <div>
              <h1 className="brand-name">TubeLens</h1>
              <p className="brand-sub">Transcript RAG Studio</p>
            </div>
          </div>
          <div className="status-row" title={health?.ai_service?.groq_model || 'Service status'}>
            <span className={`status-pill ${backendOk ? 'ok' : 'err'}`}>
              <span className="dot" /> API
            </span>
            <span className={`status-pill ${aiOk && keyOk ? 'ok' : aiOk ? 'warn' : 'err'}`}>
              <span className="dot" /> {aiOk ? (keyOk ? 'AI Ready' : 'No Key') : 'AI Offline'}
            </span>
          </div>
        </div>

        <form className="index-form" onSubmit={handleSubmit}>
          <label className="form-label" htmlFor="yt-url-input">
            Add YouTube video
          </label>
          <input
            id="yt-url-input"
            type="text"
            className="text-input"
            placeholder="Paste YouTube URL or 11-char ID"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            disabled={indexing}
            autoComplete="off"
          />
          <div className="form-actions">
            <select
              className="select-input"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="Transcript language"
              disabled={indexing}
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="btn btn-primary grow"
              disabled={indexing || !urlInput.trim()}
            >
              {indexing ? (
                <>
                  <span className="spinner" /> Indexing...
                </>
              ) : (
                'Index Video'
              )}
            </button>
          </div>
        </form>

        <div className="library-section">
          <div className="library-header">
            <span>Indexed Library</span>
            <span className="count-badge">{videos.length}</span>
          </div>

          {videos.length === 0 ? (
            <div className="library-empty">
              No videos indexed yet. Paste a YouTube link above to get started.
            </div>
          ) : (
            <ul className="video-list">
              {videos.map((video) => {
                const active = video.video_id === selectedVideoId
                return (
                  <li key={`${video.video_id}-${video.language}`}>
                    <div
                      className={`video-item ${active ? 'active' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        onSelectVideo(video)
                        onClose()
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onSelectVideo(video)
                          onClose()
                        }
                      }}
                    >
                      <div className="video-thumb-wrap">
                        <img
                          src={
                            video.thumbnail_url ||
                            `https://i.ytimg.com/vi/${video.video_id}/hqdefault.jpg`
                          }
                          alt=""
                          className="video-thumb"
                          loading="lazy"
                        />
                        <span className="video-duration">
                          {formatDuration(video.duration_seconds)}
                        </span>
                      </div>
                      <div className="video-meta">
                        <div className="video-title" title={video.title || video.video_id}>
                          {video.title || video.video_id}
                        </div>
                        <div className="video-sub">
                          <span>{video.author || 'YouTube'}</span>
                          <span>·</span>
                          <span>{video.chunk_count} chunks</span>
                        </div>
                        <div className="video-badges">
                          <span className="mini-tag">{(video.language || 'en').toUpperCase()}</span>
                          {video.has_summary && <span className="mini-tag accent">Summary</span>}
                          {video.message_count > 0 && (
                            <span className="mini-tag">{Math.floor(video.message_count / 2)} Q&A</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="icon-btn delete-btn"
                        title="Remove from library"
                        aria-label={`Delete ${video.title || video.video_id}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onDeleteVideo(video)
                        }}
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="sidebar-footer">
          <span className="footer-model">
            {health?.ai_service?.groq_model || 'Groq LLM'}
          </span>
          <span className="footer-sep">·</span>
          <span>FAISS RAG</span>
        </div>
      </aside>
    </>
  )
}
