import { useMemo, useState } from 'react'
import { IconPlay, IconSearch } from './Icons.jsx'

function highlightText(text, query) {
  const clean = query.trim()
  if (!clean) return text
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = String(text).split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, idx) =>
    part.toLowerCase() === clean.toLowerCase() ? (
      <mark key={idx} className="search-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

export default function TranscriptTab({ chunks, loading, onSeek }) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return chunks
    return chunks.filter((c) => c.text.toLowerCase().includes(q))
  }, [chunks, query])

  return (
    <div className="transcript-tab">
      <div className="chat-toolbar">
        <div className="search-box">
          <IconSearch size={15} />
          <input
            type="text"
            placeholder="Search transcript…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search transcript"
          />
          {query && (
            <button
              type="button"
              className="clear-search-btn"
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              ×
            </button>
          )}
        </div>
        <span className="toolbar-hint">
          {loading ? 'Loading…' : `${filtered.length} of ${chunks.length} chunks`}
        </span>
      </div>

      <div className="transcript-list">
        {loading ? (
          <div className="panel-loading">
            <span className="spinner large" />
            <p>Loading transcript chunks…</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="library-empty centered">
            No transcript chunks match &ldquo;{query}&rdquo;.
          </div>
        ) : (
          filtered.map((chunk) => (
            <div key={chunk.chunk_index} className="transcript-row">
              <button
                type="button"
                className="ts-chip transcript-ts"
                title={`Jump to ${chunk.timestamp}`}
                onClick={() => onSeek(Math.floor(chunk.start_time || 0))}
              >
                <IconPlay size={9} /> {chunk.timestamp}
              </button>
              <p className="transcript-text">{highlightText(chunk.text, query)}</p>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
