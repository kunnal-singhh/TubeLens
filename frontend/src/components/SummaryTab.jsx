import { useState } from 'react'
import { formatDuration } from '../utils/format.js'
import { IconCheck, IconCopy, IconRefresh, IconSparkles } from './Icons.jsx'
import MarkdownText from './MarkdownText.jsx'

export default function SummaryTab({ summary, summarizing, onSummarize, onSeek }) {
  const [maxSections, setMaxSections] = useState(8)
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    if (!summary?.summary) return
    try {
      await navigator.clipboard.writeText(summary.summary)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // clipboard unavailable
    }
  }

  return (
    <div className="summary-tab">
      <div className="chat-toolbar">
        <span className="toolbar-hint">
          Chronological map-reduce summary across the entire video
        </span>
        <div className="toolbar-controls">
          <label className="inline-label">
            Depth
            <select
              className="select-input compact"
              value={maxSections}
              onChange={(e) => setMaxSections(Number(e.target.value))}
              disabled={summarizing}
            >
              <option value={4}>4 sections</option>
              <option value={6}>6 sections</option>
              <option value={8}>8 sections</option>
              <option value={12}>12 sections</option>
            </select>
          </label>
          {summary && (
            <button
              type="button"
              className="btn btn-ghost compact"
              onClick={handleCopy}
            >
              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary compact"
            disabled={summarizing}
            onClick={() => onSummarize(maxSections)}
          >
            {summarizing ? (
              <>
                <span className="spinner" /> Generating…
              </>
            ) : summary ? (
              <>
                <IconRefresh size={14} /> Regenerate
              </>
            ) : (
              <>
                <IconSparkles size={14} /> Generate Summary
              </>
            )}
          </button>
        </div>
      </div>

      <div className="summary-body">
        {summarizing ? (
          <div className="panel-loading">
            <span className="spinner large" />
            <p>Summarizing chronological sections across the video…</p>
            <span className="muted-sm">This may take 10–25 seconds for long videos.</span>
          </div>
        ) : summary ? (
          <div className="summary-card">
            <div className="summary-meta-bar">
              <span>
                Sampled <strong>{summary.chunks_sampled}</strong> of{' '}
                <strong>{summary.total_chunks}</strong> chunks
              </span>
              <span>·</span>
              <span>Duration {formatDuration(summary.duration_seconds)}</span>
            </div>
            <MarkdownText content={summary.summary} onSeek={onSeek} />
          </div>
        ) : (
          <div className="chat-empty">
            <span className="chat-empty-icon">
              <IconSparkles size={22} />
            </span>
            <h3>Generate a full-video summary</h3>
            <p>
              Unlike standard RAG retrieval, TubeLens samples evenly from start to finish and synthesizes every section into one structured overview.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onSummarize(maxSections)}
            >
              <IconSparkles size={15} /> Summarize Entire Video
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
