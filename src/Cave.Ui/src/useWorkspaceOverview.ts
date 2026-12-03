import { useCallback, useEffect, useRef, useState } from 'react'
import { readWorkspaceOverview } from './api'
import { readWithDeadline } from './readWithDeadline'
import type { WorkspaceOverview } from './types'

const activeRefreshMs = 2_000
const idleRefreshMs = 15_000

export interface WorkspaceOverviewState {
  hostName: string | null
  workspaces: WorkspaceOverview[]
  diagnostics: string[]
  error: string | null
  isLoading: boolean
  refresh: (signal?: AbortSignal) => Promise<void>
}

interface WorkspaceOverviewOptions {
  pauseRecurring?: boolean
  collectTelemetry?: boolean
}

/** Owns non-overlapping, activity-aware catalog polling shared by machine views. */
export function useWorkspaceOverview({ pauseRecurring = false, collectTelemetry = false }: WorkspaceOverviewOptions = {}): WorkspaceOverviewState {
  const [hostName, setHostName] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceOverview[]>([])
  const [diagnostics, setDiagnostics] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const initialReadSettled = useRef(false)
  const active = useRef(false)
  const scope = useRef<AbortController | null>(null)
  const inFlight = useRef<{ promise: Promise<void>; signal: AbortSignal } | null>(null)

  const refresh = useCallback((signal?: AbortSignal): Promise<void> => {
    const owner = scope.current?.signal
    if (!owner || owner.aborted || signal?.aborted) return Promise.resolve()
    if (inFlight.current !== null && !inFlight.current.signal.aborted) return inFlight.current.promise
    const lifetime = signal ? AbortSignal.any([owner, signal]) : owner
    const request = (async () => {
      try {
        const snapshot = await readWithDeadline(lifetime, 'The workspace catalog request timed out.',
          (signal) => readWorkspaceOverview(signal, collectTelemetry))
        if (lifetime.aborted) return
        active.current = snapshot.workspaces.some((workspace) => workspace.activeAgentCount > 0)
        setHostName(snapshot.hostName)
        setWorkspaces(snapshot.workspaces)
        setDiagnostics(snapshot.errors)
        setError(null)
      } catch (reason: unknown) {
        if (!lifetime.aborted) {
          setError(reason instanceof Error ? reason.message : 'Unable to read the workspace catalog.')
        }
      } finally {
        if (!lifetime.aborted) {
          initialReadSettled.current = true
          setIsLoading(false)
        }
      }
    })()
    inFlight.current = { promise: request, signal: lifetime }
    void request.finally(() => { if (inFlight.current?.promise === request) inFlight.current = null })
    return request
  }, [collectTelemetry])

  useEffect(() => {
    const controller = new AbortController()
    scope.current = controller
    if (pauseRecurring) {
      const loadSubtitle = () => { if (!document.hidden && !initialReadSettled.current) void refresh() }
      document.addEventListener('visibilitychange', loadSubtitle)
      loadSubtitle()
      return () => { controller.abort(); scope.current = null; document.removeEventListener('visibilitychange', loadSubtitle) }
    }
    let timer: number | undefined
    let running = false
    let wakePending = false
    const tick = async () => {
      if (controller.signal.aborted || document.hidden) return
      if (running) { wakePending = true; return }
      running = true
      await refresh()
      running = false
      if (controller.signal.aborted || document.hidden) return
      const delay = wakePending ? 0 : active.current ? activeRefreshMs : idleRefreshMs
      wakePending = false
      timer = window.setTimeout(() => void tick(), delay)
    }
    const wake = () => {
      if (document.hidden) return
      window.clearTimeout(timer)
      void tick()
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        window.clearTimeout(timer)
        wakePending = false
        return
      }
      wake()
    }
    void tick()
    // Visibility resumes the catalog. Its accompanying window focus would queue a duplicate read.
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      controller.abort()
      scope.current = null
      window.clearTimeout(timer)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [pauseRecurring, refresh])

  return { hostName, workspaces, diagnostics, error, isLoading, refresh }
}
