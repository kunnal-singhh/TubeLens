export default function VideoPlayer({ videoId, title, seekState }) {
  const start = seekState?.seconds ?? 0
  const autoplay = seekState?.nonce > 0 ? 1 : 0
  const src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(
    videoId,
  )}?start=${start}&autoplay=${autoplay}&rel=0&modestbranding=1`

  return (
    <div className="player-shell">
      <div className="player-aspect">
        <iframe
          key={`${videoId}-${seekState?.nonce ?? 0}`}
          src={src}
          title={title || `YouTube video ${videoId}`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          loading="lazy"
        />
      </div>
    </div>
  )
}
