import { useEffect, useState } from 'react'
import { CircleAlert, Clock3 } from 'lucide-react'

const hookStatusLabels = {
  Trusted: 'Trusted',
  ReviewRequired: 'Review required',
  Disabled: 'Hooks disabled',
  Missing: 'Hooks missing',
  Unavailable: 'Could not check',
  Demo: 'Demo',
} as const

type HookStatus = keyof typeof hookStatusLabels

interface CaptureStatus {
  status: HookStatus
  desktopStatus?: HookStatus | null
  cliStatus?: HookStatus | null
}

const unavailable: CaptureStatus = { status: 'Unavailable' }

function useCaptureStatus(enabled: boolean) {
  const [capture, setCapture] = useState<CaptureStatus | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const request = new AbortController()
    void fetch('/api/activity/capture', { signal: request.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Hook check failed')
        const result = await response.json() as CaptureStatus
        if (!Object.hasOwn(hookStatusLabels, result.status)) throw new Error('Invalid hook status')
        if (!request.signal.aborted) setCapture(result)
      })
      .catch(() => {
        if (!request.signal.aborted) setCapture(unavailable)
      })
    return () => request.abort()
  }, [attempt, enabled])
  const recheck = () => {
    if (!capture) return
    setCapture(null)
    setAttempt((previous) => previous + 1)
  }
  return { capture, recheck, rechecking: capture === null && attempt > 0 }
}

function CaptureRuntimeStatuses({ capture }: { capture: CaptureStatus }) {
  if (capture.status === 'Demo') return null
  const { desktopStatus, cliStatus } = capture
  return <div className="machine-activity-capture-status">
    <span>Codex Desktop · {hookStatusLabels[desktopStatus ?? 'Unavailable']}. {desktopStatus !== 'Trusted' && 'Check Settings → Hooks.'}</span>
    {cliStatus && <span>Codex CLI · {hookStatusLabels[cliStatus]}. {cliStatus !== 'Trusted' && 'Check /hooks.'}</span>}
  </div>
}

export function ChatCaptureDiagnostics() {
  const [open, setOpen] = useState(false)
  const { capture, recheck, rechecking } = useCaptureStatus(open)
  const needsRecheck = capture && capture.status !== 'Demo' && (capture.status !== 'Trusted'
    || capture.desktopStatus !== 'Trusted' || Boolean(capture.cliStatus && capture.cliStatus !== 'Trusted'))
  return <details className="active-chats-directory__capture" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Check Codex hooks</summary>
    {open && <div>
      <div role="status">{capture ? <CaptureRuntimeStatuses capture={capture} /> : 'Checking Codex hooks…'}</div>
      {(needsRecheck || rechecking) && <div className="machine-activity-capture-actions">
        <button type="button" onClick={recheck} disabled={rechecking}>Check again</button>
      </div>}
    </div>}
  </details>
}

const captureMessages = {
  Checking: ['No live activity yet', 'Checking whether Codex can send activity to CAVE.'],
  Trusted: ['No live activity yet', 'Start work in an initialized Codex project to see its activity here.'],
  ReviewRequired: ['CAVE hooks need your review', 'Review the current CAVE hooks in the Codex client you use.'],
  Disabled: ['Some CAVE hooks are disabled', 'Review the CAVE hooks in the Codex client you use.'],
  Missing: ['Codex did not find CAVE hooks', 'Check that the CAVE plugin is enabled in the Codex client you use.'],
  Unavailable: ['Could not check CAVE hooks', 'Review the CAVE hooks in the Codex client you use.'],
  Demo: ['No demo activity yet', 'Choose a project to see its demo activity.'],
} as const

export function ActivityCaptureEmpty({ canCheck = true }: { canCheck?: boolean }) {
  const { capture, recheck } = useCaptureStatus(canCheck)
  const status = capture?.desktopStatus ?? capture?.status ?? 'Checking'
  const [title, detail] = canCheck ? captureMessages[status]
    : ['Live activity is unavailable', 'Refresh Agent Flow to try again.']
  const needsAttention = status === 'ReviewRequired' || status === 'Disabled' || status === 'Missing'
  return <div className="dashboard-empty machine-activity-empty">
    {needsAttention ? <CircleAlert size={26} aria-hidden="true" /> : <Clock3 size={26} aria-hidden="true" />}
    <div className="machine-activity-capture-status" role="status">
      <strong>{title}</strong><span>{detail}</span>
      {canCheck && capture && <CaptureRuntimeStatuses capture={capture} />}
    </div>
    <div className="machine-activity-capture-actions">
      {canCheck && status !== 'Demo' && <button type="button" disabled={status === 'Checking'} onClick={recheck}>Check hooks</button>}
      <a href="/">Open project overview</a>
    </div>
  </div>
}
