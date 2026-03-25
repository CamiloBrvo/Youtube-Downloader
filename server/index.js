import express from 'express';
import cors from 'cors';
import archiver from 'archiver';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const PORT = process.env.PORT || 8787;

/** Si défini par le script de lancement, la page peut appeler POST /api/shutdown. */
const allowShutdown = process.env.YTDL_ALLOW_SHUTDOWN === '1';

app.use(cors({ origin: true }));
app.use(express.json({ limit: '32kb' }));

app.get('/api/server-meta', (req, res) => {
  res.json({ allowShutdown });
});

app.post('/api/shutdown', (req, res) => {
  if (!allowShutdown) {
    return res.status(403).json({ error: 'Arrêt distant désactivé pour ce serveur.' });
  }
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 120);
});

const jobs = new Map();

/** Même binaire que le script Python avec `run.sh` / venv : évite un yt-dlp global obsolète. */
function ytDlpBin() {
  if (process.env.YT_DLP_PATH) return process.env.YT_DLP_PATH;
  const repoVenvUnix = path.join(__dirname, '../../venv/bin/yt-dlp');
  const repoVenvWin = path.join(__dirname, '../../venv/Scripts/yt-dlp.exe');
  if (fs.existsSync(repoVenvUnix)) return repoVenvUnix;
  if (fs.existsSync(repoVenvWin)) return repoVenvWin;
  return 'yt-dlp';
}

/**
 * Qualité max : meilleure piste vidéo + meilleure audio (DASH), fusion en MP4.
 * Chaînes de repli si fusion impossible (progressif, seul flux « best », etc.).
 */
const FORMAT_MP4_MAX =
  'bestvideo*+bestaudio/bestvideo+bestaudio/best[ext=mp4]/best/worst';

/** Meilleure piste audio seule ; repli si besoin. */
const FORMAT_MP3_AUDIO = 'bestaudio*/bestaudio/best/worst';

/** Taille par défaut d’une page de vidéos (pagination). */
const DEFAULT_PLAYLIST_PAGE_SIZE = 250;

/** Plage max par requête yt-dlp (évite les réponses énormes). */
const MAX_PLAYLIST_PAGE_SIZE = 500;

/** Nombre max de vidéos par lot de téléchargement. */
const MAX_BATCH_URLS = 100;

function normalizeUrlForParse(raw) {
  const s = raw.trim();
  if (!s) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function isYouTubeUrl(url) {
  try {
    const u = new URL(normalizeUrlForParse(url.trim()));
    const host = u.hostname.replace(/^www\./, '');
    return ['youtube.com', 'youtu.be', 'm.youtube.com', 'music.youtube.com'].includes(host);
  } catch {
    return false;
 }
}

/** URL absolue https (évite //… qui casse en file:// ou certains contextes). */
function absolutizeUrl(u) {
  if (typeof u !== 'string') return null;
  const s = u.trim();
  if (!s) return null;
  if (s.startsWith('//')) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

/**
 * Pour une chaîne : garantit l’onglet « Vidéos » afin que yt-dlp liste toutes les vidéos.
 * Ne modifie pas les URLs de playlist (?list=) ni les vidéos seules.
 */
function normalizeYouTubeListingUrl(raw) {
  const normalized = normalizeUrlForParse(raw.trim());
  let u;
  try {
    u = new URL(normalized);
  } catch {
    return normalized;
  }
  if (u.searchParams.has('list')) return normalized;

  const host = u.hostname.replace(/^www\./, '');
  if (!host.includes('youtube.com') && host !== 'm.youtube.com') return normalized;

  const segments = u.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (segments.length === 0) return normalized;

  const tabOk = new Set([
    'videos',
    'shorts',
    'streams',
    'playlists',
    'community',
    'featured',
    'about',
    'releases',
  ]);

  if (segments[0]?.startsWith('@')) {
    if (segments.length === 1) {
      u.pathname = `/${segments[0]}/videos`;
      u.search = '';
      return u.toString();
    }
    if (segments.length === 2 && !tabOk.has(segments[1])) {
      u.pathname = `/${segments[0]}/videos`;
      u.search = '';
      return u.toString();
    }
  }

  if (segments[0] === 'channel' && segments[1] && segments.length === 2) {
    u.pathname = `/channel/${segments[1]}/videos`;
    u.search = '';
    return u.toString();
  }
  if (segments[0] === 'c' && segments[1] && segments.length === 2) {
    u.pathname = `/c/${segments[1]}/videos`;
    u.search = '';
    return u.toString();
  }
  if (segments[0] === 'user' && segments[1] && segments.length === 2) {
    u.pathname = `/user/${segments[1]}/videos`;
    u.search = '';
    return u.toString();
  }

  return normalized;
}

/** Extrait l’id vidéo pour la miniature officielle YouTube (hqdefault ≈ toujours présent). */
function youtubeVideoId(rawUrl) {
  try {
    const u = new URL(normalizeUrlForParse(rawUrl.trim()));
    const h = u.hostname.replace(/^www\./, '');
    if (h === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[\w-]{11}$/.test(id) ? id : null;
    }
    if (h.includes('youtube.com')) {
      if (u.pathname === '/watch' || u.pathname.startsWith('/watch')) {
        const v = u.searchParams.get('v');
        if (v && /^[\w-]{11}$/.test(v)) return v;
      }
      const p = u.pathname.split('/').filter(Boolean);
      if (p[0] === 'embed' && p[1] && /^[\w-]{11}$/.test(p[1])) return p[1];
      if (p[0] === 'shorts' && p[1] && /^[\w-]{11}$/.test(p[1])) return p[1];
      if (p[0] === 'live' && p[1] && /^[\w-]{11}$/.test(p[1])) return p[1];
    }
    return null;
  } catch {
    return null;
  }
}

function youtubeThumbnailUrl(rawUrl) {
  const id = youtubeVideoId(rawUrl);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}

/** Meilleure URL de miniature vidéo dans un tableau yt-dlp `thumbnails`. */
function pickBestThumbnailUrl(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return null;
  const ok = thumbnails.filter((t) => t && typeof t.url === 'string');
  if (!ok.length) return null;
  ok.sort((a, b) => (b.width || 0) - (a.width || 0));
  return absolutizeUrl(ok[0].url);
}

/**
 * Avatar chaîne : préfère les miniatures carrées (évite la bannière large qui peut poser problème).
 */
function pickChannelAvatarUrl(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return null;
  const ok = thumbnails
    .map((t) => {
      const url = absolutizeUrl(t?.url);
      const w = typeof t?.width === 'number' ? t.width : 0;
      const h = typeof t?.height === 'number' ? t.height : 0;
      return url ? { url, w, h } : null;
    })
    .filter(Boolean);
  if (!ok.length) return null;

  const square = ok.filter((x) => {
    if (x.w < 72 || x.h < 72) return false;
    const r = x.w / Math.max(x.h, 1);
    return r >= 0.78 && r <= 1.35;
  });
  const pool = square.length ? square : ok;
  pool.sort((a, b) => b.w * b.h - a.w * a.h);
  return pool[0].url;
}

/**
 * Infos chaîne / playlist depuis la racine JSON yt-dlp.
 * @returns {{ name: string, thumbnailUrl: string | null, contextLine: string | null, totalVideos: number | null } | null}
 */
function extractChannelMeta(data, entryCount) {
  if (!data || typeof data !== 'object') return null;
  const channelName =
    typeof data.channel === 'string' && data.channel.trim()
      ? data.channel.trim()
      : null;
  const uploader =
    typeof data.uploader === 'string' && data.uploader.trim()
      ? data.uploader.trim()
      : null;
  const playlistTitle =
    typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null;
  const thumb =
    pickChannelAvatarUrl(data.thumbnails) ||
    absolutizeUrl(typeof data.thumbnail === 'string' ? data.thumbnail : null) ||
    pickBestThumbnailUrl(data.thumbnails);
  const playlistCount =
    typeof data.playlist_count === 'number' && data.playlist_count >= 0
      ? data.playlist_count
      : null;

  const name = channelName || uploader || playlistTitle;
  if (!name && !thumb && entryCount < 2) return null;

  let contextLine = null;
  if (playlistTitle && channelName && playlistTitle !== channelName) {
    contextLine = playlistTitle;
  } else if (playlistTitle && uploader && !channelName && playlistTitle !== uploader) {
    contextLine = playlistTitle;
  }

  return {
    name: name || 'YouTube',
    thumbnailUrl: thumb,
    contextLine,
    totalVideos: playlistCount,
  };
}

function normalizePlaylistEntry(e) {
  if (!e || typeof e !== 'object') return null;
  let id = typeof e.id === 'string' ? e.id : '';
  if (!id) {
    const cand = typeof e.url === 'string' ? e.url : typeof e.webpage_url === 'string' ? e.webpage_url : '';
    id = youtubeVideoId(cand) || '';
  }
  if (!id) return null;
  const title =
    typeof e.title === 'string' && e.title.trim() ? e.title.trim() : 'Sans titre';
  let watchUrl =
    typeof e.url === 'string'
      ? e.url
      : typeof e.webpage_url === 'string'
        ? e.webpage_url
        : null;
  if (!watchUrl || !isYouTubeUrl(watchUrl)) {
    watchUrl = `https://www.youtube.com/watch?v=${id}`;
  } else {
    watchUrl = normalizeUrlForParse(watchUrl);
  }
  const thumbFromEntry = pickBestThumbnailUrl(e.thumbnails);
  const thumbnailUrl =
    thumbFromEntry || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  let duration = null;
  if (typeof e.duration === 'number' && e.duration > 0) {
    duration = e.duration;
  }
  return { id, title, url: watchUrl, thumbnailUrl, duration };
}

/**
 * @param {string} rawOut stdout yt-dlp --flat-playlist --dump-single-json
 * @param {number} playlistStart yt-dlp --playlist-start
 * @param {number} playlistEnd yt-dlp --playlist-end
 * @returns {{ entries: object[], hasMore: boolean, channel: object | null }}
 */
function parsePlaylistEntriesJson(rawOut, playlistStart, playlistEnd) {
  const text = rawOut.trim();
  if (!text) return { entries: [], hasMore: false, channel: null };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { entries: [], hasMore: false, channel: null };
  }
  if (data == null || typeof data !== 'object') {
    return { entries: [], hasMore: false, channel: null };
  }
  const rawList =
    Array.isArray(data.entries) && data.entries.length > 0 ? data.entries : [data];
  const seen = new Set();
  const entries = [];
  for (const e of rawList) {
    const n = normalizePlaylistEntry(e);
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    entries.push(n);
  }
  const pageCap = Math.max(0, playlistEnd - playlistStart + 1);
  const n = entries.length;
  const playlistCount =
    typeof data.playlist_count === 'number' && data.playlist_count >= 0
      ? data.playlist_count
      : null;
  const hasMore =
    pageCap > 0 &&
    n >= pageCap &&
    (playlistCount == null || playlistEnd < playlistCount);

  let channel = extractChannelMeta(data, entries.length);
  if (!channel && entries.length > 1) {
    channel = {
      name: 'Vidéos',
      thumbnailUrl: absolutizeUrl(entries[0].thumbnailUrl) || entries[0].thumbnailUrl,
      contextLine: null,
      totalVideos: null,
    };
  }
  return { entries, hasMore, channel };
}

function zipMediaFiles(absPaths, destZip) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destZip);
    const archive = archiver('zip', { zlib: { level: 5 } });
    output.on('close', () => resolve());
    archive.on('error', reject);
    archive.pipe(output);
    const tally = new Map();
    for (const fp of absPaths) {
      let base = path.basename(fp);
      const c = tally.get(base) || 0;
      tally.set(base, c + 1);
      if (c > 0) {
        const p = path.parse(base);
        base = `${p.name}-${c}${p.ext}`;
      }
      archive.file(fp, { name: base });
    }
    archive.finalize();
  });
}

/**
 * Extrait progression réelle depuis stderr yt-dlp : %, taille totale du flux courant, fragments.
 * @returns {{ pct: number, totalBytes: number | null } | null}
 */
function parseYtDlpProgressLine(line) {
  const frag = line.match(/\[download\][^\n]*?[Ff]ragment\s+(\d+)\s*\/\s*(\d+)/);
  if (frag) {
    const cur = parseInt(frag[1], 10);
    const tot = parseInt(frag[2], 10);
    if (tot > 0) return { pct: Math.min(100, Math.max(0, (cur / tot) * 100)), totalBytes: null };
  }

  const withSize = line.match(
    /\[download\]\s+([\d.]+)%\s+of\s+~?\s*([\d.]+)\s*(KiB|MiB|GiB|B)\b/i,
  );
  if (withSize) {
    const pct = Math.min(100, Math.max(0, parseFloat(withSize[1])));
    const size = parseFloat(withSize[2]);
    const u = withSize[3];
    const mult =
      /^KiB$/i.test(u) ? 1024
      : /^MiB$/i.test(u) ? 1024 ** 2
      : /^GiB$/i.test(u) ? 1024 ** 3
      : 1;
    return { pct, totalBytes: size * mult };
  }

  const pctOnly = line.match(/\[download\]\s+([\d.]+)%/);
  if (pctOnly) {
    return {
      pct: Math.min(100, Math.max(0, parseFloat(pctOnly[1]))),
      totalBytes: null,
    };
  }
  return null;
}

/**
 * % global ≈ octets déjà téléchargés / total estimé, d’après « X% of YY MiB » sur chaque segment.
 * Si un 2ᵉ téléchargement démarre (chute du %), on fige le segment précédent avec sa dernière taille connue.
 */
function createByteWeightedProgress() {
  let bytesDonePrior = 0;
  let segmentTotalBytes = null;
  let lastPct = -1;
  let multiSegment = false;

  return (parsed) => {
    if (!parsed) return null;
    const { pct, totalBytes } = parsed;
    const newSegment = lastPct >= 35 && pct < lastPct - 15 && lastPct > 20;

    if (newSegment) {
      multiSegment = true;
      if (segmentTotalBytes != null && segmentTotalBytes > 0) {
        bytesDonePrior += segmentTotalBytes * (Math.min(lastPct, 100) / 100);
      }
      segmentTotalBytes = totalBytes != null && totalBytes > 0 ? totalBytes : null;
    } else if (totalBytes != null && totalBytes > 0) {
      segmentTotalBytes = totalBytes;
    }
    lastPct = pct;

    if (segmentTotalBytes != null && segmentTotalBytes > 0) {
      const grandTotal = bytesDonePrior + segmentTotalBytes;
      const grandDone = bytesDonePrior + (pct / 100) * segmentTotalBytes;
      if (grandTotal > 0) {
        return Math.min(99, Math.max(0, (grandDone / grandTotal) * 100));
      }
    }

    if (multiSegment) {
      return Math.min(99, 50 + (pct / 100) * 49);
    }

    return Math.min(99, pct);
  };
}

function runWithProgress(cmd, args, { cwd, onProgress, job } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let lineBuf = '';
    const toOverall = typeof onProgress === 'function' ? createByteWeightedProgress() : null;

    const feedStderr = (chunk) => {
      err += chunk;
      if (err.length > 12000) err = err.slice(-12000);
      lineBuf += chunk;
      const parts = lineBuf.split(/\r\n|\n|\r/);
      lineBuf = parts.pop() ?? '';
      for (const line of parts) {
        if (!line.trim()) continue;
        if (job && /\[Merger\].*Merg/i.test(line)) {
          job.progress = Math.max(job.progress ?? 0, 97);
          continue;
        }
        if (job && /\[ExtractAudio\].*Destination/i.test(line)) {
          job.progress = Math.max(job.progress ?? 0, 97);
          continue;
        }
        const parsed = parseYtDlpProgressLine(line);
        if (parsed && toOverall) {
          const overall = toOverall(parsed);
          if (overall != null) onProgress(overall);
        }
      }
    };

    proc.stdout?.on('data', (d) => { out += d.toString(); });
    proc.stderr?.on('data', (d) => feedStderr(d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (lineBuf.trim()) {
        if (job && /\[Merger\].*Merg/i.test(lineBuf)) job.progress = Math.max(job.progress ?? 0, 97);
        if (job && /\[ExtractAudio\].*Destination/i.test(lineBuf)) {
          job.progress = Math.max(job.progress ?? 0, 97);
        }
        const parsed = parseYtDlpProgressLine(lineBuf);
        if (parsed && toOverall) {
          const overall = toOverall(parsed);
          if (overall != null) onProgress(overall);
        }
      }
      if (code === 0) resolve(out);
      else reject(new Error(formatYtDlpStderr(err) || `Processus terminé avec le code ${code}`));
    });
  });
}

/** Réduit le bruit des WARNING yt-dlp pour l’UI ; message actionnable en français quand c’est possible. */
function formatYtDlpStderr(raw) {
  const tail = raw.length > 8000 ? raw.slice(-8000) : raw;
  const errLines = tail.match(/^ERROR:.+$/gm);
  const lastErr = errLines?.length ? errLines[errLines.length - 1] : '';
  const lastErrLower = lastErr.toLowerCase();

  if (lastErrLower.includes('drm')) {
    return 'Cette vidéo est protégée par DRM : yt-dlp ne peut pas la récupérer. Essaie une autre vidéo ou un autre contenu (ex. pas uniquement streaming « TV » / expériences YouTube).';
  }
  if (lastErrLower.includes('private video') || lastErrLower.includes('private')) {
    return 'Vidéo privée ou inaccessible.';
  }
  if (lastErrLower.includes('video unavailable') || lastErrLower.includes('unavailable')) {
    return 'Vidéo indisponible ou supprimée.';
  }
  if (/older than 90 days|nsig extraction failed/i.test(tail)) {
    return `${lastErr.replace(/^ERROR:\s*/i, '').trim() || 'Échec yt-dlp.'} Mets à jour yt-dlp (ex. pip install -U yt-dlp ou yt-dlp -U) puis réessaie.`;
  }
  if (lastErr) return lastErr.replace(/^ERROR:\s*\[[^\]]+\]\s*[^:]+:\s*/i, '').trim() || lastErr;
  return tail.slice(-4000).trim();
}

function run(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    proc.stdout?.on('data', (d) => { out += d.toString(); });
    proc.stderr?.on('data', (d) => {
      err += d.toString();
      if (err.length > 12000) err = err.slice(-12000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(formatYtDlpStderr(err) || `Processus terminé avec le code ${code}`));
    });
  });
}

async function fetchTitle(url) {
  try {
    const out = await run(ytDlpBin(), [
      '--print', '%(title)s', '--skip-download', '--no-playlist', '--no-warnings', url,
    ]);
    const line = out.trim().split('\n').filter(Boolean).pop();
    return line || 'Vidéo';
  } catch {
    return 'Vidéo';
  }
}

/** Titre + miniature sans lancer yt-dlp (oEmbed YouTube). */
app.get('/api/preview', async (req, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!url || !isYouTubeUrl(url)) {
    return res.status(400).json({ error: 'URL YouTube invalide' });
  }
  try {
    const normalized = normalizeUrlForParse(url);
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(normalized)}&format=json`;
    const r = await fetch(oembedUrl, {
      headers: { 'User-Agent': 'web-downloader/1.0', Accept: 'application/json' },
    });
    if (!r.ok) return res.status(502).json({ error: 'oEmbed indisponible' });
    const j = await r.json();
    res.json({
      title: typeof j.title === 'string' ? j.title : null,
      thumbnailUrl: youtubeThumbnailUrl(url),
    });
  } catch {
    res.status(502).json({ error: 'Échec aperçu' });
  }
});

async function entriesFromOEmbed(normalizedUrl, videoId) {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(normalizedUrl)}&format=json`;
  const r = await fetch(oembedUrl, {
    headers: { 'User-Agent': 'web-downloader/1.0', Accept: 'application/json' },
  });
  if (!r.ok) return null;
  const j = await r.json();
  const thumb = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  const entries = [
    {
      id: videoId,
      title: typeof j.title === 'string' ? j.title : 'Vidéo',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      thumbnailUrl: thumb,
      duration: null,
    },
  ];
  const author =
    typeof j.author_name === 'string' && j.author_name.trim()
      ? j.author_name.trim()
      : null;
  const channel = author
    ? {
        name: author,
        thumbnailUrl: null,
        contextLine: null,
        totalVideos: null,
      }
    : null;
  return { entries, channel };
}

app.get('/api/entries', async (req, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!url || !isYouTubeUrl(url)) {
    return res.status(400).json({ error: 'URL YouTube invalide' });
  }
  const normalized = normalizeUrlForParse(url);
  const listingUrl = normalizeYouTubeListingUrl(normalized);
  const fallbackId = youtubeVideoId(normalized);
  let skipOembedFallback = false;
  try {
    skipOembedFallback = new URL(normalized).searchParams.has('list');
  } catch { /* ignore */ }

  let playlistStart = parseInt(String(req.query.playlist_start ?? ''), 10);
  let playlistEnd = parseInt(String(req.query.playlist_end ?? ''), 10);
  if (!Number.isFinite(playlistStart) || playlistStart < 1) playlistStart = 1;
  if (!Number.isFinite(playlistEnd) || playlistEnd < playlistStart) {
    playlistEnd = playlistStart + DEFAULT_PLAYLIST_PAGE_SIZE - 1;
  }
  const pageLen = playlistEnd - playlistStart + 1;
  if (pageLen > MAX_PLAYLIST_PAGE_SIZE) {
    playlistEnd = playlistStart + MAX_PLAYLIST_PAGE_SIZE - 1;
  }

  try {
    const bin = ytDlpBin();
    const out = await run(bin, [
      '--flat-playlist',
      '--dump-single-json',
      '--no-warnings',
      '--skip-download',
      '--playlist-start',
      String(playlistStart),
      '--playlist-end',
      String(playlistEnd),
      listingUrl,
    ]);
    const parsed = parsePlaylistEntriesJson(out, playlistStart, playlistEnd);
    let entries = parsed.entries;
    let channel = parsed.channel;
    let hasMore = parsed.hasMore;
    if (!entries.length && fallbackId && !skipOembedFallback) {
      const fromOembed = await entriesFromOEmbed(normalized, fallbackId);
      if (fromOembed) {
        entries = fromOembed.entries;
        channel = fromOembed.channel;
        hasMore = false;
      }
    }
    if (!entries.length) {
      return res.status(422).json({ error: 'Aucune vidéo trouvée pour cette URL.' });
    }
    res.json({
      entries,
      hasMore,
      /** @deprecated utiliser hasMore */
      truncated: hasMore,
      channel,
      sourceUrl: normalized,
      listingUrl,
      range: { start: playlistStart, end: playlistEnd },
    });
  } catch (e) {
    if (fallbackId && !skipOembedFallback) {
      try {
        const fromOembed = await entriesFromOEmbed(normalized, fallbackId);
        if (fromOembed?.entries?.length) {
          return res.json({
            entries: fromOembed.entries,
            channel: fromOembed.channel,
            hasMore: false,
            truncated: false,
            sourceUrl: normalized,
            listingUrl,
            range: { start: 1, end: 1 },
          });
        }
      } catch { /* ignore */ }
    }
    const msg = e instanceof Error ? e.message : String(e);
    res.status(502).json({ error: msg || 'Impossible de lister les vidéos' });
  }
});

function startDownloadJob(job, urls, format) {
  (async () => {
    const tmpDir = job.tmpDir;
    try {
      const n = urls.length;
      job.title = n === 1 ? await fetchTitle(urls[0]) : `${n} vidéos`;
      job.progress = Math.max(job.progress ?? 0, 5);
      job.thumbnailUrl = youtubeThumbnailUrl(urls[0]) || job.thumbnailUrl;

      const outTmpl = path.join(tmpDir, '%(title)s.%(ext)s');
      const bin = ytDlpBin();
      const baseArgs =
        format === 'mp3'
          ? [
              '-f', FORMAT_MP3_AUDIO,
              '-x',
              '--audio-format', 'mp3',
              '--audio-quality', '0',
              '--newline',
              '--no-warnings',
              '-o', outTmpl,
            ]
          : [
              '-f', FORMAT_MP4_MAX,
              '--merge-output-format', 'mp4',
              '--newline',
              '--no-warnings',
              '-o', outTmpl,
            ];
      const args = [...baseArgs, ...urls];

      await runWithProgress(bin, args, {
        job,
        onProgress: (overallPct) => {
          const v = Math.max(0, Math.min(99, overallPct));
          job.progress = Math.max(job.progress ?? 0, Math.round(v));
        },
      });

      const allFiles = fs
        .readdirSync(tmpDir)
        .filter((f) => !f.startsWith('.') && !f.endsWith('.part'));
      const mediaRe = /\.(mp3|mp4|m4a|webm|mkv|opus)$/i;
      const mediaFiles = allFiles
        .filter((f) => mediaRe.test(f))
        .map((f) => path.join(tmpDir, f));
      if (!mediaFiles.length) throw new Error('Aucun fichier produit par yt-dlp');

      if (mediaFiles.length === 1) {
        job.filePath = mediaFiles[0];
        job.isZip = false;
      } else {
        const zipPath = path.join(tmpDir, '_selection.zip');
        await zipMediaFiles(mediaFiles, zipPath);
        job.filePath = zipPath;
        job.isZip = true;
      }
      job.progress = 100;
      job.status = 'done';
    } catch (e) {
      job.status = 'error';
      job.error = e.message || String(e);
      try {
        fs.rmSync(job.tmpDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  })();
}

app.post('/api/jobs', async (req, res) => {
  const format = req.body?.format === 'mp3' ? 'mp3' : 'mp4';

  let urls;
  if (Array.isArray(req.body?.urls)) {
    urls = [];
    for (const x of req.body.urls) {
      if (typeof x !== 'string') continue;
      const t = x.trim();
      if (!t || !isYouTubeUrl(t)) {
        return res.status(400).json({ error: 'URL YouTube invalide dans la liste' });
      }
      urls.push(normalizeUrlForParse(t));
    }
    if (urls.length === 0) {
      return res.status(400).json({ error: 'Sélectionne au moins une vidéo' });
    }
    if (urls.length > MAX_BATCH_URLS) {
      return res.status(400).json({ error: `Maximum ${MAX_BATCH_URLS} vidéos par lot` });
    }
  } else {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || !isYouTubeUrl(url)) {
      return res.status(400).json({ error: 'URL YouTube invalide' });
    }
    urls = [normalizeUrlForParse(url)];
  }

  const id = randomUUID();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdl-web-'));
  const thumbnailUrl = youtubeThumbnailUrl(urls[0]);

  jobs.set(id, {
    id,
    status: 'downloading',
    format,
    url: urls[0],
    urls,
    title: null,
    filePath: null,
    isZip: false,
    error: null,
    tmpDir,
    thumbnailUrl,
    progress: 0,
  });

  res.json({ jobId: id, thumbnailUrl });

  const job = jobs.get(id);
  startDownloadJob(job, urls, format);
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job introuvable' });
  res.json({
    status: job.status,
    title: job.title,
    format: job.format,
    error: job.error,
    thumbnailUrl: job.thumbnailUrl,
    progress: job.progress ?? 0,
    isZip: job.isZip === true,
    videoCount: Array.isArray(job.urls) ? job.urls.length : 1,
  });
});

app.get('/api/jobs/:id/download', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== 'done' || !job.filePath || !fs.existsSync(job.filePath)) {
    return res.status(404).json({ error: 'Fichier non disponible' });
  }

  const isZip = job.isZip === true;
  let filename;
  if (isZip) {
    const n = Array.isArray(job.urls) ? job.urls.length : 1;
    filename = `youtube-${n}-videos.zip`;
  } else {
    const ext = job.format === 'mp3' ? '.mp3' : '.mp4';
    const safe = (job.title || 'video').replace(/[/\\?%*:|"<>]/g, '-').slice(0, 120);
    filename = `${safe}${ext}`;
  }

  res.download(job.filePath, filename, (err) => {
    try {
      if (job.tmpDir && fs.existsSync(job.tmpDir)) {
        fs.rmSync(job.tmpDir, { recursive: true, force: true });
      }
    } catch { /* ignore */ }
    jobs.delete(job.id);
  });
});

const distPath = path.join(__dirname, '../client/dist');
const hasUi = fs.existsSync(path.join(distPath, 'index.html'));

if (hasUi) {
  app.use(express.static(distPath));
}

app.listen(PORT, () => {
  console.log(`yt-dlp utilisé : ${ytDlpBin()}`);
  if (hasUi) {
    console.log(`App (interface + API) → http://127.0.0.1:${PORT}`);
  } else {
    console.log(`API yt-dlp seule → http://127.0.0.1:${PORT}`);
    console.log('(Compile le client : npm run build --prefix client)');
  }
});
