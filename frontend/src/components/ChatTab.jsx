import { useEffect, useRef, useState } from 'react'
import { formatShortTime } from '../utils/format.js'
import {
  IconChevronDown,
  IconPlay,
  IconSend,
  IconSparkles,
  IconTrash,
} from './Icons.jsx'
import MarkdownText from './MarkdownText.jsx'

const SUGGESTIONS = [
  'What are the core ideas discussed in this video?',
  'List the key takeaways with timestamps.',
  'What examples or case studies are mentioned?',
  'Are there any open questions or future predictions?',
]

function SourcesPanel({ sources, onSeek }) {
  const [open, setOpen] = useState(false)
  if (!sources || sources.length === 0) return null

  return (
    <div className="sources-wrap">
      <div className="sources-bar">
        <button
          type="button"
          className="sources-toggle"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
        >
          <span>{sources.length} transcript sources</span>
          <span className={`chevron ${open ? 'open' : ''}`}>
            <IconChevronDown size={13} />
          </span>
        </button>
        <div className="source-chips">
          {sources.map((src, idx) => (
            <button
              key={`${src.chunk_index}-${idx}`}
              type="button"
              className="ts-chip"
              title={`Jump to ${src.timestamp}`}
              onClick={() => onSeek(Math.floor(src.start_time || 0))}
            >
              <IconPlay size={9} /> {src.timestamp}
            </button>
          ))}
        </div>
      </div>

      {open && (
        <div className="sources-list">
          {sources.map((src, idx) => (
            <div key={`${src.chunk_index}-card-${idx}`} className="source-card">
              <div className="source-card-head">
                <button
                  type="button"
                  className="ts-chip"
                  onClick={() => onSeek(Math.floor(src.start_time || 0))}
                >
                  <IconPlay size={9} /> {src.timestamp}
                </button>
                <span className="source-idx">Chunk #{src.chunk_index}</span>
                {src.timestamp_url && (
                  <a
                    href={src.timestamp_url}
                    target="_blank"
                    rel="noreferrer"
                    className="source-link"
                  >
                    YouTube ↗
                  </a>
                )}
              </div>
              <p className="source-snippet">{src.snippet}…</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ChatTab({
  messages,
  asking,
  onAsk,
  onClearChat,
  onSeek,
}) {
  const [question, setQuestion] = useState('')
  const [topK, setTopK] = useState(4)
  const endRef = useRef(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, asking])

  const submitQuestion = async (text) => {
    const clean = text.trim()
    if (!clean || asking) return
    setQuestion('')
    await onAsk(clean, topK)
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    submitQuestion(question)
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submitQuestion(question)
    }
  }

  return (
    <div className="chat-tab">
      <div className="chat-toolbar">
        <span className="toolbar-hint">
          Grounded in retrieved transcript chunks with clickable timestamps
        </span>
        <div className="toolbar-controls">
          <label className="inline-label">
            Sources
            <select
              className="select-input compact"
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value))}
            >
              {[3, 4, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  top {n}
                </option>
              ))}
            </select>
          </label>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost compact"
              onClick={onClearChat}
              title="Clear chat history"
            >
              <IconTrash size={14} /> Clear
            </button>
          )}
        </div>
      </div>

      <div className="chat-messages">
        {messages.length === 0 && !asking ? (
          <div className="chat-empty">
            <span className="chat-empty-icon">
              <IconSparkles size={22} />
            </span>
            <h3>Ask anything about this video</h3>
            <p>
              Answers come strictly from the indexed transcript, with clickable timestamps that jump the player directly to the source moment.
            </p>
            <div className="suggestion-grid">
              {SUGGESTIONS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="suggestion-btn"
                  onClick={() => submitQuestion(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <div key={msg.id} className={`msg-row ${msg.role}`}>
                <div className={`msg-bubble ${msg.role}`}>
                  <div className="msg-head">
                    <span className="msg-author">
                      {msg.role === 'user' ? 'You' : 'TubeLens AI'}
                    </span>
                    {msg.created_at && (
                      <span className="msg-time">{formatShortTime(msg.created_at)}</span>
                    )}
                  </div>
                  {msg.role === 'assistant' ? (
                    <>
                      <MarkdownText content={msg.content} onSeek={onSeek} />
                      <SourcesPanel sources={msg.sources} onSeek={onSeek} />
                    </>
                  ) : (
                    <p className="msg-user-text">{msg.content}</p>
                  )}
                </div>
              </div>
            ))}
            {asking && (
              <div className="msg-row assistant">
                <div className="msg-bubble assistant typing">
                  <div className="msg-head">
                    <span className="msg-author">TubeLens AI</span>
                  </div>
                  <div className="typing-dots">
                    <span />
                    <span />
                    <span />
                    <span className="typing-label">Searching transcript & generating answer…</span>
                  </div>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </>
        )}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        <textarea
          className="chat-input"
          rows={1}
          placeholder="Ask a question about this video… (Enter to send, Shift+Enter for newline)"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={asking}
        />
        <button
          type="submit"
          className="btn btn-primary send-btn"
          disabled={asking || !question.trim()}
          aria-label="Send question"
        >
          {asking ? <span className="spinner" /> : <IconSend size={16} />}
        </button>
      </form>
    </div>
  )
}
