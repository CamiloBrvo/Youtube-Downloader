import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import confetti from 'canvas-confetti'
import { apiUrl } from './api'
import {
  youtubeHqThumbnailUrl,
  youtubeMaxResThumbnailUrl,
  youtubeUrlIsListSource,
  youtubeVideoId,
} from './youtube'
import './App.css'

type Format = 'mp3' | 'mp4'
type Phase = 'form' | 'pick' | 'processing' | 'done' | 'error'

type PlaylistEntry = {
  id: string
  title: string
  url: string
  thumbnailUrl: string
  duration: number | null
}

type PickChannel = {
  name: string
  thumbnailUrl: string | null
  contextLine: string | null
  totalVideos: number | null
}

const ENTRIES_PAGE_SIZE = 250

/** Garde-fou : chaînes énormes (évite de saturer la mémoire du navigateur). */
const MAX_LISTING_PAGES = 200
const MAX_LISTING_ENTRIES = 25000

function absolutizeMediaUrl(u: string | null | undefined): string | null {
  if (u == null || typeof u !== 'string') return null
  const s = u.trim()
  if (!s) return null
  if (s.startsWith('//')) return `https:${s}`
  return s
}

function formatDuration(sec: number | null): string | null {
  if (sec == null || sec <= 0) return null
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

/** À activer sur Vercel (variable d’environnement de build) : UI seule, sans API. */
const isHostedDemo = import.meta.env.VITE_VERCEL_DEMO === 'true'

export default function App() {
  const [url, setUrl] = useState('')
  const [format, setFormat] = useState<Format>('mp4')
  const [phase, setPhase] = useState<Phase>('form')
  const [jobId, setJobId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  const [downloadProgress, setDownloadProgress] = useState(0)
  const [liveTitle, setLiveTitle] = useState<string | null>(null)
  const [shutdownAvailable, setShutdownAvailable] = useState(false)
  const [pickEntries, setPickEntries] = useState<PlaylistEntry[]>([])
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [pickChannel, setPickChannel] = useState<PickChannel | null>(null)
  const [pickChannelThumbFailed, setPickChannelThumbFailed] = useState(false)
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState('')
  const [doneIsZip, setDoneIsZip] = useState(false)
  const [doneVideoCount, setDoneVideoCount] = useState(1)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  /** Dernière valeur serveur (yt-dlp) — souvent figée à ~5 % si le parse stderr ne matche pas. */
  const serverProgressRef = useRef(0)
  /** Barre affichée : suit le serveur ou monte doucement pour éviter l’effet « bloqué ». */
  const [smoothProgress, setSmoothProgress] = useState(0)

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  useEffect(() => () => stopPoll(), [stopPoll])

  /** Progression visuelle : avance lentement si le serveur ne renvoie pas de % fiables. */
  useEffect(() => {
    if (phase !== 'processing') return
    const tick = () => {
      setSmoothProgress((prev) => {
        const s = serverProgressRef.current
        if (s >= 100) return 100
        if (s > prev + 0.05) return s
        const ceiling = 93
        if (prev >= ceiling) return Math.max(prev, s)
        const bump = Math.max(0.55, (ceiling - prev) * 0.032)
        return Math.min(ceiling, Math.max(s, prev + bump))
      })
    }
    const id = window.setInterval(tick, 240)
    tick()
    return () => window.clearInterval(id)
  }, [phase])

  useEffect(() => {
    if (phase !== 'form' || isHostedDemo) {
      if (phase === 'form') setLiveTitle(null)
      return
    }
    const id = youtubeVideoId(url)
    if (!id) {
      setLiveTitle(null)
      return
    }
    const ac = new AbortController()
    const t = window.setTimeout(() => {
      const q = encodeURIComponent(url.trim())
      fetch(apiUrl(`/api/preview?url=${q}`), { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d: { title?: string }) => {
          if (typeof d.title === 'string') setLiveTitle(d.title)
          else setLiveTitle(null)
        })
        .catch(() => setLiveTitle(null))
    }, 380)
    return () => {
      window.clearTimeout(t)
      ac.abort()
    }
  }, [url, phase, isHostedDemo])

  const selectedUrls = useMemo(() => {
    return pickEntries.filter((e) => selectedIds[e.id]).map((e) => e.url)
  }, [pickEntries, selectedIds])

  const selectedCount = selectedUrls.length
  /** Même nombre que les lignes rendues dans la liste (un <li> par entrée). */
  const listedVideoCount = pickEntries.length

  useEffect(() => {
    if (phase !== 'done') return
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const z = 5
    const palette = ['#2563eb', '#1d4ed8', '#fde047', '#f472b6', '#34d399', '#ffffff']
    const t = window.setTimeout(() => {
      confetti({
        particleCount: 130,
        spread: 86,
        startVelocity: 38,
        origin: { y: 0.62 },
        zIndex: z,
        colors: palette,
      })
      confetti({
        particleCount: 55,
        angle: 55,
        spread: 50,
        origin: { x: 0, y: 0.62 },
        zIndex: z,
        colors: palette,
      })
      confetti({
        particleCount: 55,
        angle: 125,
        spread: 50,
        origin: { x: 1, y: 0.62 },
        zIndex: z,
        colors: palette,
      })
    }, 100)
    return () => window.clearTimeout(t)
  }, [phase])

  useEffect(() => {
    if (isHostedDemo) return
    fetch(apiUrl('/api/server-meta'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { allowShutdown?: boolean } | null) => {
        if (d?.allowShutdown === true) setShutdownAvailable(true)
      })
      .catch(() => {})
  }, [isHostedDemo])

  const shutdownServer = async () => {
    if (!shutdownAvailable) return
    if (
      !window.confirm(
        'Arrêter le serveur sur ton Mac ? La page ne répondra plus jusqu’à la prochaine ouverture.',
      )
    ) {
      return
    }
    try {
      const r = await fetch(apiUrl('/api/shutdown'), { method: 'POST' })
      if (!r.ok) throw new Error('shutdown failed')
      window.alert('Serveur arrêté. Tu peux fermer cet onglet et le terminal.')
    } catch {
      window.alert('Impossible d’arrêter le serveur (déjà arrêté ou non autorisé).')
    }
  }

  const reset = () => {
    stopPoll()
    setPhase('form')
    setJobId(null)
    setTitle('')
    setErrorMsg('')
    setThumbnailUrl(null)
    setDownloadProgress(0)
    setSmoothProgress(0)
    serverProgressRef.current = 0
    setLiveTitle(null)
    setPickEntries([])
    setSelectedIds({})
    setPickChannel(null)
    setPickChannelThumbFailed(false)
    setListError('')
    setDoneIsZip(false)
    setDoneVideoCount(1)
  }

  const pollJob = (id: string) => {
    pollRef.current = setInterval(async () => {
      try {
        const st = await fetch(apiUrl(`/api/jobs/${id}`))
        const j = await st.json()
        if (j.title) setTitle(j.title)
        if (typeof j.thumbnailUrl === 'string') setThumbnailUrl(j.thumbnailUrl)
        if (typeof j.progress === 'number') {
          serverProgressRef.current = j.progress
          setDownloadProgress(j.progress)
        }
        if (j.status === 'done') {
          stopPoll()
          setTitle(j.title || 'Vidéo')
          serverProgressRef.current = 100
          setDownloadProgress(100)
          setSmoothProgress(100)
          setDoneIsZip(j.isZip === true)
          setDoneVideoCount(typeof j.videoCount === 'number' ? j.videoCount : 1)
          setPhase('done')
        }
        if (j.status === 'error') {
          stopPoll()
          setSmoothProgress(0)
          serverProgressRef.current = 0
          setErrorMsg(j.error || 'Erreur inconnue')
          setPhase('error')
        }
      } catch {
        stopPoll()
        setErrorMsg('Erreur réseau')
        setPhase('error')
      }
    }, 500)
  }

  const startJobWithBody = async (body: Record<string, unknown>) => {
    setErrorMsg('')
    setListError('')
    setPhase('processing')
    setTitle('')
    setThumbnailUrl(
      typeof body.url === 'string'
        ? youtubeHqThumbnailUrl(body.url)
        : Array.isArray(body.urls) && body.urls.length > 0
          ? youtubeHqThumbnailUrl(String(body.urls[0]))
          : null,
    )
    setDownloadProgress(0)
    setSmoothProgress(0)
    serverProgressRef.current = 0
    try {
      const res = await fetch(apiUrl('/api/jobs'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Impossible de démarrer la conversion')
      }
      const id = data.jobId as string
      setJobId(id)
      if (typeof data.thumbnailUrl === 'string') {
        setThumbnailUrl(data.thumbnailUrl)
      }
      pollJob(id)
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Erreur')
      setPhase('error')
    }
  }

  /** Une seule vidéo : URL directe (sans passer par l’écran de sélection). */
  const startSingleVideoDownload = async () => {
    const u = url.trim()
    if (!u) return
    await startJobWithBody({ url: u, format })
  }

  const mapRawToEntries = (raw: Partial<PlaylistEntry>[]): PlaylistEntry[] => {
    return raw.map((e) => {
      const id = String(e.id ?? '')
      const thumb =
        absolutizeMediaUrl(e.thumbnailUrl) ||
        `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
      return {
        id,
        title: typeof e.title === 'string' ? e.title : 'Sans titre',
        url:
          typeof e.url === 'string' && e.url
            ? e.url
            : `https://www.youtube.com/watch?v=${id}`,
        thumbnailUrl: thumb,
        duration: typeof e.duration === 'number' && e.duration > 0 ? e.duration : null,
      }
    })
  }

  const mergeEntryLists = (
    prev: PlaylistEntry[],
    batch: PlaylistEntry[],
  ): PlaylistEntry[] => {
    const seen = new Set(prev.map((x) => x.id))
    const merged = [...prev]
    for (const e of batch) {
      if (!seen.has(e.id)) {
        seen.add(e.id)
        merged.push(e)
      }
    }
    return merged
  }

  const mergeSelectedForBatch = (
    prev: Record<string, boolean>,
    batch: PlaylistEntry[],
  ): Record<string, boolean> => {
    const next = { ...prev }
    for (const e of batch) {
      if (next[e.id] === undefined) next[e.id] = true
    }
    return next
  }

  const loadPlaylistEntries = async () => {
    const u = url.trim()
    if (!u || isHostedDemo) return
    setListError('')
    setLoadingList(true)
    try {
      const r = await fetch(apiUrl(`/api/entries?url=${encodeURIComponent(u)}`))
      const data = await r.json().catch(() => ({}))
      if (!r.ok) {
        throw new Error(data.error || 'Impossible de charger la liste')
      }
      let allEntries = mapRawToEntries((data.entries as Partial<PlaylistEntry>[]) || [])
      if (!allEntries.length) {
        throw new Error('Aucune vidéo dans cette liste.')
      }
      const listing =
        typeof data.listingUrl === 'string' && data.listingUrl
          ? data.listingUrl
          : u
      let rangeEnd =
        typeof (data.range as { end?: number } | undefined)?.end === 'number'
          ? (data.range as { end: number }).end
          : allEntries.length
      let hasMore = data.hasMore === true || data.truncated === true

      const ch = data.channel as PickChannel | null | undefined
      setPickChannelThumbFailed(false)
      if (ch && typeof ch.name === 'string') {
        setPickChannel({
          name: ch.name,
          thumbnailUrl: absolutizeMediaUrl(ch.thumbnailUrl),
          contextLine: typeof ch.contextLine === 'string' ? ch.contextLine : null,
          totalVideos: typeof ch.totalVideos === 'number' ? ch.totalVideos : null,
        })
      } else {
        setPickChannel(null)
      }

      let sel: Record<string, boolean> = {}
      for (const e of allEntries) sel[e.id] = true
      setPickEntries(allEntries)
      setSelectedIds(sel)
      setPhase('pick')

      let pages = 1
      while (
        hasMore &&
        pages < MAX_LISTING_PAGES &&
        allEntries.length < MAX_LISTING_ENTRIES
      ) {
        const nextStart = rangeEnd + 1
        const nextEnd = rangeEnd + ENTRIES_PAGE_SIZE
        const q = new URLSearchParams({
          url: listing,
          playlist_start: String(nextStart),
          playlist_end: String(nextEnd),
        })
        const r2 = await fetch(apiUrl(`/api/entries?${q.toString()}`))
        const data2 = await r2.json().catch(() => ({}))
        if (!r2.ok) break
        const batch = mapRawToEntries((data2.entries as Partial<PlaylistEntry>[]) || [])
        if (!batch.length) break
        allEntries = mergeEntryLists(allEntries, batch)
        sel = mergeSelectedForBatch(sel, batch)
        setPickEntries(allEntries)
        setSelectedIds(sel)
        const r2Range = data2.range as { end?: number } | undefined
        rangeEnd = typeof r2Range?.end === 'number' ? r2Range.end : nextEnd
        hasMore = data2.hasMore === true || data2.truncated === true
        pages += 1
      }
    } catch (e) {
      setListError(e instanceof Error ? e.message : 'Erreur')
    } finally {
      setLoadingList(false)
    }
  }

  const startBatchFromPick = async () => {
    if (selectedCount < 1) return
    await startJobWithBody({ urls: selectedUrls, format })
  }

  const toggleEntry = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const selectAllEntries = () => {
    const next: Record<string, boolean> = {}
    for (const e of pickEntries) next[e.id] = true
    setSelectedIds(next)
  }

  const selectNoneEntries = () => {
    const next: Record<string, boolean> = {}
    for (const e of pickEntries) next[e.id] = false
    setSelectedIds(next)
  }

  const backToFormFromPick = () => {
    setPhase('form')
    setPickEntries([])
    setSelectedIds({})
    setPickChannel(null)
    setPickChannelThumbFailed(false)
    setListError('')
  }

  const downloadHref = jobId ? apiUrl(`/api/jobs/${jobId}/download`) : '#'

  const livePreviewUrl = useMemo(
    () => (phase === 'form' ? youtubeHqThumbnailUrl(url) : null),
    [phase, url],
  )

  const thumbMaxRes = thumbnailUrl?.includes('hqdefault')
    ? youtubeMaxResThumbnailUrl(thumbnailUrl)
    : null
  const displayTitleProcessing = title || liveTitle

  const showIndeterminate =
    phase === 'processing' && downloadProgress < 4 && !displayTitleProcessing

  const showLoadListButton = useMemo(
    () => youtubeUrlIsListSource(url),
    [url],
  )

  useEffect(() => {
    if (!showLoadListButton) setListError('')
  }, [showLoadListButton])

  return (
    <div className={`app${isHostedDemo ? ' app--with-banner' : ''}`}>
      {isHostedDemo && (
        <div className="hosting-banner" role="status">
          <strong>Démo hébergée</strong> — le téléchargement ne fonctionne pas depuis ce site : le
          navigateur ne peut pas lancer <code>yt-dlp</code> sur ton ordinateur, et une page HTTPS
          (Vercel) ne peut pas joindre un serveur sur <code>localhost</code>. Lance l’app en local :{' '}
          <code>npm run start:app</code> puis ouvre <code>http://127.0.0.1:8787</code> (voir README).
        </div>
      )}
      <main className={`card${phase === 'pick' ? ' card--pick' : ''}`}>
        {phase === 'form' && (
          <div className="phase-panel">
            <h1>Vidéo, playlist ou chaîne YouTube</h1>
            <p className="lead-in">
              {showLoadListButton ? (
                <>
                  Playlist ou chaîne : utilise <strong>Charger la liste</strong> pour tout parcourir,
                  ou <strong>Télécharger cette vidéo</strong> pour ne prendre que la vidéo de l’URL.
                </>
              ) : (
                <>
                  Colle un lien de vidéo, choisis MP3 ou MP4. Pour une playlist ou une chaîne, colle
                  son URL : <strong>Charger la liste</strong> s’affichera alors.
                </>
              )}
            </p>
            {(livePreviewUrl || liveTitle) && (
              <div className="preview-above-input">
                {livePreviewUrl && (
                  <div className="thumb-frame thumb-frame--live" aria-hidden>
                    <img
                      className="thumb-preview"
                      src={youtubeMaxResThumbnailUrl(livePreviewUrl)}
                      alt=""
                      decoding="async"
                      loading="eager"
                      onError={(e) => {
                        if (livePreviewUrl && e.currentTarget.src !== livePreviewUrl) {
                          e.currentTarget.src = livePreviewUrl
                        }
                      }}
                    />
                  </div>
                )}
                {liveTitle && (
                  <p className="preview-video-title">{liveTitle}</p>
                )}
              </div>
            )}
            <input
              className="url-input"
              type="url"
              inputMode="url"
              placeholder="youtube.com/watch…, playlist, ou youtube.com/@…/videos"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={isHostedDemo}
            />
            {listError && <p className="list-error">{listError}</p>}
            <div className="row-bottom">
              <div className="format-toggle" role="group" aria-label="Format de sortie">
                <button
                  type="button"
                  className={format === 'mp3' ? 'active' : ''}
                  onClick={() => setFormat('mp3')}
                  disabled={isHostedDemo}
                >
                  MP3
                </button>
                <button
                  type="button"
                  className={format === 'mp4' ? 'active' : ''}
                  onClick={() => setFormat('mp4')}
                  disabled={isHostedDemo}
                >
                  MP4
                </button>
              </div>
            </div>
            <div
              className={`form-actions${showLoadListButton ? '' : ' form-actions--single'}`}
            >
              {showLoadListButton && (
                <div className="form-actions__list-slot">
                  <button
                    type="button"
                    className={`btn-convert btn-convert--secondary${loadingList ? ' btn-convert--busy' : ''}`}
                    onClick={loadPlaylistEntries}
                    disabled={!url.trim() || isHostedDemo || loadingList}
                  >
                    {loadingList ? (
                      <span className="btn-busy-label">
                        <span className="btn-busy-spinner" aria-hidden />
                        Chargement
                        <span className="btn-busy-dots" aria-hidden>
                          <span />
                          <span />
                          <span />
                        </span>
                      </span>
                    ) : (
                      'Charger la liste'
                    )}
                  </button>
                </div>
              )}
              <button
                type="button"
                className="btn-convert"
                onClick={startSingleVideoDownload}
                disabled={!url.trim() || isHostedDemo || !youtubeVideoId(url)}
                title={
                  youtubeVideoId(url)
                    ? showLoadListButton
                      ? 'Télécharge uniquement la vidéo mise en avant (pas toute la playlist / chaîne)'
                      : 'Télécharge cette vidéo'
                    : 'Colle une URL YouTube valide'
                }
              >
                Télécharger cette vidéo
              </button>
            </div>
          </div>
        )}

        {phase === 'pick' && (
          <div className="phase-panel">
            <h1 className="pick-screen-title">Choisis les vidéos</h1>
            {pickChannel && (
              <div className={`pick-channel-hero${loadingList ? ' pick-channel-hero--loading' : ''}`}>
                <div className="pick-channel-avatar-wrap">
                  {pickChannel.thumbnailUrl && !pickChannelThumbFailed ? (
                    <img
                      className="pick-channel-avatar"
                      src={pickChannel.thumbnailUrl}
                      alt=""
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setPickChannelThumbFailed(true)}
                    />
                  ) : (
                    <div className="pick-channel-avatar pick-channel-avatar--placeholder" aria-hidden>
                      ▶
                    </div>
                  )}
                </div>
                <div className="pick-channel-text">
                  <h2 className="pick-channel-name">{pickChannel.name}</h2>
                  {pickChannel.contextLine && (
                    <p className="pick-channel-context">{pickChannel.contextLine}</p>
                  )}
                  <p className="pick-channel-meta">
                    {listedVideoCount} vidéo{listedVideoCount > 1 ? 's' : ''} listée
                    {listedVideoCount > 1 ? 's' : ''}
                    {loadingList ? ' · chargement de la liste…' : ''}
                  </p>
                </div>
              </div>
            )}
            {!pickChannel && (
              <p className="lead-in pick-lead-muted">
                {listedVideoCount} vidéo{listedVideoCount > 1 ? 's' : ''}
                {loadingList ? ' — chargement…' : ''} — coche celles à télécharger.
              </p>
            )}
            <div className="pick-toolbar">
              <button type="button" className="btn-text" onClick={selectAllEntries}>
                Tout sélectionner
              </button>
              <button type="button" className="btn-text" onClick={selectNoneEntries}>
                Tout désélectionner
              </button>
            </div>
            <ul
              className={`pick-list pick-list--thumbs${loadingList ? ' pick-list--loading' : ''}`}
              aria-label="Vidéos disponibles"
            >
              {pickEntries.map((e) => {
                const dur = formatDuration(e.duration)
                return (
                  <li key={e.id}>
                    <label className="pick-row-card">
                      <input
                        type="checkbox"
                        checked={!!selectedIds[e.id]}
                        onChange={() => toggleEntry(e.id)}
                      />
                      <span className="pick-row-card-thumb-wrap">
                        <img
                          className="pick-row-card-thumb"
                          src={e.thumbnailUrl}
                          alt=""
                          decoding="async"
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={(ev) => {
                            const fb = `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`
                            if (ev.currentTarget.src !== fb) ev.currentTarget.src = fb
                          }}
                        />
                        {dur && <span className="pick-row-card-duration">{dur}</span>}
                      </span>
                      <span className="pick-row-card-body">
                        <span className="pick-row-card-title">{e.title}</span>
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
            <div className="row-bottom pick-footer">
              <div className="format-toggle" role="group" aria-label="Format de sortie">
                <button
                  type="button"
                  className={format === 'mp3' ? 'active' : ''}
                  onClick={() => setFormat('mp3')}
                >
                  MP3
                </button>
                <button
                  type="button"
                  className={format === 'mp4' ? 'active' : ''}
                  onClick={() => setFormat('mp4')}
                >
                  MP4
                </button>
              </div>
            </div>
            <div className="form-actions form-actions--pick">
              <button type="button" className="btn-convert btn-convert--secondary" onClick={backToFormFromPick}>
                Retour
              </button>
              <button
                type="button"
                className="btn-convert"
                onClick={startBatchFromPick}
                disabled={selectedCount < 1}
              >
                Télécharger ({selectedCount})
              </button>
            </div>
          </div>
        )}

        {phase === 'processing' && (
          <div className="phase-panel">
            <h1>Colle une URL de vidéo valide</h1>
            {(thumbnailUrl || displayTitleProcessing) && (
              <div className="preview-above-input">
                {thumbnailUrl && (
                  <div className="thumb-frame thumb-frame--processing">
                    <img
                      className="thumb-preview"
                      src={thumbMaxRes || thumbnailUrl}
                      alt=""
                      decoding="async"
                      onError={(e) => {
                        if (thumbnailUrl && e.currentTarget.src !== thumbnailUrl) {
                          e.currentTarget.src = thumbnailUrl
                        }
                      }}
                    />
                  </div>
                )}
                {displayTitleProcessing && (
                  <p className="preview-video-title">{displayTitleProcessing}</p>
                )}
              </div>
            )}
            <input
              className="url-input"
              type="url"
              value={url}
              disabled
              readOnly
            />
            <div
              className="progress-block"
              role="progressbar"
              aria-valuemin={showIndeterminate ? undefined : 0}
              aria-valuemax={showIndeterminate ? undefined : 100}
              aria-valuenow={showIndeterminate ? undefined : Math.round(smoothProgress)}
              aria-busy={showIndeterminate}
              aria-label="Progression du téléchargement"
            >
              <div className="progress-track progress-track--active">
                <div
                  className={
                    showIndeterminate
                      ? 'progress-fill progress-fill--indeterminate'
                      : 'progress-fill progress-fill--animated'
                  }
                  style={
                    showIndeterminate
                      ? undefined
                      : { width: `${Math.max(0, Math.min(100, smoothProgress))}%` }
                  }
                />
              </div>
              <span className={`progress-label progress-label--active${showIndeterminate ? ' progress-label--pulse' : ''}`}>
                {showIndeterminate
                  ? 'Préparation…'
                  : `${Math.round(smoothProgress)} %`}
              </span>
            </div>
            <div className="status-pill processing status-pill--busy" style={{ marginTop: '1rem' }}>
              <span className="status-pill-busy-icon" aria-hidden />
              <span>
                {displayTitleProcessing
                  ? 'Téléchargement et conversion'
                  : 'Récupération des infos'}
              </span>
              <span className="status-pill-dots" aria-hidden>
                <span />
                <span />
                <span />
              </span>
            </div>
          </div>
        )}

        {phase === 'done' && jobId && (
          <div className="phase-panel">
            <h1>Colle une URL de vidéo valide</h1>
            {(thumbnailUrl || title) && (
              <div className="preview-above-input" aria-live="polite">
                {thumbnailUrl && (
                  <div className="thumb-frame thumb-frame--success">
                    <img
                      className="thumb-preview"
                      src={thumbMaxRes || thumbnailUrl}
                      alt=""
                      decoding="async"
                      onError={(e) => {
                        if (thumbnailUrl && e.currentTarget.src !== thumbnailUrl) {
                          e.currentTarget.src = thumbnailUrl
                        }
                      }}
                    />
                  </div>
                )}
                {(title || liveTitle) && (
                  <p className="preview-video-title">{title || liveTitle}</p>
                )}
              </div>
            )}
            <div className="status-pill status-pill--success">
              {doneIsZip ? (
                <>
                  Téléchargement terminé — archive ZIP ({doneVideoCount} vidéo
                  {doneVideoCount > 1 ? 's' : ''}). Enregistre le fichier avec le bouton ci-dessous.
                </>
              ) : (
                <>
                  Téléchargement terminé — ta vidéo est prête. Enregistre le fichier sur ton ordinateur
                  avec le bouton ci-dessous.
                </>
              )}
            </div>
            <div className="actions-done">
              <a className="btn-pill" href={downloadHref} download>
                Télécharger
              </a>
              <button type="button" className="btn-pill secondary" onClick={reset}>
                Suivant
              </button>
            </div>
          </div>
        )}

        {phase === 'error' && (
          <div className="phase-panel">
            <h1>Colle une URL de vidéo valide</h1>
            <div className="status-pill error">{errorMsg}</div>
            <div className="actions-done">
              <button type="button" className="btn-pill" onClick={reset}>
                Réessayer
              </button>
            </div>
          </div>
        )}

        {shutdownAvailable && !isHostedDemo && (
          <div className="shutdown-row">
            <button type="button" className="btn-shutdown" onClick={shutdownServer}>
              Éteindre le serveur
            </button>
          </div>
        )}
      </main>
    </div>
  )
}
