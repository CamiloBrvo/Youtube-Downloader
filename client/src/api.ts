/**
 * Base vide = même origine (idéal quand Express sert le build Vite + /api).
 * Ne peut pas être http://127.0.0.1:8787 depuis une page https://*.vercel.app
 * (bloqué par le navigateur : contenu mixte / réseau privé).
 */
export function apiUrl(path: string): string {
  const raw = import.meta.env.VITE_API_BASE_URL as string | undefined
  const base = raw?.replace(/\/$/, '') ?? ''
  const p = path.startsWith('/') ? path : `/${path}`
  return `${base}${p}`
}
