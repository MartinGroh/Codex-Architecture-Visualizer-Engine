import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectBrowserWorkspacePoll } from './browserWorkspaceSnapshots'

const disconnectors: Array<() => void> = []
const fetcher = vi.fn<typeof fetch>()
const advance = (time: number) => vi.advanceTimersByTimeAsync(time)
const snapshot = (version: number, etag: string | null = null) => Response.json({ version }, { headers: etag ? { ETag: etag } : {} })

function watch(id: string) {
  const update = vi.fn(), error = vi.fn(), connection = vi.fn()
  const stop = connectBrowserWorkspacePoll(id, update, error, connection)
  disconnectors.push(stop)
  return { stop, update, error, connection }
}

beforeEach(() => {
  fetcher.mockReset()
  vi.stubGlobal('fetch', fetcher)
  vi.useFakeTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

afterEach(async () => {
  for (const disconnect of disconnectors.splice(0)) disconnect()
  await advance(0)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps validators specific to each workspace and publishes later snapshots after a 304', async () => {
  fetcher.mockResolvedValueOnce(snapshot(1, 'W/"north-one"'))
    .mockResolvedValueOnce(snapshot(1, 'W/"south-one"'))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(snapshot(2, 'W/"south-two"'))
    .mockResolvedValueOnce(snapshot(3, 'W/"north-three"'))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
  const north = watch('north'), south = watch('south')
  await advance(4_000)
  const request = (index: number) => {
    const [url, options] = fetcher.mock.calls[index]
    return [url, new Headers(options?.headers).get('If-None-Match'), options?.cache]
  }
  expect(request(0)).toEqual(['/api/snapshot?workspace=north&revalidate=true', null, 'no-store'])
  expect(request(2)).toEqual(['/api/snapshot?workspace=north&revalidate=true', 'W/"north-one"', 'no-store'])
  expect(request(3)).toEqual(['/api/snapshot?workspace=south&revalidate=true', 'W/"south-one"', 'no-store'])
  expect(north.update).toHaveBeenCalledTimes(1)
  expect(south.update).toHaveBeenLastCalledWith({ version: 2 })
  await advance(4_000)
  expect(north.update).toHaveBeenLastCalledWith({ version: 3 })
  expect(request(5)[1]).toBe('W/"south-two"')
  expect(south.error).not.toHaveBeenCalled()
})

it('gives the next workspace a read slot when a request is removed or reaches its deadline', async () => {
  let finishLate!: (answer: Response) => void
  const stalled = new Promise<Response>((resolve) => { finishLate = resolve })
  fetcher.mockReturnValueOnce(stalled).mockReturnValueOnce(stalled).mockImplementation(async () => snapshot(1))
  const first = watch('first'), second = watch('second'), unused = watch('unused'), last = watch('last')
  expect(fetcher).toHaveBeenCalledTimes(2)
  unused.stop()
  first.stop()
  await advance(0)
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(fetcher.mock.calls[2][0]).toBe('/api/snapshot?workspace=last&revalidate=true')
  expect(last.update).toHaveBeenCalledOnce()
  await advance(8_000)
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true)
  expect(second.error).toHaveBeenCalledWith(new Error('The CAVE snapshot request timed out.'))
  finishLate(snapshot(99))
  await advance(0)
  expect(first.update).not.toHaveBeenCalled()
  expect(second.update).not.toHaveBeenCalledWith({ version: 99 })
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('unused'))).toBe(false)
})
