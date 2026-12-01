import { Clock3, Maximize2, Minimize2, Send } from 'lucide-react'
import { memo, useId, useState, type FormEvent } from 'react'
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
  const ownDeliveries = deliveries.filter((delivery) => delivery.sessionId === sessionId)
  const delivery = ownDeliveries.find((item) => item.messageId === receipt?.messageId)
    ?? ownDeliveries.at(-1)
  const deliveryState = receipt && delivery?.messageId !== receipt.messageId ? receipt.state : delivery?.state
  const pending = sending || ownDeliveries.some(({ state }) => state === 'Queued' || state === 'Running')
    || deliveryState === 'Queued' || deliveryState === 'Running'
  const chat = useAgentChat(workspaceId, taskId, sharingEnabled, hidden ? null : active || pending ? 2_000 : 15_000)
  const root = chat.agents.find((agent) => agent.id === taskId)
  const prompt = root?.messages.find((message) => message.role === 'User')?.text.trim().replace(/\s+/g, ' ')
  const chatTitle = prompt && prompt.length > 120 ? prompt.slice(0, 117) + '…' : prompt || title
  const canReply = sharingEnabled && (chat.sharing === 'Shared' || chat.sharing === 'Legacy') && chat.sourceMode !== 'Demo'
  const started = new Date(startedAtUtc)
  const startLabel = Number.isNaN(started.valueOf()) ? null
    : started.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = draft.trim()
    if (!canReply || pending || !text) return
    setSending(true)
    setError(null)
    try {
      const params = new URLSearchParams({ workspace: workspaceId, task: taskId })
      const response = await fetch('/api/agent-chat/messages?' + params, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      })
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null
        throw new Error(problem?.detail ?? 'CAVE could not confirm this reply. Check the chat before sending again.')
      }
      setReceipt(await response.json() as ReplyReceipt)
      setDraft((current) => current.trim() === text ? '' : current)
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

  const deliveryMessage = sending ? 'Sending reply…'
    : deliveryState === 'Queued' ? 'Reply queued for this chat.'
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
      {onExpand && <button type="button" className="chat-pane__expand" aria-pressed={expanded}
        aria-label={expanded ? 'Restore chat grid' : 'Expand ' + chatTitle} onClick={() => onExpand(taskId)}>
        {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
      </button>}
    </header>
    <AgentChatFeed chat={chat} agent={root} view="conversation" />
    <footer className="chat-pane__footer">
      {canReply ? <form className="chat-pane__reply" onSubmit={(event) => void submit(event)}>
        <textarea rows={2} aria-label={'Reply to ' + chatTitle} placeholder="Write a reply…" maxLength={32_768}
          value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
        <button type="submit" aria-label={'Send reply to ' + chatTitle} disabled={pending || !draft.trim()}>
          <Send size={16} aria-hidden="true" />
        </button>
      </form> : chat.sourceMode !== 'Demo' && chat.sharing === 'Private' &&
        <button type="button" className="chat-pane__share" disabled={enabling}
          onClick={() => void share()}>Share conversations for this project</button>}
      {chat.sourceMode !== 'Demo' && chat.sharing === 'Legacy' &&
        <button type="button" className="chat-pane__share" disabled={enabling}
          onClick={() => void share()}>Enable live output for this project</button>}
      {error && <span role="alert">{error}</span>}
      {sharingEnabled && deliveryMessage && <span role="status">{deliveryMessage}</span>}
    </footer>
  </article>
})
