import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Activity, ArrowDown, Check, Circle, FilePenLine, LogIn, MessageSquare, Network, UserRound } from 'lucide-react'
import { AgentChatContent } from './AgentChatContent'
import { LongText } from './LongText'
import { agentChatNotice, compareChatMessages, sharedAgentMessages, type AgentChatAgent, type AgentChatMessage, type AgentChatSession } from './agentChat'
import { agentDisplayName, agentRoleLabel } from './agentIdentity'
import { agentHistoryMilestones, type MachineActivityLane, type MachineActivityMilestone } from './machineActivityTimeline'
import './AgentChatFeed.css'

type FeedItem = { id: string; time: string; message: AgentChatMessage } | { id: string; time: string; event: MachineActivityMilestone }

const messageIcons = { Prompt: UserRound, Commentary: MessageSquare, Final: Check }
const milestoneIcons = { Start: LogIn, Architecture: Network, Edit: FilePenLine, Phase: Activity, Complete: Check }

interface AgentChatFeedProps {
  lane?: MachineActivityLane | null
  agent?: AgentChatAgent
  chat: AgentChatSession
  view?: 'combined' | 'conversation'
  reveal?: { messageId: string; read?: boolean } | null
  observeMessageId?: string
  onMessageVisible?: () => void
  /** Defined only for compact Wall panes, with true for the currently visible participant. */
  compactSelected?: boolean
}

function findMessage(list: HTMLOListElement | null, id: string) {
  return Array.from(list?.children ?? []).find((item): item is HTMLElement =>
    item instanceof HTMLElement && item.dataset.messageId === id)
}

/** A single scrollable history shared by the Flow inspector and every wall pane. */
export function AgentChatFeed(props: AgentChatFeedProps) {
  const { agent, lane, chat } = props
  const identity = agent?.id ?? lane?.agent.publicId ?? lane?.agent.agentId ?? 'agent'
  return <AgentChatHistory key={JSON.stringify([identity, chat.sharing, chat.periodId])} {...props} />
}

function AgentChatHistory({ agent, lane, chat, view = 'combined', reveal, observeMessageId, onMessageVisible, compactSelected }: AgentChatFeedProps) {
  const shared = sharedAgentMessages(chat, agent)
  const items = useMemo((): FeedItem[] => {
    const messages: FeedItem[] = shared.map((message) => ({
      id: 'message:' + message.id, time: message.occurredAtUtc, message,
    }))
    const milestones = lane && view === 'combined' ? agentHistoryMilestones(lane) : []
    const events: FeedItem[] = milestones.map((event) => ({ id: 'activity:' + event.id, time: event.observedAtUtc, event }))
    return [...messages, ...events].sort((left, right) => 'message' in left && 'message' in right
      ? compareChatMessages(left.message, right.message)
      : Date.parse(left.time) - Date.parse(right.time) || left.id.localeCompare(right.id))
  }, [shared, lane, view])
  const fingerprint = JSON.stringify(items.map((item) => 'message' in item
    ? [item.id, item.time, item.message.text, item.message.kind, item.message.artifacts.map(({ id, contentType }) => [id, contentType])]
    : [item.id, item.time, item.event.label, item.event.detail]))
  const scroller = useRef<HTMLDivElement>(null)
  const feed = useRef<HTMLOListElement>(null)
  const following = useRef(true)
  const lastVisibleOffset = useRef(0)
  const layoutScrollEnd = useRef<number | null>(null)
  const compactReadingOffset = useRef<number | null | undefined>(undefined)
  const wasSelectedCompact = useRef(false)
  const wasHidden = useRef(false)
  const prevFingerprint = useRef<string | null>(null)
  const [updatesBelow, setUpdatesBelow] = useState(false)
  const name = lane ? agentDisplayName(lane.agent) : agent?.displayName ?? 'Agent'
  const role = lane && agentRoleLabel(lane.agent)
  const author = role && role !== name ? `${name} · ${role}` : name
  const notice = agentChatNotice(chat, agent)

  useLayoutEffect(() => {
    if (following.current) {
      const element = scroller.current
      if (element?.clientHeight) {
        layoutScrollEnd.current = element.scrollHeight - element.clientHeight
        element.scrollTop = element.scrollHeight
      }
    } else if (prevFingerprint.current !== null && prevFingerprint.current !== fingerprint) {
      setUpdatesBelow(true)
    }
    prevFingerprint.current = fingerprint
  }, [fingerprint])

  useLayoutEffect(() => {
    const element = scroller.current
    // Wide-pane reflow can move the scroll anchor of an inactive participant. Keep the compact reading position separate.
    const saved = compactReadingOffset.current
    const followingIntoWide = compactSelected === undefined && wasSelectedCompact.current && saved === null
    wasSelectedCompact.current = compactSelected === true
    if ((!compactSelected && !followingIntoWide) || !element?.clientHeight) return
    if (saved === undefined) {
      compactReadingOffset.current = following.current ? null : element.scrollTop
      return
    }
    following.current = saved === null
    layoutScrollEnd.current = element.scrollHeight - element.clientHeight
    element.scrollTop = saved ?? element.scrollHeight
    lastVisibleOffset.current = element.scrollTop
    if (following.current) setUpdatesBelow(false)
  }, [compactSelected])

  useLayoutEffect(() => {
    if (!reveal || !feed.current || !scroller.current) return
    const message = findMessage(feed.current, reveal.messageId)
    if (!message) return
    const element = scroller.current
    following.current = false
    element.scrollTop += message.getBoundingClientRect().top - element.getBoundingClientRect().top - 12
    lastVisibleOffset.current = element.scrollTop
    following.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 24
    setUpdatesBelow(!following.current)
    message.focus({ preventScroll: true })
  }, [reveal])

  useEffect(() => {
    if (!observeMessageId || !onMessageVisible || typeof IntersectionObserver === 'undefined') return
    const message = findMessage(feed.current, observeMessageId)
    if (!message) return
    let inViewport = false
    let reported = false
    const report = () => {
      if (reported || !inViewport || document.hidden) return
      reported = true
      onMessageVisible()
    }
    const observer = new IntersectionObserver(([entry]) => {
      inViewport = !!entry?.isIntersecting && entry.intersectionRect.height > 0 && entry.intersectionRect.width > 0
      report()
    }, { threshold: [0, 0.01] })
    observer.observe(message)
    document.addEventListener('visibilitychange', report)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', report) }
  }, [observeMessageId, onMessageVisible])

  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !scroller.current || !feed.current) return
    const observer = new ResizeObserver(() => {
      const element = scroller.current
      if (!element) return
      if (!element.clientHeight) {
        wasHidden.current = true
        return
      }
      layoutScrollEnd.current = element.scrollHeight - element.clientHeight
      if (following.current) element.scrollTop = element.scrollHeight
      else if (wasHidden.current) element.scrollTop = lastVisibleOffset.current
      wasHidden.current = false
    })
    observer.observe(scroller.current)
    observer.observe(feed.current)
    return () => observer.disconnect()
  }, [])

  const jumpToLatest = () => {
    if (!scroller.current) return
    following.current = true
    if (compactSelected) compactReadingOffset.current = null
    scroller.current.scrollTop = scroller.current.scrollHeight
    scroller.current.focus({ preventScroll: true })
    setUpdatesBelow(false)
  }

  return <div className="agent-chat-feed">
    <div
      className="agent-chat-feed__scroll"
      role="region"
      aria-label={name + ' ' + (view === 'combined' ? 'conversation and activity' : view)}
      tabIndex={0}
      ref={scroller}
      onScroll={({ currentTarget }) => {
        if (currentTarget.clientHeight === 0) return
        const end = currentTarget.scrollHeight - currentTarget.clientHeight
        // A layout-driven scroll can arrive before ResizeObserver sees the new bottom.
        // Retain the previous follow choice until the observer has settled the viewport.
        const tracksLayout = compactReadingOffset.current !== undefined || typeof ResizeObserver !== 'undefined'
        if (tracksLayout && layoutScrollEnd.current !== null && layoutScrollEnd.current !== end) return
        layoutScrollEnd.current = end
        lastVisibleOffset.current = currentTarget.scrollTop
        following.current = end - currentTarget.scrollTop <= 24
        if (compactSelected) compactReadingOffset.current = following.current ? null : currentTarget.scrollTop
        if (view === 'conversation' || following.current) setUpdatesBelow(!following.current)
      }}
    >
      {notice && <p className="agent-chat-feed__notice" role="status"><MessageSquare size={14} aria-hidden="true" />{notice}</p>}
      <ol className="agent-chat-feed__entries" ref={feed}>
        {items.map((item) => {
          if ('event' in item) return <AgentActivityEntry key={item.id} event={item.event} />
          const question = item.message.role === 'Assistant' && item.message.isQuestion === true
          const Icon = question ? MessageSquare : messageIcons[item.message.kind]
          const title = item.message.role === 'User' ? 'prompt' : question ? 'question'
            : item.message.kind === 'Final' ? 'final reply' : 'progress update'
          return <li key={item.id} data-message-id={item.message.id} tabIndex={view === 'conversation' ? -1 : undefined}
            className={'agent-chat-message agent-chat-message--' + item.message.kind.toLowerCase()}>
            <header>
              {view === 'conversation' && <span className="agent-chat-message__marker"><Icon size={14} aria-hidden="true" /></span>}
              <strong>{item.message.role === 'User' ? 'You' : question ? 'Question' : item.message.kind === 'Final' ? 'Final reply' : 'Progress'}</strong>
              <MessageTime datetime={item.time} turnStart={item.message.nativeOrder !== undefined} />
            </header>
            <div className="agent-chat-message__content">
              <AgentChatContent title={title} text={item.message.text} truncated={item.message.isTruncated} isUserPrompt={item.message.role === 'User'}
                isProgress={item.message.role === 'Assistant' && item.message.kind === 'Commentary'}
                byline={item.message.role === 'User' ? `Task for ${author}` : author}
                openRequest={reveal?.read && reveal.messageId === item.message.id ? reveal : undefined}
                artifacts={item.message.artifacts} artifactUrl={chat.artifactUrl} />
            </div>
          </li>
        })}
      </ol>
    </div>
    {updatesBelow && <div className="agent-chat-feed__jump">
      <button type="button" onClick={jumpToLatest}><ArrowDown size={14} aria-hidden="true" />Jump to latest</button>
    </div>}
  </div>
}

export function AgentActivityEntry({ event, detailed = false, openRequest }: { event: MachineActivityMilestone; detailed?: boolean; openRequest?: object }) {
  const Icon = milestoneIcons[event.kind]
  return <li className="agent-chat-event">
    {detailed ? <span className="agent-chat-event__marker"><Icon size={15} aria-hidden="true" /></span>
      : <Circle size={6} aria-hidden="true" />}
    <div className="agent-chat-event__copy">
      <LongText text={event.label} title="activity" openRequest={openRequest}><strong>{event.label}</strong></LongText>
      <LongText text={event.detail} title="activity detail"><small>{event.detail}</small></LongText>
    </div>
    <MessageTime datetime={event.observedAtUtc} />
  </li>
}

function MessageTime({ datetime, turnStart = false }: { datetime: string; turnStart?: boolean }) {
  const time = new Date(datetime)
  if (Number.isNaN(time.valueOf())) return null
  return <time dateTime={datetime} title={turnStart ? 'Turn started · ' + time.toLocaleString() : time.toLocaleString()}>
    {time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
  </time>
}
