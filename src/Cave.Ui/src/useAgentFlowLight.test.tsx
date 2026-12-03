import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAgentFlowLight } from './api'
import type { AgentFlowLightSnapshot } from './types'
import { useAgentFlowLight } from './useAgentFlowLight'

vi.mock('./api', () => ({ readAgentFlowLight: vi.fn() }))
const read = vi.mocked(readAgentFlowLight)

function snapshot(workspaceId: string, workspaceName = workspaceId): AgentFlowLightSnapshot {
  return {
    schemaVersion: 1, workspaceId, workspaceName, sourceMode: 'Live', sourceStatus: 'Ready',
    generatedAtUtc: '2026-12-01T10:00:00Z', sourceUpdatedAtUtc: null, error: null,
    totalAgentCount: 0, agents: [], mainGoal: { status: 'Ready', goal: null, retrievedAtUtc: null, error: null },
  }
}

function deferred() {
  let resolve!: (value: AgentFlowLightSnapshot) => void
  const response = new Promise<AgentFlowLightSnapshot>((finish) => { resolve = finish })
  return { response, resolve }
}

const calls = (id: string) => read.mock.calls.filter(([workspaceId]) => workspaceId === id)
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const settle = () => act(async () => {})
const wake = () => act(async () => { window.dispatchEvent(new Event('online')) })
const setVisibility = (hidden: boolean) => act(async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
})

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset().mockImplementation(async (id) => snapshot(id))
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('workspace-owned Light polling', () => {
  it('keeps retained reads and their original cadence across additions, reorder and removals', async () => {
    const mountain = deferred()
    read.mockImplementation((id) => id === 'mountain' && calls(id).length === 1 ? mountain.response : Promise.resolve(snapshot(id)))
    const hook = renderHook(({ ids }) => useAgentFlowLight(ids), { initialProps: { ids: ['harbor', 'mountain'] } })
    await advance(2_000)
    const mountainSignal = calls('mountain')[0][1]
    hook.rerender({ ids: ['grove', 'mountain', 'harbor', 'harbor'] })
    await advance(1_000)
    hook.rerender({ ids: ['mountain', 'harbor', 'grove'] })
    expect(mountainSignal?.aborted).toBe(false)
    expect(calls('mountain')).toHaveLength(1)
    expect(calls('harbor')).toHaveLength(1)
    expect(calls('grove')).toHaveLength(1)

    await advance(500)
    await act(async () => { mountain.resolve(snapshot('mountain', 'First Mountain response')) })
    expect(hook.result.current.mountain.snapshot?.workspaceName).toBe('First Mountain response')
    hook.rerender({ ids: ['harbor', 'mountain'] })
    expect(hook.result.current.grove).toBeUndefined()
    await advance(1_499)
    expect(calls('harbor')).toHaveLength(1)
    await advance(1)
    expect(calls('harbor')).toHaveLength(2)
    expect(calls('mountain')).toHaveLength(2)
    await advance(2_000)
    expect(calls('grove')).toHaveLength(1)
  })

  it('aborts a removed project and discards a late response after it is re-added', async () => {
    const removed = deferred()
    read.mockImplementation((id) => id === 'mountain' && calls(id).length === 1
      ? removed.response : Promise.resolve(snapshot(id, 'Current response')))
    const hook = renderHook(({ ids }) => useAgentFlowLight(ids), { initialProps: { ids: ['harbor', 'mountain'] } })
    const oldSignal = calls('mountain')[0][1]
    hook.rerender({ ids: ['harbor'] })
    expect(oldSignal?.aborted).toBe(true)
    expect(hook.result.current.mountain).toBeUndefined()
    hook.rerender({ ids: ['mountain', 'harbor'] })
    await settle()
    await act(async () => { removed.resolve(snapshot('mountain', 'Obsolete response')) })
    expect(hook.result.current.mountain.snapshot?.workspaceName).toBe('Current response')
    expect(calls('harbor')).toHaveLength(1)
    expect(calls('mountain')).toHaveLength(2)
  })

  it('starts new reads for a generation or projection change and omits results from the previous mode', async () => {
    const firstRefresh = deferred()
    const newProjection = deferred()
    read.mockResolvedValueOnce(snapshot('harbor', 'Default')).mockReturnValueOnce(firstRefresh.response).mockReturnValueOnce(newProjection.response)
    const hook = renderHook((options) => useAgentFlowLight(['harbor'], options), {
      initialProps: { generation: 0, preserveActiveAncestry: false },
    })
    await settle()
    expect(hook.result.current.harbor.snapshot?.workspaceName).toBe('Default')
    hook.rerender({ generation: 1, preserveActiveAncestry: false })
    expect(hook.result.current.harbor).toBeUndefined()
    const firstRefreshSignal = calls('harbor')[1][1]
    hook.rerender({ generation: 1, preserveActiveAncestry: true })
    expect(firstRefreshSignal?.aborted).toBe(true)
    expect(calls('harbor').map(([, , preserve]) => preserve)).toEqual([false, false, true])
    await act(async () => { firstRefresh.resolve(snapshot('harbor', 'Old projection')) })
    expect(hook.result.current.harbor).toBeUndefined()
    await act(async () => { newProjection.resolve(snapshot('harbor', 'Browser projection')) })
    expect(hook.result.current.harbor.generation).toBe(1)
    expect(hook.result.current.harbor.snapshot?.workspaceName).toBe('Browser projection')
  })

  it('keeps the deadline and retries failures without publishing an obsolete timed-out read', async () => {
    const timedOut = deferred()
    const fresh = deferred()
    read.mockReturnValueOnce(timedOut.response).mockRejectedValueOnce(new Error('Light is offline')).mockReturnValueOnce(fresh.response)
    const hook = renderHook(() => useAgentFlowLight(['harbor']))
    const oldSignal = calls('harbor')[0][1]
    await advance(19_999)
    expect(oldSignal?.aborted).toBe(false)
    expect(calls('harbor')).toHaveLength(1)
    await advance(1)
    expect(oldSignal?.aborted).toBe(true)
    expect(hook.result.current.harbor.error).toMatch(/The light feed timed out\.|Light is offline/)
    await wake()
    expect(hook.result.current.harbor.error).toBe('Light is offline')
    await wake()
    await act(async () => { fresh.resolve(snapshot('harbor', 'Recovered')) })
    await act(async () => { timedOut.resolve(snapshot('harbor', 'Obsolete response')) })
    expect(hook.result.current.harbor.snapshot?.workspaceName).toBe('Recovered')
  })

  it('skips new and periodic reads while hidden, coalesces wakes and aborts on unmount', async () => {
    const waiting = deferred()
    read.mockReturnValue(waiting.response)
    await setVisibility(true)
    const hook = renderHook(({ ids }) => useAgentFlowLight(ids), { initialProps: { ids: ['harbor'] } })
    expect(vi.getTimerCount()).toBe(0)
    await advance(15_000)
    await wake()
    hook.rerender({ ids: ['grove', 'harbor'] })
    expect(read).not.toHaveBeenCalled()
    await setVisibility(false)
    await wake()
    await setVisibility(false)
    expect(calls('harbor')).toHaveLength(1)
    expect(calls('grove')).toHaveLength(1)
    const active = read.mock.calls.map(([, signal]) => signal)
    hook.unmount()
    expect(active.every((signal) => signal?.aborted)).toBe(true)
    await wake()
    await advance(10_000)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { waiting.resolve(snapshot('harbor', 'Obsolete response')) })
  })

  it('parks already running poll timers and revalidates each project once on return', async () => {
    const hook = renderHook(() => useAgentFlowLight(['harbor', 'mountain']))
    await settle()
    expect(vi.getTimerCount()).toBe(2)
    expect(read).toHaveBeenCalledTimes(2)

    await setVisibility(true)
    expect(vi.getTimerCount()).toBe(0)
    await advance(16_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(hook.result.current.harbor.snapshot?.workspaceId).toBe('harbor')

    await act(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(read).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(2)
    await advance(4_999)
    expect(read).toHaveBeenCalledTimes(4)
    await advance(1)
    expect(read).toHaveBeenCalledTimes(6)
  })
})
