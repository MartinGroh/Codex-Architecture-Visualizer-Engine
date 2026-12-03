import { Clock3, CornerDownLeft, Inbox, LockKeyhole, Maximize2, Minimize2, Radio, Zap } from 'lucide-react'
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { AgentChatFeed } from './AgentChatFeed'
import { UnavailableDetail } from './ActivityDetailStatus'
import { ChatCaptureDiagnostics } from './ActivityCaptureStatus'
import { useAgentChat, type AgentChatAgent } from './agentChat'
import { chatPromptHeading } from './agentChatOutputIndex'
import { chatRouteKey } from './chatDirectory'
import { isPlainActivityClick, machineActivityParams, wallSubagentParam } from './machineActivityRoute'
import type { AgentActivity, ConversationDelivery, ConversationDeliveryState } from './types'
import { acknowledgeFollowPublication } from './useFollowStars'
import './ChatPane.css'

export interface ChatPaneProps {
  workspaceId: string
  taskId: string
  project: string
  fallbackTitle: string
  declaredLabel?: string | null
  capturedPrompt?: string | null
  titleSuffix?: string
  activity?: {
    sessionId: string
    startedAtUtc: string
    active: boolean
    phase: AgentActivity['phase']
    lastObservedActivity?: string | null
    sharingEnabled: boolean
    deliveries: readonly ConversationDelivery[]
  }
  draft: string
  onDraftChange: Dispatch<SetStateAction<string>>
  expanded?: boolean
  phoneSelected?: boolean
  filtered?: boolean
  pauseRecurring?: boolean
  onHeadingChange?: (key: string, heading: ChatPaneHeading | null) => void
  onArrivalReady?: (heading: HTMLHeadingElement) => void
  onOpenSubagents?: (route: URLSearchParams) => void
  onExpand?: (taskId: string) => void
  showSharingControls?: boolean
  phoneComposer?: boolean
}

export interface ChatPaneHeading {
  title: string
  prompt: string
  pending: boolean
}

interface ReplyReceipt {
  messageId: string
  state: ConversationDeliveryState
}

type SavedReplyAttempt = { kind: 'uncertain' } | { kind: 'confirmed'; messageId: string }

function readReplyAttempt(key: string): SavedReplyAttempt | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as SavedReplyAttempt | null
    if (stored?.kind === 'uncertain') return { kind: 'uncertain' }
    if (stored?.kind === 'confirmed' && typeof stored.messageId === 'string' && stored.messageId) {
      return { kind: 'confirmed', messageId: stored.messageId }
    }
  } catch { /* The chat remains usable when browser storage is unavailable. */ }
  return null
}

function latestDirectSubagent(agents: readonly AgentChatAgent[], taskId: string): string | undefined {
  let selected: { id: string; latest: number } | undefined
  for (const agent of agents) {
    if (agent.parentId !== taskId || agent.id === taskId) continue
    const latest = agent.messages.reduce((newest, message) => {
      const at = Date.parse(message.occurredAtUtc)
      return Number.isFinite(at) ? Math.max(newest, at) : newest
    }, Number.NEGATIVE_INFINITY)
    if (!selected || latest > selected.latest || latest === selected.latest && agent.id < selected.id) {
      selected = { id: agent.id, latest }
    }
  }
  return selected?.id
}

/** Displays one exact chat with its own history, independent draft and delivery status. */
export const ChatPane = memo(function ChatPane({
  workspaceId, taskId, project, fallbackTitle, declaredLabel, capturedPrompt, titleSuffix = '', activity, phoneSelected,
  draft, onDraftChange, expanded, filtered, pauseRecurring, onHeadingChange, onArrivalReady, onOpenSubagents, onExpand,
  showSharingControls = true, phoneComposer = false,
}: ChatPaneProps) {
  const heading = useId()
  const receiptsId = useId()
  const headingElement = useRef<HTMLHeadingElement>(null)
  const paneKey = chatRouteKey({ workspaceId, taskId })
  const attemptKey = `cave:chat-reply:v1:${paneKey}`
  const [attempt, setAttempt] = useState(() => readReplyAttempt(attemptKey))
  const submitting = useRef(false)
  const replyInput = useRef<HTMLTextAreaElement>(null)
  const [sending, setSending] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReplyReceipt | null>(null)
  const [steeredId, setSteeredId] = useState<string | null>(null)
  const [didSteer, setDidSteer] = useState(false)
  const [receiptsOpen, setReceiptsOpen] = useState(false)
  const graphDeliveries = activity?.deliveries.filter((delivery) => delivery.sessionId === activity.sessionId)
  const fast = activity?.active || graphDeliveries?.some(({ state }) => state === 'Queued' || state === 'Running')
  const awaitingReceipt = receipt && (receipt.state === 'Queued' || receipt.state === 'Running')
    && !graphDeliveries?.some((item) => item.messageId === receipt.messageId && (item.state === 'Completed' || item.state === 'Failed'))
  const chat = useAgentChat(workspaceId, taskId, activity?.sharingEnabled ?? null, {
    intervalMs: fast ? 2_000 : 15_000, mode: 'compose', pauseRecurring: pauseRecurring && !sending && !awaitingReceipt,
  })
  const sharingEnabled = activity?.sharingEnabled ?? (chat.sharing === 'Shared' || chat.sharing === 'Legacy')
  const active = activity?.active ?? chat.compose?.active ?? false
  const ownDeliveries = (graphDeliveries ?? chat.compose?.deliveries ?? []).filter((delivery) => delivery.messageId !== steeredId)
  const uncertain = attempt?.kind === 'uncertain'
  const confirmedId = receipt?.messageId ?? (attempt?.kind === 'confirmed' ? attempt.messageId : null)
  const delivery = ownDeliveries.find((item) => item.messageId === confirmedId)
    ?? ownDeliveries.at(-1)
  const correlated = !uncertain && confirmedId !== null && delivery?.messageId === confirmedId
  const deliveryState = receipt && receipt.messageId !== steeredId && delivery?.messageId !== receipt.messageId
    ? receipt.state : delivery?.state
  const queuedDelivery = ownDeliveries.find(({ state }) => state === 'Queued')
  const queuedId = queuedDelivery?.messageId
    ?? (deliveryState === 'Queued' ? receipt?.messageId : undefined)
  const root = chat.agents.find((agent) => agent.id === taskId && agent.parentId == null)
  const firstPrompt = root?.messages.find((message) => message.role === 'User')?.text
  const isGridTile = activity !== undefined
  const prompt = useMemo(() => {
    const journalTitle = chat.sharedPromptTitle && chatPromptHeading(chat.sharedPromptTitle)
    const transcriptTitle = firstPrompt && chatPromptHeading(firstPrompt)
    return (isGridTile ? transcriptTitle || journalTitle : journalTitle || transcriptTitle) || capturedPrompt || ''
  }, [isGridTile, firstPrompt, chat.sharedPromptTitle, capturedPrompt])
  const baseTitle = chat.compose?.label ?? declaredLabel ?? (prompt || fallbackTitle)
  const chatTitle = baseTitle + titleSuffix
  const titlePending = chat.status === 'Loading' || chat.status === 'Reconnecting'
  useLayoutEffect(() => {
    onHeadingChange?.(paneKey, { title: baseTitle, prompt, pending: titlePending })
  }, [baseTitle, onHeadingChange, paneKey, prompt, titlePending])
  useLayoutEffect(() => () => onHeadingChange?.(paneKey, null), [onHeadingChange, paneKey])
  useLayoutEffect(() => {
    if (!titlePending && headingElement.current) onArrivalReady?.(headingElement.current)
  }, [onArrivalReady, titlePending])
  const shared = sharingEnabled && (chat.sharing === 'Shared' || chat.sharing === 'Legacy') && chat.sourceMode !== 'Demo'
  const publication = !activity && shared ? chat.latestPublication : null
  const subagentId = onOpenSubagents && (chat.sharing === 'Shared' || chat.sharing === 'Legacy')
    ? latestDirectSubagent(chat.agents, taskId) : undefined
  const subagentWall = subagentId ? machineActivityParams('wall', workspaceId, { kind: 'task', id: taskId }) : null
  if (subagentWall && subagentId) subagentWall.set(wallSubagentParam, subagentId)
  const markVisible = useCallback(() => {
    if (publication) acknowledgeFollowPublication({ workspaceId, taskId }, publication)
  }, [publication, workspaceId, taskId])
  const canQueue = shared && chat.replies?.canQueue === true
  const canSteer = shared && chat.replies?.canSteer === true
  const canPickUpWhileWorking = canQueue && chat.replies?.canPickUpWhileWorking === true
  const shareLabel = chat.sourceMode === 'Demo' ? null
    : chat.sharing === 'Private' ? 'Share conversations for this project'
    : chat.sharing === 'Legacy' ? 'Enable live output for this project' : null
  const started = new Date(activity?.startedAtUtc ?? chat.compose?.startedAtUtc ?? root?.startedAtUtc ?? '')
  const startLabel = Number.isNaN(started.valueOf()) ? null
    : started.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const touchReturn = phoneComposer && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

  const saveAttempt = (value: SavedReplyAttempt | null) => {
    setAttempt(value)
    try {
      if (value) window.sessionStorage.setItem(attemptKey, JSON.stringify(value))
      else window.sessionStorage.removeItem(attemptKey)
    } catch { /* The current pane can still show the result. */ }
  }

  const submit = async (action: 'queue' | 'steer', queuedMessageId?: string, pickupWhileWorking = false) => {
    const text = draft.trim()
    if ((action === 'queue' ? !canQueue || !!queuedId : !canSteer) || submitting.current || uncertain || (!queuedMessageId && !text)) return
    submitting.current = true
    setSending(true)
    setError(null)
    setDidSteer(false)
    setReceipt(null)
    // Leaving the page while a write is in flight also leaves acceptance uncertain.
    saveAttempt({ kind: 'uncertain' })
    try {
      const params = new URLSearchParams({ workspace: workspaceId, task: taskId })
      const response = await fetch('/api/agent-chat/' + (action === 'queue' ? 'messages?' : 'steer?') + params, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queuedMessageId ? { messageId: queuedMessageId } : pickupWhileWorking ? { text, pickupWhileWorking } : { text }),
      })
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string; deliveryUncertain?: boolean } | null
        if (response.status !== 408 && response.status < 500 && problem?.deliveryUncertain !== true) {
          saveAttempt(confirmedId ? { kind: 'confirmed', messageId: confirmedId } : null)
          setError(problem?.detail ?? 'CAVE rejected this reply.')
        }
        return
      }
      if (action === 'queue') {
        const accepted = await response.json() as Partial<ReplyReceipt> | null
        if (!accepted || typeof accepted.messageId !== 'string' || !accepted.messageId
          || !accepted.state || !['Queued', 'Running', 'Completed', 'Failed'].includes(accepted.state)) return
        setReceipt({ messageId: accepted.messageId, state: accepted.state })
        saveAttempt({ kind: 'confirmed', messageId: accepted.messageId })
      } else {
        saveAttempt(confirmedId && confirmedId !== queuedMessageId ? { kind: 'confirmed', messageId: confirmedId } : null)
        setDidSteer(true)
        if (queuedMessageId) setSteeredId(queuedMessageId)
      }
      if (!queuedMessageId) onDraftChange((current) => current.trim() === text ? '' : current)
    } catch {
      // The write may have reached the bridge even when its response did not reach this browser.
    } finally {
      submitting.current = false
      setSending(false)
      if (!activity) chat.refresh?.()
    }
  }

  const share = async () => {
    setEnabling(true)
    setError(null)
    try {
      await chat.enableSharing()
    } catch {
      setError('CAVE could not enable conversation sharing for this project.')
    } finally {
      setEnabling(false)
    }
  }

  const queueMessage = queuedDelivery?.error?.trim() || 'Waiting for Codex to pick up your reply.'
  const ownerWait = !activity && shared && queuedId
    ? chat.compose?.deliveries.find(({ messageId }) => messageId === queuedId)?.ownerWait : null
  const ownerObservedAt = ownerWait?.observedAtUtc ? new Date(ownerWait.observedAtUtc) : null
  const [deliveryLabel, deliveryMessage] = sending ? ['Submitting', 'Submitting…']
    : queuedId ? ['Queued', uncertain ? `A reply is queued for this chat. ${queueMessage}` : queueMessage]
    : didSteer ? ['Steered', 'Steered the current turn.']
    : deliveryState === 'Running' && delivery?.activePickup === true
      ? ['Claimed', 'Codex claimed the reply. Waiting for confirmation.']
    : deliveryState === 'Running' ? ['Working', uncertain ? 'Codex is working on a reply for this chat.' : 'Codex is working on your reply.']
    : deliveryState === 'Failed' && delivery?.outcomeUnconfirmed === true
      ? ['Delivery unconfirmed', `Delivery unconfirmed. ${delivery.error ?? 'Check the exact chat in Codex before sending again.'}`]
    : deliveryState === 'Failed' ? ['Failed', delivery?.error ?? 'Reply delivery failed.']
    : deliveryState === 'Completed' && delivery?.activePickup === true
      ? ['Received', 'Codex confirmed receipt during this turn.']
    : deliveryState === 'Completed' ? ['Delivered', correlated || (!uncertain && receipt?.state === 'Completed')
      ? 'Reply delivered.' : 'Last chat reply delivered.'] : [null, null]
  const noReplyRoute = shared && !canQueue && !canSteer
  const receiptLabel = error ? 'Failed' : shared && uncertain && !sending ? 'Unconfirmed'
    : (sharingEnabled ? deliveryLabel : null) ?? (noReplyRoute ? 'Reply unavailable' : null)
  const phase = activity?.active ? activity.phase ?? 'Working' : null
  const lastWork = activity?.active ? activity.lastObservedActivity?.trim() : null
  const identity = [project, startLabel].filter(Boolean).join(' · ')
  const actionIncludesPhase = phase && lastWork
    && lastWork.slice(0, phase.length).toLowerCase() === phase.toLowerCase()
    && !/^[\p{L}\p{N}_]/u.test(lastWork.slice(phase.length))
  const phasePrefix = phase && !actionIncludesPhase ? phase + ' · ' : ''
  const currentWork = lastWork ? phasePrefix + lastWork : phase
  const currentWorkTitle = lastWork ? phasePrefix + 'Last observed action · ' + lastWork : phase

  if (!activity && chat.missing) return <UnavailableDetail kind="chat" pending={false}
    onClear={onExpand ? () => onExpand(taskId) : undefined} />
  if (!activity && chat.status === 'Loading') return <UnavailableDetail kind="chat" pending />
  return <article className="chat-pane" aria-labelledby={heading} hidden={filtered} data-chat-route={paneKey} data-phone-selected={phoneSelected}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && expanded && !event.defaultPrevented
        && !(event.target instanceof Element && event.target.closest('dialog[open]'))) onExpand?.(taskId)
    }}>
    <header className="chat-pane__header">
      <div className="chat-pane__identity">
        <h2 ref={headingElement} id={heading} tabIndex={expanded ? -1 : undefined} title={chatTitle}
          aria-label={titleSuffix ? chatTitle : undefined}
          className={titleSuffix ? 'chat-pane__qualified-heading' : undefined}>
          {titleSuffix ? <><span>{baseTitle}</span><span>{titleSuffix}</span></> : baseTitle}
        </h2>
        <div className="chat-pane__meta">
          {currentWork && <span className="chat-pane__current-work" title={currentWorkTitle ?? undefined}>{currentWork}</span>}
          <span className="chat-pane__project" title={identity}><Clock3 size={12} aria-hidden="true" /><span>{identity}</span></span>
        </div>
      </div>
      {(activity || chat.compose) && <span className="chat-pane__state" data-active={active}>{active ? 'Active' : 'Recent'}</span>}
      {subagentWall && <a className="chat-pane__subagents" href={'/activity?' + subagentWall} onClick={(event) => {
        if (!onOpenSubagents || !isPlainActivityClick(event)) return
        event.preventDefault()
        onOpenSubagents(subagentWall)
      }}>View subagents</a>}
      {showSharingControls && shareLabel && <button type="button" className="chat-pane__settings" aria-label={shareLabel}
        title={shareLabel} disabled={enabling} onClick={() => void share()}>
        {chat.sharing === 'Private' ? <LockKeyhole size={15} aria-hidden="true" /> : <Radio size={15} aria-hidden="true" />}
      </button>}
      {onExpand && <button type="button" className="chat-pane__expand" aria-pressed={expanded}
        data-chat-search-result={expanded ? undefined : true}
        aria-label={expanded ? 'Restore chat grid' : 'Expand ' + chatTitle} onClick={() => onExpand(taskId)}>
        {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
      </button>}
    </header>
    <AgentChatFeed chat={chat} agent={root} view="conversation" observeMessageId={publication?.messageId}
      onMessageVisible={markVisible} />
    {(canQueue || canSteer || receiptLabel) && <footer className="chat-pane__footer">
      <div className="chat-pane__controls">
        {receiptLabel && <div className="chat-pane__receipt" data-open={receiptsOpen}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setReceiptsOpen(false)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !receiptsOpen) return
            event.preventDefault()
            setReceiptsOpen(false)
            event.currentTarget.querySelector('button')?.focus()
          }}>
          <button type="button" className="chat-pane__receipt-trigger" data-failed={receiptLabel === 'Failed' || receiptLabel === 'Unconfirmed' || receiptLabel === 'Delivery unconfirmed'}
            aria-expanded={receiptsOpen} aria-controls={receiptsId}
            aria-label={receiptLabel + ' · Reply details for ' + chatTitle}
            onClick={() => setReceiptsOpen(!receiptsOpen)}>{receiptLabel}</button>
          <div id={receiptsId} className="chat-pane__receipts">
            {noReplyRoute && <div>No reply route is available for this chat.</div>}
            {error && <div role="alert">{error}</div>}
            {shared && uncertain && !sending && <div className="chat-pane__delivery">
              <span role="alert">CAVE couldn’t confirm this submission. {draft ? 'Your draft is still here. ' : ''}Check the conversation before trying again.</span>
              {(canQueue || canSteer) && <button type="button" onClick={() => { saveAttempt(null); replyInput.current?.focus() }}>Enable retry</button>}
            </div>}
            {sharingEnabled && deliveryMessage && <div className="chat-pane__delivery">
              <span role="status">{deliveryMessage}</span>
              {canSteer && queuedId && <button type="button" disabled={sending || uncertain} title="Steer with this queued message"
                onClick={() => void submit('steer', queuedId)}><Zap size={13} aria-hidden="true" /> Steer now</button>}
            </div>}
            {ownerObservedAt && !Number.isNaN(ownerObservedAt.valueOf()) && <div>Last owner event <time dateTime={ownerObservedAt.toISOString()}>
              {ownerObservedAt.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
            </time></div>}
            {shared && queuedDelivery?.activePickupRequested && <div>
              Codex may ask you to approve CAVE’s pickup tools. The reply stays queued if pickup is unavailable.
            </div>}
            {ownerWait && <ChatCaptureDiagnostics />}
          </div>
        </div>}
        {(canQueue || canSteer) && <form className="chat-pane__reply" onSubmit={(event) => { event.preventDefault(); void submit('queue') }}>
          <textarea ref={replyInput} rows={phoneComposer ? 2 : 1} aria-label={'Reply to ' + chatTitle} placeholder="Write a reply…" maxLength={32_768}
            enterKeyHint={touchReturn ? 'enter' : undefined}
            value={draft} onChange={(event) => onDraftChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return
              if (touchReturn && !event.ctrlKey) return
              event.preventDefault()
              if (!event.repeat) void submit(event.ctrlKey ? 'steer' : 'queue')
            }} />
          {canQueue && <button type="submit" aria-label={'Queue reply to ' + chatTitle} title={touchReturn ? 'Queue reply' : 'Queue reply (Enter)'}
            disabled={sending || uncertain || !!queuedId || !draft.trim()}>
            <CornerDownLeft size={16} aria-hidden="true" />
          </button>}
          {canPickUpWhileWorking && <button type="button" aria-label={'Offer reply to ' + chatTitle + ' during this turn'}
            title="Offer during this turn. Codex may ask for tool approval."
            disabled={sending || uncertain || !!queuedId || deliveryState === 'Running' || !draft.trim()}
            onClick={() => void submit('queue', undefined, true)}>
            <Inbox size={16} aria-hidden="true" />
          </button>}
          {canSteer && <button type="button" aria-label={'Steer ' + chatTitle} title="Steer current turn (Ctrl+Enter)"
            disabled={sending || uncertain || !draft.trim()} onClick={() => void submit('steer')}>
            <Zap size={16} aria-hidden="true" />
          </button>}
        </form>}
        </div>
    </footer>}
  </article>
})
