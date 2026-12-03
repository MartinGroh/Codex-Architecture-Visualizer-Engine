import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mergeChatHistory, useAgentChat, type AgentChatMessage, type AgentChatResponse } from './agentChat'

function message(id: string, text: string, seconds: number): AgentChatMessage {
  return {
    id, text, role: 'Assistant', kind: 'Commentary', occurredAtUtc: new Date(seconds * 1000).toISOString(),
    isTruncated: false, artifacts: [],
  }
}

function response(periodId: string, ...messages: AgentChatMessage[]): AgentChatResponse {
  return {
    periodId, sharing: 'Shared', status: 'Available',
    agents: [{ id: 'task', parentId: null, displayName: 'Main agent', startedAtUtc: null, status: 'Available', messages }],
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('agent chat history', () => {
  it('retains the previous rolling page and replaces an updated message in place', () => {
    const before = response('period-1', message('a', 'Older', 1), message('b', 'Partial', 2))
    const incoming = response('period-1', message('b', 'Published', 2), message('c', 'Newest', 3))
    expect(mergeChatHistory(before, incoming).agents[0].messages.map(({ text }) => text))
      .toEqual(['Older', 'Published', 'Newest'])
    expect(mergeChatHistory(before, { ...incoming, periodId: 'period-2' }).agents[0].messages.map(({ text }) => text))
      .toEqual(['Published', 'Newest'])
    expect(mergeChatHistory(before, { ...incoming, sharing: 'Private' }).agents).toEqual([])
  })

  it('never retains messages for an absent agent or an unavailable response', () => {
    const before = response('period-1', message('a', 'Older', 1))
    const incoming = response('period-1', message('b', 'Newer', 2))
    expect(mergeChatHistory(before, { ...incoming, status: 'Unavailable' }).agents[0].messages.map(({ id }) => id))
      .toEqual(['b'])
    expect(mergeChatHistory(before, { ...incoming, agents: [] }).agents).toEqual([])
  })
})

describe('agent chat polling', () => {
  it('revalidates the live compose response without persisting or reusing a private or failed snapshot', async () => {
    const tagged = (value: AgentChatResponse, tag: string) => Response.json(value, { headers: { ETag: tag } })
    const first = { ...response('period-1', message('a', 'First publication', 1)), replies: { canQueue: true, canSteer: false } }
    const changed = { ...response('period-1', message('b', 'Next publication', 2)), replies: { canQueue: false, canSteer: false } }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tagged(first, '"first"'))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"first"' } }))
      .mockResolvedValueOnce(tagged(changed, '"changed"'))
      .mockResolvedValueOnce(tagged({ ...response(''), sharing: 'Private', agents: [] }, '"ignore-private"'))
      .mockResolvedValueOnce(tagged(response('period-2', message('c', 'New period', 3)), '"new-period"'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(tagged(response('period-3', message('d', 'Recovered', 4)), '"recovered"'))
      .mockResolvedValueOnce(tagged(response('other-period', message('e', 'Other workspace', 5)), '"other"'))
    vi.stubGlobal('fetch', fetcher)
    const { result, rerender } = renderHook(({ workspace }) => useAgentChat(workspace, 'task', true, { intervalMs: 15_000, mode: 'compose' }),
      { initialProps: { workspace: 'workspace-a' } })
    const wake = () => act(async () => { window.dispatchEvent(new Event('online')) })
    const messages = () => result.current.agents[0]?.messages.map(({ text }) => text)
    const requestValidator = () => new Headers(fetcher.mock.lastCall?.[1]?.headers).get('If-None-Match')

    await waitFor(() => expect(messages()).toEqual(['First publication']))
    const shown = result.current.agents
    expect(requestValidator()).toBeNull()
    await wake()
    expect(requestValidator()).toBe('"first"')
    expect(result.current.agents).toBe(shown)
    expect(result.current.replies?.canQueue).toBe(true)
    await wake()
    expect(requestValidator()).toBe('"first"')
    expect(messages()).toEqual(['First publication', 'Next publication'])
    expect(result.current.replies?.canQueue).toBe(false)
    await wake()
    expect(requestValidator()).toBe('"changed"')
    expect(result.current.sharing).toBe('Private')
    expect(result.current.agents).toEqual([])
    await wake()
    expect(requestValidator()).toBeNull()
    expect(messages()).toEqual(['New period'])
    await wake()
    expect(requestValidator()).toBe('"new-period"')
    expect(result.current.status).toBe('Reconnecting')
    expect(result.current.agents).toEqual([])
    await wake()
    expect(requestValidator()).toBeNull()
    expect(messages()).toEqual(['Recovered'])

    rerender({ workspace: 'workspace-b' })
    await waitFor(() => expect(messages()).toEqual(['Other workspace']))
    expect(requestValidator()).toBeNull()
    expect(fetcher.mock.calls.every(([, options]) => options?.cache === 'no-store' && !options.method)).toBe(true)
  })

  it('lets an in-flight read finish, suspends filtered polls and wakes on reveal or online', async () => {
    vi.useFakeTimers()
    let finish!: (value: Response) => void
    const reply = () => Response.json(response('period-1', message('a', 'Shared title', 1)))
    const fetcher = vi.fn<typeof fetch>(async () => reply())
      .mockImplementationOnce(async () => reply())
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const { rerender } = renderHook(({ paused }) => useAgentChat('workspace-a', 'task', true, { mode: 'compose', pauseRecurring: paused }),
      { initialProps: { paused: false } })
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await advance(2_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    rerender({ paused: true })
    expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(false)
    await act(async () => { finish(reply()) })
    await advance(4_300)
    expect(fetcher).toHaveBeenCalledTimes(2)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))
    })
    await advance(4_300)
    expect(fetcher).toHaveBeenCalledTimes(3)
    rerender({ paused: false })
    expect(fetcher).toHaveBeenCalledTimes(4)
    await advance(2_000)
    expect(fetcher).toHaveBeenCalledTimes(5)
  })

  it('wakes the exact chat on online and waits for a successful read without repeating a request', async () => {
    let finish!: (value: Response) => void
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const hook = renderHook(() => useAgentChat('workspace-a', 'task', true, { intervalMs: 15_000, mode: 'compose' }))
    await waitFor(() => expect(hook.result.current.status).toBe('Unavailable'))
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(hook.result.current.status).toBe('Unavailable')
    expect(fetcher).toHaveBeenLastCalledWith('/api/agent-chat?workspace=workspace-a&task=task&compose=true', expect.not.objectContaining({ method: 'POST' }))
    await act(async () => { finish(Response.json(response('period-1', message('a', 'Recovered', 1)))) })
    expect(hook.result.current.status).toBe('Available')
    expect(hook.result.current.agents[0].messages[0].text).toBe('Recovered')
    hook.unmount()
    window.dispatchEvent(new Event('online'))
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('stops the in-flight read and omits content when the observed sharing flag turns off', async () => {
    const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetcher)
    const { result, rerender } = renderHook(({ shared }) =>
      useAgentChat('workspace-a', 'task-1', shared), { initialProps: { shared: true } })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    const signal = fetcher.mock.calls[0][1]?.signal
    rerender({ shared: false })
    expect(signal?.aborted).toBe(true)
    expect(result.current.sharing).toBe('Private')
    expect(result.current.agents).toEqual([])
  })

  it('clears the previous task synchronously when the selection changes', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(response('period-1', message('a', 'Old task', 1))))
      .mockImplementation(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetcher)
    const { result, rerender } = renderHook(({ taskId }) =>
      useAgentChat('workspace-a', taskId, true), { initialProps: { taskId: 'task-1' } })
    await waitFor(() => expect(result.current.agents).toHaveLength(1))
    rerender({ taskId: 'task-2' })
    expect(result.current.agents).toEqual([])
    expect(result.current.status).toBe('Loading')
    expect(fetcher.mock.calls[1][0]).toContain('task=task-2')
  })
})
