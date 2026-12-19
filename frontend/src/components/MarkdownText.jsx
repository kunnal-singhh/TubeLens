import { parseTimestampToSeconds } from '../utils/format.js'

const INLINE_TOKEN_RE =
  /(\[\d+:\d{2}(?::\d{2})?(?:\s*[–—-]\s*\d+:\d{2}(?::\d{2})?)?\]|\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g

function renderInline(text, onSeek, keyPrefix) {
  const parts = String(text || '').split(INLINE_TOKEN_RE)
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (!part) return null

    if (part.startsWith('[') && part.endsWith(']') && /\d+:\d{2}/.test(part)) {
      const inner = part.slice(1, -1)
      const seconds = parseTimestampToSeconds(inner)
      if (onSeek) {
        return (
          <button
            key={key}
            type="button"
            className="ts-inline-btn"
            title={`Jump video to ${inner}`}
            onClick={() => onSeek(seconds)}
          >
            {inner}
          </button>
        )
      }
      return (
        <span key={key} className="ts-inline-btn">
          {inner}
        </span>
      )
    }

    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={key} className="md-code">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={key}>{part.slice(1, -1)}</em>
    }

    return part
  })
}

export default function MarkdownText({ content, onSeek }) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let listType = null
  let listItems = []

  const flushList = () => {
    if (!listItems.length) return
    const items = listItems.map((item, idx) => (
      <li key={`li-${blocks.length}-${idx}`}>
        {renderInline(item, onSeek, `li-${blocks.length}-${idx}`)}
      </li>
    ))
    blocks.push(
      listType === 'ol' ? (
        <ol key={`ol-${blocks.length}`} className="md-list md-ol">
          {items}
        </ol>
      ) : (
        <ul key={`ul-${blocks.length}`} className="md-list md-ul">
          {items}
        </ul>
      ),
    )
    listType = null
    listItems = []
  }

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      flushList()
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/)
    if (headingMatch) {
      flushList()
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1))
      const Tag = `h${level}`
      blocks.push(
        <Tag key={`h-${i}`} className="md-heading">
          {renderInline(headingMatch[2], onSeek, `h-${i}`)}
        </Tag>,
      )
      continue
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/)
    if (bulletMatch) {
      if (listType && listType !== 'ul') flushList()
      listType = 'ul'
      listItems.push(bulletMatch[1])
      continue
    }

    const orderedMatch = trimmed.match(/^\d+[.)]\s+(.*)$/)
    if (orderedMatch) {
      if (listType && listType !== 'ol') flushList()
      listType = 'ol'
      listItems.push(orderedMatch[1])
      continue
    }

    flushList()
    blocks.push(
      <p key={`p-${i}`} className="md-paragraph">
        {renderInline(trimmed, onSeek, `p-${i}`)}
      </p>,
    )
  }

  flushList()

  return <div className="md-content">{blocks}</div>
}
