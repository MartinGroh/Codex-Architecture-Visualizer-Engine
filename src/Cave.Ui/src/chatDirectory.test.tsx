import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useChatDirectory } from './chatDirectory'

const directory = (name: string) => Response.json({ available: false, chats: [], captured: [{ workspaceName: name }] })
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('times out an unanswered directory read and lets one queued wake recover it', async () => {
  let finishLate!: (value: Response) => void
  let finishFresh!: (value: Response) => void
  const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(new Promise((resolve) => { finishLate = resolve }))
    .mockReturnValueOnce(new Promise((resolve) => { finishFresh = resolve }))
  vi.stubGlobal('fetch', fetcher)
  const hook = renderHook(() => useChatDirectory('first', true, true))
  await act(async () => {
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('online'))
  })
  await advance(19_999)
  expect(fetcher).toHaveBeenCalledTimes(1)
  await advance(2)
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(hook.result.current?.requestFailed).toBe(true)
  await act(async () => { finishFresh(directory('Current')) })
  await act(async () => { finishLate(directory('Stale')) })
  expect(hook.result.current?.captured[0].workspaceName).toBe('Current')
  expect(hook.result.current?.requestFailed).toBe(false)
})

it('cancels directory reads on scope changes and unmount', async () => {
  let finishFirst!: (value: Response) => void
  const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve }))
    .mockResolvedValueOnce(directory('Second')).mockReturnValueOnce(new Promise(() => {}))
  vi.stubGlobal('fetch', fetcher)
  const hook = renderHook(({ workspace }) => useChatDirectory(workspace, true, true), { initialProps: { workspace: 'first' } })
  hook.rerender({ workspace: 'second' })
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await act(async () => { finishFirst(directory('First')) })
  expect(hook.result.current?.captured[0].workspaceName).toBe('Second')
  await advance(15_000)
  hook.unmount()
  expect(fetcher.mock.calls[2][1]?.signal?.aborted).toBe(true)
  await advance(60_000)
  expect(fetcher).toHaveBeenCalledTimes(3)
})
