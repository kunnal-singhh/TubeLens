import { useCallback, useEffect, useState } from 'react'
import { api } from './api.js'
import ChatTab from './components/ChatTab.jsx'
import { IconExternal, IconLogo, IconMenu, IconRefresh } from './components/Icons.jsx'
import Sidebar from './components/Sidebar.jsx'
import SummaryTab from './components/SummaryTab.jsx'
import TranscriptTab from './components/TranscriptTab.jsx'
import VideoPlayer from './components/VideoPlayer.jsx'
import { formatDuration } from './utils/format.js'

const SAMPLE_VIDEO_ID = 'Gfr50f6ZBvo'

export default function App() {
  const [health, setHealth] = useState(null)
  const [videos, setVideos] = useState([])
  const [selectedVideo, setSelectedVideo] = useState(null)
  const [activeTab, setActiveTab] = useState('chat')
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const [heroUrl, setHeroUrl] = useState('')
  const [indexing, setIndexing] = useState(false)
  const [asking, setAsking] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [transcriptLoading, setTranscriptLoading] = useState(false)

  const [messages, setMessages] = useState([])
  const [summary, setSummary] = useState(null)
  const [transcriptChunks, setTranscriptChunks] = useState([])
  const [transcriptLoadedFor, setTranscriptLoadedFor] = useState('')

  const [seekState, setSeekState] = useState({ seconds: 0, nonce: 0 })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const showNotice = useCallback((msg) => {
    setNotice(msg)
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? '' : curr))
    }, 3500)
  }, [])

  const loadHealth = useCallback(async () => {
    try {
      const data = await api.getHealth()
      setHealth(data)
    } catch {
      setHealth({ backend: 'unreachable', ai_service: { status: 'unreachable' } })
    }
  }, [])

  const loadVideos = useCallback(async () => {
    try {
      const data = await api.listVideos()
      setVideos(data.videos || [])
      return data.videos || []
    } catch {
      return []
    }
  }, [])

  const selectedVideoId = selectedVideo?.video_id || ''
  const selectedLanguage = selectedVideo?.language || 'en'

  useEffect(() => {
    let active = true
    const init = async () => {
      try {
        const h = await api.getHealth()
        if (active) setHealth(h)
      } catch {
        if (active) {
          setHealth({ backend: 'unreachable', ai_service: { status: 'unreachable' } })
        }
      }
      try {
        const data = await api.listVideos()
        if (!active) return
        const list = data.videos || []
        setVideos(list)
        if (list.length > 0) {
          setSelectedVideo((curr) => curr || list[0])
        }
      } catch {
        // leave empty until backend comes online
      }
    }
    init()
    const interval = setInterval(loadHealth, 30000)
    return () => {
      active = false
      clearInterval(interval)
    }
  }, [loadHealth])

  // Load persisted chat/summary state when switching videos
  useEffect(() => {
    if (!selectedVideoId) return
    let cancelled = false
    api
      .getVideoState(selectedVideoId)
      .then((state) => {
        if (cancelled) return
        setMessages(state.messages || [])
        setSummary(state.summary || null)
      })
      .catch(() => {
        if (cancelled) return
        setMessages([])
        setSummary(null)
      })
    return () => {
      cancelled = true
    }
  }, [selectedVideoId])

  const loadTranscriptFor = useCallback(async (videoId, language) => {
    if (!videoId) return
    setTranscriptLoading(true)
    try {
      const data = await api.getTranscript(videoId, { language })
      setTranscriptChunks(data.chunks || [])
      setTranscriptLoadedFor(`${videoId}:${language}`)
    } catch (err) {
      setError(err.message)
    } finally {
      setTranscriptLoading(false)
    }
  }, [])

  const handleTabChange = useCallback(
    (tab) => {
      setActiveTab(tab)
      if (tab === 'transcript' && selectedVideoId) {
        const key = `${selectedVideoId}:${selectedLanguage}`
        if (transcriptLoadedFor !== key) {
          loadTranscriptFor(selectedVideoId, selectedLanguage)
        }
      }
    },
    [loadTranscriptFor, selectedLanguage, selectedVideoId, transcriptLoadedFor],
  )

  const handleSelectVideo = useCallback((video) => {
    setError('')
    setSelectedVideo(video)
    setSeekState({ seconds: 0, nonce: 0 })
    setMessages([])
    setSummary(null)
    setTranscriptChunks([])
    setTranscriptLoadedFor('')
    setActiveTab('chat')
  }, [])

  const handleSeek = useCallback((seconds) => {
    setSeekState((prev) => ({
      seconds: Math.max(0, Math.floor(Number(seconds) || 0)),
      nonce: prev.nonce + 1,
    }))
  }, [])

  const handleIndexVideo = async (urlOrId, language = 'en', forceRefresh = false) => {
    setError('')
    setIndexing(true)
    try {
      const indexed = await api.indexVideo({
        videoUrlOrId: urlOrId,
        language,
        forceRefresh,
      })
      await loadVideos()
      handleSelectVideo(indexed)
      setHeroUrl('')
      showNotice(
        indexed.cached
          ? `Loaded "${indexed.title}" from cache.`
          : `Indexed ${indexed.chunk_count} transcript chunks for "${indexed.title}".`,
      )
      return true
    } catch (err) {
      setError(err.message)
      return false
    } finally {
      setIndexing(false)
    }
  }

  const handleAsk = async (question, k) => {
    if (!selectedVideo) return
    setError('')
    const tempId = `temp-${Date.now()}`
    const optimisticUser = {
      id: tempId,
      role: 'user',
      content: question,
      created_at: new Date().toISOString(),
    }
    setMessages((prev) => [...prev, optimisticUser])
    setAsking(true)

    try {
      const res = await api.askQuestion(selectedVideo.video_id, {
        question,
        k,
        language: selectedVideo.language || 'en',
      })
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempId),
        res.user_message,
        res.assistant_message,
      ])
      loadVideos()
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId))
      setError(err.message)
    } finally {
      setAsking(false)
    }
  }

  const handleSummarize = async (maxSections) => {
    if (!selectedVideo) return
    setError('')
    setSummarizing(true)
    try {
      const result = await api.summarizeVideo(selectedVideo.video_id, {
        language: selectedVideo.language || 'en',
        maxSections,
      })
      setSummary(result)
      loadVideos()
      showNotice('Summary generated and saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSummarizing(false)
    }
  }

  const handleClearChat = async () => {
    if (!selectedVideo) return
    setError('')
    try {
      await api.clearChat(selectedVideo.video_id)
      setMessages([])
      loadVideos()
      showNotice('Chat history cleared.')
    } catch (err) {
      setError(err.message)
    }
  }

  const handleDeleteVideo = async (video) => {
    setError('')
    try {
      await api.deleteVideo(video.video_id, video.language)
      const next = await loadVideos()
      if (selectedVideo?.video_id === video.video_id) {
        if (next[0]) {
          handleSelectVideo(next[0])
        } else {
          setSelectedVideo(null)
          setMessages([])
          setSummary(null)
          setTranscriptChunks([])
          setTranscriptLoadedFor('')
        }
      }
      showNotice(`Removed "${video.title || video.video_id}" from library.`)
    } catch (err) {
      setError(err.message)
    }
  }

  const handleHeroSubmit = async (e) => {
    e.preventDefault()
    if (!heroUrl.trim() || indexing) return
    await handleIndexVideo(heroUrl.trim(), 'en')
  }

  return (
    <div className="app-shell">
      <Sidebar
        health={health}
        videos={videos}
        selectedVideoId={selectedVideo?.video_id}
        onSelectVideo={handleSelectVideo}
        onIndexVideo={(url, lang) => handleIndexVideo(url, lang, false)}
        onDeleteVideo={handleDeleteVideo}
        indexing={indexing}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <main className="main-pane">
        <div className="mobile-bar">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open library"
          >
            <IconMenu size={18} />
          </button>
          <span className="mobile-brand">TubeLens</span>
        </div>

        {(error || notice) && (
          <div className="banner-stack">
            {error && (
              <div className="banner banner-error" role="alert">
                <span>{error}</span>
                <button type="button" onClick={() => setError('')} aria-label="Dismiss error">
                  ×
                </button>
              </div>
            )}
            {notice && (
              <div className="banner banner-notice" role="status">
                <span>{notice}</span>
              </div>
            )}
          </div>
        )}

        {!selectedVideo ? (
          <section className="welcome">
            <div className="welcome-badge">
              <IconLogo size={18} /> YouTube Transcript RAG Studio
            </div>
            <h2 className="welcome-title">
              Research any YouTube video <span>in seconds</span>
            </h2>
            <p className="welcome-sub">
              Paste a video link to index its transcript with FAISS, ask grounded questions with clickable timestamps, and generate full-video summaries powered by Groq.
            </p>

            <form className="welcome-form" onSubmit={handleHeroSubmit}>
              <input
                type="text"
                className="text-input welcome-input"
                placeholder="https://www.youtube.com/watch?v=..."
                value={heroUrl}
                onChange={(e) => setHeroUrl(e.target.value)}
                disabled={indexing}
              />
              <button
                type="submit"
                className="btn btn-primary welcome-btn"
                disabled={indexing || !heroUrl.trim()}
              >
                {indexing ? (
                  <>
                    <span className="spinner" /> Indexing…
                  </>
                ) : (
                  'Analyze Video'
                )}
              </button>
            </form>

            <div className="sample-row">
              <span>Or try a sample podcast:</span>
              <button
                type="button"
                className="sample-link"
                disabled={indexing}
                onClick={() => handleIndexVideo(SAMPLE_VIDEO_ID, 'en')}
              >
                Demis Hassabis × Lex Fridman ({SAMPLE_VIDEO_ID})
              </button>
            </div>

            <div className="feature-grid">
              <div className="feature-card">
                <span className="feature-num">01</span>
                <h4>Semantic Indexing</h4>
                <p>Chunks transcripts with overlapping timestamps into persistent local FAISS vectors.</p>
              </div>
              <div className="feature-card">
                <span className="feature-num">02</span>
                <h4>Cited Q&amp;A</h4>
                <p>Answers come strictly from the transcript with clickable timestamps synced to the player.</p>
              </div>
              <div className="feature-card">
                <span className="feature-num">03</span>
                <h4>Full Summaries</h4>
                <p>Chronological map-reduce summarization covers the entire video from start to finish.</p>
              </div>
            </div>
          </section>
        ) : (
          <div className="workspace">
            <header className="video-header">
              <div className="video-header-main">
                <h2 className="workspace-title">{selectedVideo.title || selectedVideo.video_id}</h2>
                <div className="workspace-meta">
                  <span>{selectedVideo.author || 'YouTube'}</span>
                  <span>·</span>
                  <span>{formatDuration(selectedVideo.duration_seconds)}</span>
                  <span>·</span>
                  <span>{selectedVideo.chunk_count} chunks</span>
                  <span>·</span>
                  <span className="lang-pill">{(selectedVideo.language || 'en').toUpperCase()}</span>
                </div>
              </div>
              <div className="video-header-actions">
                <button
                  type="button"
                  className="btn btn-ghost compact"
                  disabled={indexing}
                  title="Re-fetch transcript and rebuild index"
                  onClick={() =>
                    handleIndexVideo(selectedVideo.video_id, selectedVideo.language || 'en', true)
                  }
                >
                  <IconRefresh size={14} /> Re-index
                </button>
                <a
                  href={`https://www.youtube.com/watch?v=${selectedVideo.video_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-ghost compact"
                >
                  YouTube <IconExternal size={13} />
                </a>
              </div>
            </header>

            <div className="workspace-grid">
              <div className="player-column">
                <VideoPlayer
                  videoId={selectedVideo.video_id}
                  title={selectedVideo.title}
                  seekState={seekState}
                />
                {seekState.seconds > 0 && (
                  <p className="player-hint">
                    Jumped to <strong>{formatDuration(seekState.seconds)}</strong>
                  </p>
                )}
              </div>

              <section className="panel-column">
                <div className="tab-bar" role="tablist" aria-label="Workspace tools">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'chat'}
                    className={`tab-btn ${activeTab === 'chat' ? 'active' : ''}`}
                    onClick={() => handleTabChange('chat')}
                  >
                    Ask AI
                    {messages.length > 0 && (
                      <span className="tab-count">{Math.floor(messages.length / 2)}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'summary'}
                    className={`tab-btn ${activeTab === 'summary' ? 'active' : ''}`}
                    onClick={() => handleTabChange('summary')}
                  >
                    Summary
                    {summary && <span className="tab-dot" />}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'transcript'}
                    className={`tab-btn ${activeTab === 'transcript' ? 'active' : ''}`}
                    onClick={() => handleTabChange('transcript')}
                  >
                    Transcript
                  </button>
                </div>

                <div className="tab-content">
                  {activeTab === 'chat' && (
                    <ChatTab
                      messages={messages}
                      asking={asking}
                      onAsk={handleAsk}
                      onClearChat={handleClearChat}
                      onSeek={handleSeek}
                    />
                  )}
                  {activeTab === 'summary' && (
                    <SummaryTab
                      summary={summary}
                      summarizing={summarizing}
                      onSummarize={handleSummarize}
                      onSeek={handleSeek}
                    />
                  )}
                  {activeTab === 'transcript' && (
                    <TranscriptTab
                      chunks={transcriptChunks}
                      loading={transcriptLoading}
                      onSeek={handleSeek}
                    />
                  )}
                </div>
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
