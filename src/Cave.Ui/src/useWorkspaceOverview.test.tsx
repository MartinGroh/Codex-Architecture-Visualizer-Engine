import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkspaceOverview } from './api'
import type { WorkspaceOverviewSnapshot } from './types'
import { useWorkspaceOverview } from './useWorkspaceOverview'

vi.mock('./api', () => ({ readWorkspaceOverview: vi.fn() }))
const snapshot = (activeAgentCount = 0): WorkspaceOverviewSnapshot => ({
  hostName: 'lab', errors: [], workspaces: [{
    workspaceId: 'one', name: 'Project', rootPath: 'C:/Project', isAvailable: true,
    lastSeenAtUtc: '', knownAgentCount: 1, activeAgentCount, activeSubagentCount: 0,
    currentPhase: null, activitySummary: null, lastActivityAtUtc: null, activityError: null,
  }],
})
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(readWorkspaceOverview).mockReset().mockResolvedValue(snapshot())
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('activity-aware workspace polling', () => {
  it('loads the catalog once for direct detail and refreshes immediately when the selector returns', async () => {
    vi.mocked(readWorkspaceOverview).mockResolvedValue(snapshot(1))
    const hook = renderHook(({ pause }) => useWorkspaceOverview({ pauseRecurring: pause }), { initialProps: { pause: true } })
    await advance(0)
    expect(hook.result.current.workspaces[0].name).toBe('Project')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await advance(20_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)

    vi.mocked(readWorkspaceOverview).mockResolvedValue({ ...snapshot(1), hostName: 'Refreshed host' })
    hook.rerender({ pause: false })
    await advance(0)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    expect(hook.result.current.hostName).toBe('Refreshed host')
    await advance(2_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(3)
  })

  it('cancels a recurring request when detail opens and discards its late response', async () => {
    let finish!: (value: WorkspaceOverviewSnapshot) => void
    vi.mocked(readWorkspaceOverview).mockResolvedValueOnce(snapshot(1))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValue({ ...snapshot(), hostName: 'Current host' })
    const hook = renderHook(({ pause }) => useWorkspaceOverview({ pauseRecurring: pause }), { initialProps: { pause: false } })
    await advance(2_000)
    const oldRequest = vi.mocked(readWorkspaceOverview).mock.calls[1][0]
    hook.rerender({ pause: true })
    expect(oldRequest?.aborted).toBe(true)
    await advance(20_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    expect(hook.result.current.hostName).toBe('lab')
    hook.rerender({ pause: false })
    await advance(0)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(3)
    await act(async () => { finish({ ...snapshot(1), hostName: 'Late result' }) })
    expect(hook.result.current.hostName).toBe('Current host')
  })

  it('reduces idle polls then returns to fast polling when work appears', async () => {
    renderHook(() => useWorkspaceOverview())
    await advance(0)
    await advance(14_999)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)
    vi.mocked(readWorkspaceOverview).mockResolvedValue(snapshot(1))
    await advance(1)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    await advance(2_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(3)
  })
  it('suspends catalog polling while hidden and refreshes once upon returning', async () => {
    vi.mocked(readWorkspaceOverview).mockResolvedValue(snapshot(1))
    renderHook(() => useWorkspaceOverview())
    await advance(0)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    await advance(135_700)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    await advance(1_999)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(3)
  })

  it('delays cold polling while hidden and preserves an explicit read', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    const hook = renderHook(() => useWorkspaceOverview())
    await advance(60_000)
    expect(hook.result.current.workspaces).toHaveLength(0)
    expect(readWorkspaceOverview).not.toHaveBeenCalled()
    await act(async () => { await hook.result.current.refresh() })
    await advance(60_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
  })
  it('never overlaps requests even with repeated focus and manual refresh', async () => {
    let resolve!: (value: WorkspaceOverviewSnapshot) => void
    vi.mocked(readWorkspaceOverview).mockReturnValue(new Promise((done) => { resolve = done }))
    const hook = renderHook(() => useWorkspaceOverview())
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
      void hook.result.current.refresh()
    })
    await advance(19_999)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)
    await act(async () => { resolve(snapshot()) })
    vi.mocked(readWorkspaceOverview).mockResolvedValue(snapshot())
    await advance(0)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    hook.unmount()
    await advance(60_000)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
  })
  it('times out a hung read and coalesces queued wakes into one healthy retry', async () => {
    let finishLate!: (value: WorkspaceOverviewSnapshot) => void
    let finishFresh!: (value: WorkspaceOverviewSnapshot) => void
    vi.mocked(readWorkspaceOverview).mockReturnValueOnce(new Promise((resolve) => { finishLate = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { finishFresh = resolve }))
    const hook = renderHook(() => useWorkspaceOverview())
    const oldSignal = vi.mocked(readWorkspaceOverview).mock.calls[0][0]
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
    })
    await advance(19_999)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(1)
    expect(oldSignal?.aborted).toBe(false)
    await advance(2)
    expect(oldSignal?.aborted).toBe(true)
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    expect(hook.result.current.error).toBe('The workspace catalog request timed out.')
    await act(async () => { finishFresh({ ...snapshot(), hostName: 'Current host' }) })
    await act(async () => { finishLate({ ...snapshot(), hostName: 'Stale host' }) })
    expect(hook.result.current.hostName).toBe('Current host')
    expect(hook.result.current.error).toBeNull()
  })
  it('retries failures and does not publish an aborted response', async () => {
    vi.mocked(readWorkspaceOverview).mockRejectedValueOnce(new Error('offline'))
    const hook = renderHook(() => useWorkspaceOverview())
    await advance(0)
    expect(hook.result.current.error).toBe('offline')
    await advance(15_000)
    expect(hook.result.current.error).toBeNull()
    const signal = vi.mocked(readWorkspaceOverview).mock.calls.at(-1)?.[0]
    hook.unmount()
    expect(signal?.aborted).toBe(true)
  })
  it('wakes the idle catalog on online and keeps its error until the response succeeds', async () => {
    let finish!: (value: WorkspaceOverviewSnapshot) => void
    vi.mocked(readWorkspaceOverview).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const hook = renderHook(() => useWorkspaceOverview())
    await advance(0)
    expect(hook.result.current.error).toBe('offline')
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
    expect(hook.result.current.error).toBe('offline')
    await act(async () => { finish(snapshot()) })
    expect(hook.result.current.error).toBeNull()
    expect(hook.result.current.workspaces).toHaveLength(1)
    hook.unmount()
    window.dispatchEvent(new Event('online'))
    expect(readWorkspaceOverview).toHaveBeenCalledTimes(2)
  })
})
