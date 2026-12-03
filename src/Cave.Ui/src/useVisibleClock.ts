import { useEffect } from 'react'

export function useVisibleClock(setNowMs: (nowMs: number) => void, intervalMs: number | null) {
  useEffect(() => {
    if (intervalMs === null) return
    let interval: number | undefined
    const updateTime = () => setNowMs(Date.now())
    const updateVisibility = () => {
      window.clearInterval(interval)
      if (document.hidden) return
      updateTime()
      interval = window.setInterval(updateTime, intervalMs)
    }

    updateVisibility()
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      document.removeEventListener('visibilitychange', updateVisibility)
      window.clearInterval(interval)
    }
  }, [intervalMs, setNowMs])
}
