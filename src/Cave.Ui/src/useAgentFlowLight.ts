import { useEffect, useRef, useState } from 'react'
import { readAgentFlowLight } from './api'
import { readWithDeadline } from './readWithDeadline'
import type { AgentFlowLightSnapshot } from './types'

const refreshIntervalMs = 5_000

interface FlowRead {
  generation: number
  snapshot: AgentFlowLightSnapshot | null
  error: string | null
}

interface LightPoll {
  refresh: () => Promise<void>
  updateVisibility: () => void
  stop: () => void
}

function startLightPoll(id: string, preserveActiveAncestry: boolean, publish: (read: Omit<FlowRead, 'generation'>, lifetime: AbortSignal) => void): LightPoll {
  const lifetime = new AbortController()
  let reading = false
  let interval: number | undefined
  const refresh = async () => {
    if (lifetime.signal.aborted || document.hidden || reading) return
    reading = true
    try {
      const next = await readWithDeadline(lifetime.signal, 'The light feed timed out.',
        (signal) => readAgentFlowLight(id, signal, preserveActiveAncestry))
      if (!lifetime.signal.aborted) publish(next.workspaceId === id ? { snapshot: next, error: null }
        : { snapshot: null, error: 'The light feed returned a different project.' }, lifetime.signal)
    } catch (reason: unknown) {
      if (!lifetime.signal.aborted) publish({ snapshot: null,
        error: reason instanceof Error ? reason.message : 'The light feed is unavailable.' }, lifetime.signal)
    } finally {
      reading = false
    }
  }
  const park = () => {
    window.clearInterval(interval)
    interval = undefined
  }
  const updateVisibility = () => {
    if (document.hidden) park()
    else {
      void refresh()
      interval ??= window.setInterval(refresh, refreshIntervalMs)
    }
  }
  updateVisibility()
  return { refresh, updateVisibility, stop: () => { park(); lifetime.abort() } }
}

/** Polls the bounded, versioned Light feed without subscribing to architecture snapshots. */
export function useAgentFlowLight(workspaceIds: readonly string[], { generation = 0, preserveActiveAncestry = false }: {
  generation?: number
  preserveActiveAncestry?: boolean
} = {}): Record<string, FlowRead> {
  const [reads, setReads] = useState<Record<string, FlowRead & { preserveActiveAncestry: boolean }>>({})
  const polls = useRef(new Map<string, LightPoll>())
  const requestedIds = new Set(workspaceIds)
  const requested = JSON.stringify([...requestedIds])
  const hasProjects = requestedIds.size > 0

  useEffect(() => {
    if (!hasProjects) return
    const active = polls.current
    const wake = () => { for (const poll of active.values()) void poll.refresh() }
    const updateVisibility = () => { for (const poll of active.values()) poll.updateVisibility() }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', updateVisibility)
      for (const poll of active.values()) poll.stop()
      active.clear()
    }
  }, [generation, preserveActiveAncestry, hasProjects])

  useEffect(() => {
    const ids = new Set(JSON.parse(requested) as string[])
    const active = polls.current
    // A catalog update owns only the projects it adds or removes, even while other reads are still in flight.
    for (const [id, poll] of active) {
      if (ids.has(id)) continue
      poll.stop()
      active.delete(id)
    }
    setReads((current) => {
      const kept = Object.entries(current).filter(([id, read]) => ids.has(id)
        && read.generation === generation && read.preserveActiveAncestry === preserveActiveAncestry)
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept)
    })
    for (const id of ids) {
      if (active.has(id)) continue
      active.set(id, startLightPoll(id, preserveActiveAncestry, (read, lifetime) => {
        setReads((current) => lifetime.aborted ? current : { ...current, [id]: { ...read, generation, preserveActiveAncestry } })
      }))
    }
  }, [generation, preserveActiveAncestry, requested])

  return Object.fromEntries(Object.entries(reads).filter(([id, read]) => requestedIds.has(id)
    && read.generation === generation && read.preserveActiveAncestry === preserveActiveAncestry))
}
