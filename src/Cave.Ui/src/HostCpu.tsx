import { useEffect, useId, useRef, useState } from 'react'
import { Cpu } from 'lucide-react'
import './HostCpu.css'

interface CpuSample {
  processId: number
  startedAtUtc: string
  elapsedMs: number
  cpuTimeMs: number
  logicalProcessorCount: number
}

const sampleIntervalMs = 5_000
const averageWindowMs = 90_000

export function HostCpu() {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  return (
    <div className="host-cpu" onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }}>
      <button
        ref={button}
        className="host-cpu__button"
        type="button"
        aria-label="Host CPU"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="Host CPU"
        onClick={() => setOpen(!open)}
      >
        <Cpu size={16} aria-hidden="true" /> <span>Host CPU</span>
      </button>
      {open && <HostCpuPanel id={panelId} />}
    </div>
  )
}

function HostCpuPanel({ id }: { id: string }) {
  const [samples, setSamples] = useState<CpuSample[]>([])
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    let request: AbortController | undefined
    let timer: number | undefined

    const sample = async () => {
      const controller = new AbortController()
      request = controller
      const timeout = window.setTimeout(() => controller.abort(), 7_000)
      try {
        const response = await fetch('/api/runtime/cpu', {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('CPU sample unavailable')
        const next = await response.json() as CpuSample
        if (!Number.isFinite(next.elapsedMs) || !Number.isFinite(next.cpuTimeMs) || !(next.logicalProcessorCount > 0)) {
          throw new Error('Invalid CPU sample')
        }
        if (request !== controller) return
        setSamples((current) => {
          const previous = current.at(-1)
          if (!previous || previous.processId !== next.processId || previous.startedAtUtc !== next.startedAtUtc
            || next.elapsedMs <= previous.elapsedMs || next.cpuTimeMs < previous.cpuTimeMs) return [next]
          // Keep the sample nearest the 90-second cutoff as the baseline.
          const cutoff = next.elapsedMs - averageWindowMs
          const retained = current.filter((_, index) => index === current.length - 1 || current[index + 1].elapsedMs > cutoff)
          return [...retained, next]
        })
        setUnavailable(false)
      } catch {
        if (request === controller) {
          setSamples([])
          setUnavailable(true)
        }
      } finally {
        window.clearTimeout(timeout)
        if (request === controller) {
          request = undefined
          timer = window.setTimeout(() => void sample(), sampleIntervalMs)
        }
      }
    }

    const stop = () => {
      const current = request
      request = undefined
      current?.abort()
      window.clearTimeout(timer)
    }
    const updateVisibility = () => {
      stop()
      if (document.hidden) setSamples([])
      else void sample()
    }
    updateVisibility()
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      document.removeEventListener('visibilitychange', updateVisibility)
      stop()
    }
  }, [])

  const first = samples[0]
  const last = samples.at(-1)
  const previous = samples.at(-2)
  const rate = (start: CpuSample, end: CpuSample) => (end.cpuTimeMs - start.cpuTimeMs) / (end.elapsedMs - start.elapsedMs)
  const coreLabel = (cores: number) => `${cores.toFixed(2)} cores`

  return (
    <section id={id} className="host-cpu__panel" aria-label="CAVE host CPU usage">
      <div className="host-cpu__header">
        <strong>Cave.Host</strong>
        {last && <span>PID {last.processId} · {last.logicalProcessorCount} logical CPUs</span>}
      </div>
      {last && previous ? (
        <dl className="host-cpu__metrics">
          <div><dt>Latest</dt><dd>{coreLabel(rate(previous, last))} · {(rate(previous, last) / last.logicalProcessorCount * 100).toFixed(1)}%</dd></div>
          <div><dt>Average · {Math.round((last.elapsedMs - first.elapsedMs) / 1000)}s</dt><dd>{coreLabel(rate(first, last))}</dd></div>
          <div><dt>Peak sample</dt><dd>{coreLabel(Math.max(...samples.slice(1).map((end, index) => rate(samples[index], end))))}</dd></div>
        </dl>
      ) : (
        <p role="status">{unavailable ? 'Host CPU is unavailable. Retrying…' : 'Sampling host CPU…'}</p>
      )}
      <p>Process CPU sampled every 5s while this panel is open. 1 core equals one logical CPU at full use.</p>
    </section>
  )
}
