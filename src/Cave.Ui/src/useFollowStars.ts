import { useEffect, useState } from 'react'
import { chatRouteKey, type ChatPublication, type ChatRoute } from './chatDirectory'

export const followStarsStorageKey = 'cave:follow:stars:v1'
const storageError = 'CAVE couldn’t access saved stars. Check whether this browser allows site storage.'
const seenPrefix = 'cave:follow:seen:v1:'
const seenKey = (route: ChatRoute) => seenPrefix + chatRouteKey(route)

type SeenUpdate = { publicationId: string | null; occurredAtUtc: string }

function readSeen(route: ChatRoute): SeenUpdate | null {
  const raw = window.localStorage.getItem(seenKey(route))
  let value: SeenUpdate | null
  try { value = JSON.parse(raw ?? 'null') as SeenUpdate | null }
  catch { return null }
  return value && (value.publicationId === null || /^[a-f0-9]{64}$/.test(value.publicationId))
    && typeof value.occurredAtUtc === 'string' && Number.isFinite(Date.parse(value.occurredAtUtc)) ? value : null
}

function newer(publication: ChatPublication, baseline: SeenUpdate): boolean {
  const fractionalTicks = (time: string) => (time.match(/\.(\d+)/)?.[1] ?? '').padEnd(7, '0').slice(3, 7)
  const delta = Date.parse(publication.occurredAtUtc) - Date.parse(baseline.occurredAtUtc)
  if (publication.publicationId === baseline.publicationId || !Number.isFinite(delta)) return false
  if (delta !== 0) return delta > 0
  const afterTick = fractionalTicks(publication.occurredAtUtc).localeCompare(fractionalTicks(baseline.occurredAtUtc))
  return afterTick > 0 || afterTick === 0 && baseline.publicationId !== null && publication.publicationId > baseline.publicationId
}

function readStars(): ChatRoute[] {
  const stored: unknown = JSON.parse(window.localStorage.getItem(followStarsStorageKey) ?? '[]')
  if (!Array.isArray(stored)) return []
  const routes = new Map<string, ChatRoute>()
  for (const route of stored) {
    if (!route || typeof route.workspaceId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(route.workspaceId)
      || typeof route.taskId !== 'string' || !/^[a-f0-9]{64}$/.test(route.taskId)) continue
    const { workspaceId, taskId } = route
    routes.set(chatRouteKey(route), { workspaceId, taskId })
  }
  return [...routes.values()]
}

function readPreference(): { stars: ChatRoute[]; seen: Map<string, SeenUpdate>; error: string | null } {
  try {
    const stars = readStars()
    const seen = new Map<string, SeenUpdate>()
    for (const route of stars) {
      const cursor = readSeen(route)
      if (cursor) seen.set(chatRouteKey(route), cursor)
    }
    return { stars, seen, error: null }
  } catch { return { stars: [], seen: new Map(), error: storageError } }
}

/** Saves a publication only for a starred exact route after the message has been shown. */
export function acknowledgeFollowPublication(route: ChatRoute, publication: ChatPublication) {
  try {
    const key = chatRouteKey(route)
    if (!readStars().some((star) => chatRouteKey(star) === key)) return
    const seen = readSeen(route)
    if (!seen || newer(publication, seen)) {
      const { publicationId, occurredAtUtc } = publication
      window.localStorage.setItem(seenKey(route), JSON.stringify({ publicationId, occurredAtUtc }))
    }
  } catch { /* The read succeeds even if browser storage is unavailable. */ }
}

/** Keeps exact chat references in this browser and resolves their content separately. */
export function useFollowStars() {
  const [preference, setPreference] = useState(readPreference)
  useEffect(() => {
    const restore = () => setPreference(readPreference())
    const sync = (event: StorageEvent) => {
      if (event.key === followStarsStorageKey || event.key === null || event.key.startsWith(seenPrefix)) restore()
    }
    window.addEventListener('storage', sync)
    window.addEventListener('pageshow', restore)
    return () => { window.removeEventListener('storage', sync); window.removeEventListener('pageshow', restore) }
  }, [])

  const setStar = (route: ChatRoute, starred: boolean, publication: ChatPublication | null) => {
    try {
      const key = chatRouteKey(route)
      const stored = readStars()
      const current = stored.filter((item) => chatRouteKey(item) !== key)
      const stars = starred ? [...current, { workspaceId: route.workspaceId, taskId: route.taskId }] : current
      if (starred && stored.length === current.length) {
        const initial = publication ?? { publicationId: null, occurredAtUtc: new Date(Date.now()).toISOString() }
        window.localStorage.setItem(seenKey(route), JSON.stringify(initial))
      }
      window.localStorage.setItem(followStarsStorageKey, JSON.stringify(stars))
      if (!starred) window.localStorage.removeItem(seenKey(route))
      setPreference(readPreference())
      return true
    } catch {
      setPreference((current) => ({ ...current, error: storageError }))
      return false
    }
  }
  const hasNewUpdate = (route: ChatRoute, publication: ChatPublication | null) => {
    const seen = preference.seen.get(chatRouteKey(route))
    return publication !== null && seen !== undefined && newer(publication, seen)
  }
  const establishBaselines = (available: { route: ChatRoute; publication: ChatPublication }[]) => {
    const missing = available.filter(({ route }) => !preference.seen.has(chatRouteKey(route)))
    if (missing.length === 0) return
    let changed = false
    try {
      const saved = new Set(readStars().map(chatRouteKey))
      for (const { route, publication } of missing) {
        if (!saved.has(chatRouteKey(route)) || readSeen(route)) continue
        window.localStorage.setItem(seenKey(route), JSON.stringify(publication))
        changed = true
      }
    } catch { /* The existing star remains available when its marker cannot be saved. */ }
    if (changed) setPreference(readPreference())
  }
  return { stars: preference.stars, error: preference.error, setStar, hasNewUpdate, establishBaselines }
}
