import { useEffect, useState } from 'react'
import { readCaveInfo } from './api'
import type { CaveInfoSnapshot } from './types'

/** Reads account information while its viewer is visible. */
export function useCaveInfo(enabled: boolean, read = readCaveInfo) {
  const [info, setInfo] = useState<CaveInfoSnapshot | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    const lifetime = new AbortController()
    let timer: number | undefined
    let active: AbortController | null = null
    const refresh = async () => {
      if (document.hidden || lifetime.signal.aborted || active) return
      window.clearTimeout(timer)
      const request = new AbortController()
      active = request
      try {
        const next = await read(request.signal)
        if (!request.signal.aborted) { setInfo(next); setInfoError(null) }
      } catch (reason: unknown) {
        if (!request.signal.aborted)
          setInfoError(reason instanceof Error ? reason.message : 'CAVE information is unavailable.')
      } finally {
        if (active === request) {
          active = null
          if (!lifetime.signal.aborted && !document.hidden) timer = window.setTimeout(() => void refresh(), 60_000)
        }
      }
    }
    const park = () => { window.clearTimeout(timer); active?.abort(); active = null }
    const visibility = () => { if (document.hidden) park(); else void refresh() }
    document.addEventListener('visibilitychange', visibility)
    void refresh()
    return () => { lifetime.abort(); park(); document.removeEventListener('visibilitychange', visibility) }
  }, [enabled, read])

  return { info, infoError }
}
