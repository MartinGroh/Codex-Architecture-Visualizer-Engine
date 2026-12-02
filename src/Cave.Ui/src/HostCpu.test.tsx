// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HostCpu } from './HostCpu'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('samples logical cores on demand and resumes with a new baseline after hiding', async () => {
  vi.useFakeTimers()
  const sample = (elapsedMs: number, cpuTimeMs: number) => ({
    ok: true,
    json: async () => ({ processId: 42, startedAtUtc: '2026-12-02T00:00:00Z', logicalProcessorCount: 8, elapsedMs, cpuTimeMs }),
  })
  const fetch = vi.fn()
    .mockResolvedValueOnce(sample(1000, 900))
    .mockResolvedValueOnce(sample(6000, 7100))
    .mockResolvedValueOnce(sample(40000, 30000))
  vi.stubGlobal('fetch', fetch)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)

  try {
    render(<HostCpu />)
    const button = screen.getByRole('button', { name: 'Host CPU' })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button) })
    expect(screen.getByText('Sampling host CPU…')).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByText('1.24 cores · 15.5%')).toBeTruthy()
    expect(screen.getAllByText('1.24 cores')).toHaveLength(2)

    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(fetch).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(false)
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(screen.getByText('Sampling host CPU…')).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(3)

    fireEvent.keyDown(button, { key: 'Escape' })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.queryByRole('region', { name: 'CAVE host CPU usage' })).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
  } finally {
    hidden.mockRestore()
  }
})
