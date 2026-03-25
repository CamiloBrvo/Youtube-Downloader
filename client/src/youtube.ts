/** Aligné sur la logique serveur (`server/index.js`) pour la même miniature. */

const ID_RE = /^[\w-]{11}$/

function normalizeForParse(raw: string): string {
  const s = raw.trim()
  if (!s) return s
  if (/^https?:\/\//i.test(s)) return s
  return `https://${s}`
}

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'youtu.be',
  'm.youtube.com',
  'music.youtube.com',
])

export function youtubeVideoId(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  try {
    const u = new URL(normalizeForParse(s))
    const h = u.hostname.replace(/^www\./, '')
    if (!ALLOWED_HOSTS.has(h)) return null
    if (h === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0]
      return id && ID_RE.test(id) ? id : null
    }
    if (h.includes('youtube.com')) {
      if (u.pathname === '/watch' || u.pathname.startsWith('/watch')) {
        const v = u.searchParams.get('v')
        if (v && ID_RE.test(v)) return v
      }
      const p = u.pathname.split('/').filter(Boolean)
      if (p[0] === 'embed' && p[1] && ID_RE.test(p[1])) return p[1]
      if (p[0] === 'shorts' && p[1] && ID_RE.test(p[1])) return p[1]
      if (p[0] === 'live' && p[1] && ID_RE.test(p[1])) return p[1]
    }
    return null
  } catch {
    return null
  }
}

export function youtubeHqThumbnailUrl(raw: string): string | null {
  const id = youtubeVideoId(raw)
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null
}

export function youtubeMaxResThumbnailUrl(hqUrl: string): string {
  return hqUrl.replace('/hqdefault.jpg', '/maxresdefault.jpg')
}
