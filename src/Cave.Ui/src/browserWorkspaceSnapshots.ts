import type { ArchitectureFeedConnectionState } from './api'
import { readWithDeadline } from './readWithDeadline'
import type { LiveArchitectureSnapshot } from './types'

const pollIntervalMs = 4_000
export const snapshotRequestTimeoutMs = 8_000
const concurrentPollLimit = 2

/** Reads the existing versioned snapshot. Supplying a validator slot opts into the no-store representation. */
export async function readBrowserWorkspaceSnapshot(workspaceId: string, signal: AbortSignal, validator?: string | null) {
  const query = new URLSearchParams({ workspace: workspaceId })
  const headers = new Headers({ Accept: 'application/json' })
  if (validator !== undefined) query.set('revalidate', 'true')
  if (validator) headers.set('If-None-Match', validator)
  const response = await fetch('/api/snapshot?' + query, { headers, signal, cache: 'no-store' })
  if (response.status === 304 && validator) return { update: null, validator }
  if (!response.ok) throw new Error(`Snapshot request failed with status ${response.status}.`)
  return { update: await response.json() as LiveArchitectureSnapshot, validator: response.headers.get('ETag') }
}

const pendingPolls = new Set<() => Promise<void>>()
let activePolls = 0

function drainPolls() {
  // Reserve HTTP/1.1 connections for chat, catalog, and other foreground reads even across many active projects.
  while (activePolls < concurrentPollLimit) {
    const read = pendingPolls.values().next().value
    if (!read) return
    pendingPolls.delete(read)
    activePolls += 1
    void read().finally(() => { activePolls -= 1; drainPolls() })
  }
}

/** Keeps unscoped workspaces current through finite, conditionally validated reads. */
export function connectBrowserWorkspacePoll(
  workspaceId: string,
  onUpdate: (update: LiveArchitectureSnapshot) => void,
  onError: (error: Error) => void,
  onConnection: (state: ArchitectureFeedConnectionState) => void,
) {
  const lifetime = new AbortController()
  let deadline: number | undefined
  let reading = false
  let failed = 0
  let validator: string | null = null

  const read = async () => {
    try {
      if (lifetime.signal.aborted || document.hidden) return
      const next = await readWithDeadline(lifetime.signal, 'The CAVE snapshot request timed out.',
        (signal) => readBrowserWorkspaceSnapshot(workspaceId, signal, validator), snapshotRequestTimeoutMs)
      if (lifetime.signal.aborted) return
      validator = next.validator
      failed = 0
      if (next.update) onUpdate(next.update)
      onConnection({ status: 'Connected', attempt: 0, retryInMs: null })
    } catch (error: unknown) {
      if (lifetime.signal.aborted) return
      failed += 1
      onError(error instanceof Error ? error : new Error('The live architecture feed failed.'))
      onConnection({ status: 'Reconnecting', attempt: failed, retryInMs: pollIntervalMs })
    } finally {
      reading = false
      if (!lifetime.signal.aborted && !document.hidden) deadline = window.setTimeout(refresh, pollIntervalMs)
    }
  }
  function refresh() {
    if (lifetime.signal.aborted || document.hidden || reading) return
    window.clearTimeout(deadline)
    reading = true
    pendingPolls.add(read)
    drainPolls()
  }

  window.addEventListener('online', refresh)
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return () => {
    lifetime.abort()
    pendingPolls.delete(read)
    window.clearTimeout(deadline)
    window.removeEventListener('online', refresh)
    document.removeEventListener('visibilitychange', refresh)
  }
}
