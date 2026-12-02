import { Clock3, CornerDownLeft, LockKeyhole, Maximize2, Minimize2, Radio, Zap } from 'lucide-react'
import { memo, useId, useState } from 'react'
import { AgentChatFeed } from './AgentChatFeed'
import { useAgentChat } from './agentChat'
import type { ConversationDelivery, ConversationDeliveryState } from './types'
import './ChatPane.css'

export interface ChatPaneProps {
  workspaceId: string
  taskId: string
  sessionId: string
  title: string
  startedAtUtc: string
  active: boolean
  sharingEnabled: boolean
  deliveries: readonly ConversationDelivery[]
  expanded?: boolean
  hidden?: boolean
  onExpand?: (taskId: string) => void
}

interface ReplyReceipt {
  messageId: string
  state: ConversationDeliveryState
}

/** Displays one exact chat with its own history, independent draft and delivery status. */
export const ChatPane = memo(function ChatPane({
  workspaceId, taskId, sessionId, title, startedAtUtc, active, sharingEnabled, deliveries,
  expanded, hidden, onExpand,
}: ChatPaneProps) {
  const heading = useId()
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReplyReceipt | null>(null)
  const [steeredId, setSteeredId] = useState<string | null>(null)
  const [didSteer, setDidSteer] = useState(false)
  const ownDeliveries = deliveries.filter((delivery) => delivery.sessionId === sessionId && delivery.messageId !== steeredId)
  const delivery = ownDeliveries.find((item) => item.messageId === receipt?.messageId)
    ?? ownDeliveries.at(-1)
  const deliveryState = receipt && receipt.messageId !== steeredId && delivery?.messageId !== receipt.messageId
    ? receipt.state : delivery?.state
  const queuedId = ownDeliveries.find(({ state }) => state === 'Queued')?.messageId
    ?? (deliveryState === 'Queued' ? receipt?.messageId : undefined)
  const running = ownDeliveries.some(({ state }) => state === 'Running') || deliveryState === 'Running'
  const chat = useAgentChat(workspaceId, taskId, sharingEnabled, hidden ? null : active || queuedId || running ? 2_000 : 15_000)
  const root = chat.agents.find((agent) => agent.id === taskId)
  const prompt = root?.messages.find((message) => message.role === 'User')?.text.trim().replace(/\s+/g, ' ')
  const chatTitle = prompt && prompt.length > 120 ? prompt.slice(0, 117) + '…' : prompt || title
  const canReply = sharingEnabled && (chat.sharing === 'Shared' || chat.sharing === 'Legacy') && chat.sourceMode !== 'Demo'
  const shareLabel = chat.sourceMode === 'Demo' ? null
    : chat.sharing === 'Private' ? 'Share conversations for this project'
    : chat.sharing === 'Legacy' ? 'Enable live output for this project' : null
  const started = new Date(startedAtUtc)
  const startLabel = Number.isNaN(started.valueOf()) ? null
    : started.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  const submit = async (action: 'queue' | 'steer', queuedMessageId?: string) => {
    const text = draft.trim()
    if (!canReply || sending || (action === 'queue' && queuedId) || (!queuedMessageId && !text)) return
    setSending(true)
    setError(null)
    setDidSteer(false)
    try {
      const params = new URLSearchParams({ workspace: workspaceId, task: taskId })
      const response = await fetch('/api/agent-chat/' + (action === 'queue' ? 'messages?' : 'steer?') + params, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queuedMessageId ? { messageId: queuedMessageId } : { text }),
      })
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null
        throw new Error(problem?.detail ?? 'CAVE could not confirm this reply. Check the chat before sending again.')
      }
      if (action === 'queue') setReceipt(await response.json() as ReplyReceipt)
      else {
        setDidSteer(true)
        if (queuedMessageId) setSteeredId(queuedMessageId)
      }
      if (!queuedMessageId) setDraft((current) => current.trim() === text ? '' : current)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'CAVE could not confirm this reply.')
    } finally {
      setSending(false)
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

  const deliveryMessage = sending ? 'Submitting…'
    : queuedId ? 'Reply queued for this chat.'
    : didSteer ? 'Steered the current turn.'
    : deliveryState === 'Running' ? 'Codex is working on your reply.'
    : deliveryState === 'Failed' ? delivery?.error ?? 'Reply delivery failed.'
    : deliveryState === 'Completed' && receipt ? 'Reply delivered.' : null

  return <article className="chat-pane" aria-labelledby={heading} hidden={hidden}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && expanded && !event.defaultPrevented
        && !(event.target instanceof Element && event.target.closest('dialog[open]'))) onExpand?.(taskId)
    }}>
    <header className="chat-pane__header">
      <div className="chat-pane__identity">
        <h2 id={heading} title={chatTitle}>{chatTitle}</h2>
        <span><Clock3 size={12} aria-hidden="true" />{[prompt ? title : null, startLabel ?? 'Codex chat'].filter(Boolean).join(' · ')}</span>
      </div>
      <span className="chat-pane__state" data-active={active}>{active ? 'Active' : 'Recent'}</span>
      {shareLabel && <button type="button" className="chat-pane__settings" aria-label={shareLabel}
        title={shareLabel} disabled={enabling} onClick={() => void share()}>
        {chat.sharing === 'Private' ? <LockKeyhole size={15} aria-hidden="true" /> : <Radio size={15} aria-hidden="true" />}
      </button>}
      {onExpand && <button type="button" className="chat-pane__expand" aria-pressed={expanded}
        aria-label={expanded ? 'Restore chat grid' : 'Expand ' + chatTitle} onClick={() => onExpand(taskId)}>
        {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
      </button>}
    </header>
    <AgentChatFeed chat={chat} agent={root} view="conversation" />
    <footer className="chat-pane__footer">
      {canReply && <form className="chat-pane__reply" onSubmit={(event) => { event.preventDefault(); void submit('queue') }}>
        <textarea rows={2} aria-label={'Reply to ' + chatTitle} placeholder="Write a reply…" maxLength={32_768}
          value={draft} onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (!event.repeat) void submit(event.ctrlKey ? 'steer' : 'queue')
          }} />
        <button type="submit" aria-label={'Queue reply to ' + chatTitle} title="Queue reply (Enter)"
          disabled={sending || !!queuedId || !draft.trim()}>
          <CornerDownLeft size={16} aria-hidden="true" />
        </button>
        <button type="button" aria-label={'Steer ' + chatTitle} title="Steer current turn (Ctrl+Enter)"
          disabled={sending || !draft.trim()} onClick={() => void submit('steer')}>
          <Zap size={16} aria-hidden="true" />
        </button>
      </form>}
      {error && <span role="alert">{error}</span>}
      {sharingEnabled && deliveryMessage && <div className="chat-pane__delivery">
        <span role="status">{deliveryMessage}</span>
        {canReply && queuedId && <button type="button" disabled={sending} title="Steer with this queued message"
          onClick={() => void submit('steer', queuedId)}><Zap size={13} aria-hidden="true" /> Steer now</button>}
      </div>}
    </footer>
  </article>
})
