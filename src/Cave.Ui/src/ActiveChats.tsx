import { useCallback, useEffect, useRef, useState, type ReactNode, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { ChatCaptureDiagnostics } from './ActivityCaptureStatus'
import { ChatPane, type ChatPaneHeading } from './ChatPane'
import { ChatProjectChoices, filterChatProjectChoices } from './ChatProjectChoices'
import type { ChatSearchMatch } from './ChatSearch'
import { capturedChatLabel, chatRouteKey, useChatDirectory, type ChatRoute } from './chatDirectory'
import { ambiguousChatProjects, nativeChatsByTask } from './chatOwnership'
import { isGenericAgentChatName, nativeCodexChatHref, shortChatName } from './agentIdentity'
import type { MachineActivitySource } from './machineActivityTimeline'
import type { AgentActivity } from './types'
import './ActiveChats.css'

const recentlyCompletedMs = 10 * 60_000
const chatTimestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const draftStorageKey = 'cave:activity:chat-drafts:v1'
const placementStorageKey = 'cave:activity:chat-placement:v1'

interface ChatEntry {
  route: ChatRoute
  agent: AgentActivity
  source: MachineActivitySource
  active: boolean
}

interface ChatPlacement {
  order: ChatRoute[]
  phoneSelection: string | null
}

function titleKey(text: string) {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}

function titleSuffixes(tiles: readonly { key: string; title: string; project: string; route: ChatRoute }[], siblingIds: readonly string[]) {
  const groups = new Map<string, Array<(typeof tiles)[number]>>()
  for (const tile of tiles) {
    const key = titleKey(tile.title)
    const group = groups.get(key)
    if (group) group.push(tile)
    else groups.set(key, [tile])
  }
  const suffixes = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const projects = group.map((tile) => titleKey(tile.project))
    group.forEach((tile, index) => {
      const project = projects[index]
      const qualifier = project && projects.indexOf(project) === projects.lastIndexOf(project)
        ? tile.project : shortChatName(tile.route.taskId, siblingIds)
      suffixes.set(tile.key, ' · ' + qualifier)
    })
  }
  return suffixes
}

function readPlacement(): ChatPlacement {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(placementStorageKey) ?? 'null') as Partial<ChatPlacement> | null
    const routes = Array.isArray(saved?.order) ? saved.order : []
    const order = new Map<string, ChatRoute>()
    for (const route of routes) {
      if (typeof route?.workspaceId !== 'string' || typeof route.taskId !== 'string'
        || !route.workspaceId || !route.taskId || route.workspaceId.includes(':') || route.taskId.includes(':')) continue
      order.set(chatRouteKey(route), { workspaceId: route.workspaceId, taskId: route.taskId })
    }
    return { order: [...order.values()], phoneSelection: typeof saved?.phoneSelection === 'string' ? saved.phoneSelection : null }
  } catch { return { order: [], phoneSelection: null } }
}

function readDrafts(): Record<string, string> {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(draftStorageKey) ?? '{}') as Record<string, unknown> | null
    return Object.fromEntries(Object.entries(value ?? {}).filter((entry): entry is [string, string] => {
      const [key, draft] = entry
      return key.includes(':') && typeof draft === 'string' && draft.length <= 32_768
    }))
  } catch { return {} }
}

/** Keeps observed chats in stable slots and offers exact native links when CAVE has no capture. */
export function ActiveChats({ sources, nowMs, workspaceId, projectName, selectedTaskId, matchesChat = null, searchControl, toolsContainer,
  onSelect, onClear, onArrivalReady, onOpenSubagents, focused = false, projectEvidence = null, pendingWorkspaces }: {
  sources: MachineActivitySource[]
  nowMs: number
  workspaceId: string | null
  projectName?: string
  selectedTaskId: string | null
  matchesChat?: ChatSearchMatch | null
  searchControl?: ReactNode
  toolsContainer?: HTMLElement | null
  onSelect?: (workspaceId: string, taskId: string) => void
  onClear: () => void
  onArrivalReady?: (heading: HTMLHeadingElement) => void
  onOpenSubagents?: (route: URLSearchParams) => void
  focused?: boolean
  projectEvidence?: 'Checking' | 'Unavailable' | null
  pendingWorkspaces?: ReadonlySet<string>
}) {
  const [placement, setPlacement] = useState(readPlacement)
  const { order, phoneSelection } = placement
  const [drafts, setDrafts] = useState(readDrafts)
  const [headings, setHeadings] = useState<Record<string, ChatPaneHeading>>({})
  const grid = useRef<HTMLElement | null>(null)
  const [outsideViewport, setOutsideViewport] = useState<ReadonlySet<string>>(() => new Set())
  const [focusedTile, setFocusedTile] = useState<string | null>(null)
  const onHeadingChange = useCallback((key: string, heading: ChatPaneHeading | null) => setHeadings((current) => {
    if (heading) return { ...current, [key]: { ...heading, pending: heading.pending && current[key]?.pending !== false } }
    if (!(key in current)) return current
    const next = { ...current }
    delete next[key]
    return next
  }), [])
  const directory = useChatDirectory(workspaceId, !selectedTaskId && !focused)
  const exact = selectedTaskId && workspaceId ? { workspaceId, taskId: selectedTaskId } : null
  const currentDirectory = exact ? null : directory
  useEffect(() => {
    try {
      window.sessionStorage.setItem(draftStorageKey, JSON.stringify(drafts))
    } catch { /* The per-chat draft remains available in the current visit. */ }
  }, [drafts])
  useEffect(() => {
    try {
      window.sessionStorage.setItem(placementStorageKey, JSON.stringify(placement))
    } catch { /* The current visit can still keep its pane order. */ }
  }, [placement])
  const updateDraft = (key: string, update: SetStateAction<string>) => setDrafts((current) => {
    const value = typeof update === 'function' ? update(current[key] ?? '') : update
    const next = { ...current }
    if (value) next[key] = value
    else delete next[key]
    return next
  })
  const byRoute = new Map<string, ChatEntry>()
  const projects = new Map(sources.map(({ workspace }) => [workspace.workspaceId, workspace.name]))
  for (const source of exact ? [] : sources) {
    const snapshot = source.update.snapshot
    for (const agent of snapshot.activity.agents) {
      const id = agent.publicId
      if (!id || agent.isSubagent || !agent.hasObservedActivity) continue
      const active = agent.state === 'Active' && source.workspace.activeAgentCount > 0
      if (!active && Date.parse(agent.updatedAtUtc) < nowMs - recentlyCompletedMs) continue
      const route = { workspaceId: source.workspace.workspaceId, taskId: id }
      byRoute.set(chatRouteKey(route), { route, agent, source, active })
    }
  }
  const capturedEntries = currentDirectory?.captured ?? []
  const capturedByRoute = new Map(capturedEntries.map((chat) => [chatRouteKey(chat.route), chat]))
  for (const item of capturedEntries) projects.set(item.route.workspaceId, item.workspaceName)
  const nativeByTask = nativeChatsByTask(currentDirectory?.chats)
  const unresolvedProjects = workspaceId ? null : projectEvidence ?? (currentDirectory === null ? 'Checking' : null)
  const privateWorkspaces = new Set(sources.filter(({ update }) => !update.snapshot.conversation.sharingEnabled)
    .map(({ workspace }) => workspace.workspaceId))
  const choices = workspaceId ? [] : ambiguousChatProjects([
    ...Array.from(byRoute.values(), ({ route }) => route),
    ...capturedEntries.filter((chat) => !privateWorkspaces.has(chat.route.workspaceId)).map(({ route }) => route),
  ], nativeByTask, unresolvedProjects !== null)
  const visibleChoices = filterChatProjectChoices(choices, projects, matchesChat)
  const unverifiedTasks = new Set(choices.map((routes) => routes[0].taskId))
  const acceptsRoute = (route: ChatRoute) => {
    if (workspaceId) return route.workspaceId === workspaceId
    const owner = nativeByTask.get(route.taskId)?.caveRoute
    return owner ? owner.workspaceId === route.workspaceId : !unverifiedTasks.has(route.taskId)
  }
  const known = new Set(order.map(chatRouteKey))
  const added = [...byRoute].filter(([key, entry]) => entry.active && !known.has(key))
    .sort(([firstKey, first], [secondKey, second]) => Date.parse(second.agent.updatedAtUtc) - Date.parse(first.agent.updatedAtUtc)
      || firstKey.localeCompare(secondKey)).map(([, entry]) => entry.route)
  const loadedWorkspaces = new Set(sources.flatMap(({ workspace, update }) => update.refreshError ? [] : [workspace.workspaceId]))
  // A missing feed is not evidence that its remembered chats left. Reserve their slots during the first read.
  const retained = exact ? order : order.filter((route) => !loadedWorkspaces.has(route.workspaceId) || byRoute.has(chatRouteKey(route)))
  const slots = [...retained, ...added].filter((route) => acceptsRoute(route)
    && (byRoute.has(chatRouteKey(route)) || !matchesChat && pendingWorkspaces?.has(route.workspaceId))).map(chatRouteKey)
  if (!exact && (added.length > 0 || retained.length !== order.length)) setPlacement({ ...placement, order: [...retained, ...added] })
  const visible = slots.filter((key) => byRoute.has(key))
  const knownTasks = new Set([...retained.map(({ taskId }) => taskId), ...Array.from(byRoute.values(), ({ route }) => route.taskId),
    ...capturedEntries.map(({ route }) => route.taskId), ...nativeByTask.keys()])
  const siblingIds = [...knownTasks]
  const gridIdentity = exact ? '' : visible.join('|')
  useEffect(() => {
    if (!gridIdentity || !grid.current || typeof IntersectionObserver === 'undefined') return
    const tiles = Array.from(grid.current.querySelectorAll<HTMLElement>(':scope > [data-chat-route]'))
    const keys = new Set(tiles.map((tile) => tile.dataset.chatRoute))
    let observing = true
    // The viewport also accounts for clipping by the scrolling grid and its outer page.
    const observer = new IntersectionObserver((entries) => {
      if (!observing) return
      setOutsideViewport((current) => {
        const next = new Set([...current].filter((key) => keys.has(key)))
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.chatRoute!
          if (entry.isIntersecting) next.delete(key)
          else next.add(key)
        }
        return next.size === current.size && [...next].every((key) => current.has(key)) ? current : next
      })
    })
    for (const tile of tiles) observer.observe(tile)
    return () => { observing = false; observer.disconnect() }
  }, [gridIdentity])
  const exactTitle = exact ? shortChatName(exact.taskId, siblingIds) : ''
  const candidates = exact ? [{ route: exact, key: chatRouteKey(exact), project: projectName ?? 'Codex chat',
    title: exactTitle, fallbackTitle: exactTitle, declaredLabel: null, capturedPrompt: null,
    activity: undefined, prompt: null, pendingHeading: false }] : visible.map((key) => {
    const entry = byRoute.get(key)!
    const { route } = entry
    const { workspace, update } = entry.source
    const conversation = update.snapshot.conversation
    const heading = conversation.sharingEnabled ? headings[key] : undefined
    const nativeChat = nativeByTask.get(route.taskId)
    const nativeLabel = nativeChat?.caveRoute?.workspaceId === route.workspaceId ? nativeChat.declaredLabel : null
    const captured = conversation.sharingEnabled ? capturedByRoute.get(key) : undefined
    const role = entry.agent.agentType.trim()
    // All-project directory evidence may lag a declaration already proven in this exact workspace.
    const scopeLabel = entry.agent.hasDeclaredScope && role.length <= 64 && !isGenericAgentChatName(role) ? role : null
    const declaredLabel = nativeLabel ?? captured?.declaredLabel ?? scopeLabel
    const capturedPrompt = captured?.sharedPromptTitle ?? null
    const fallbackTitle = shortChatName(route.taskId, siblingIds)
    return { route, key, project: workspace.name, fallbackTitle, declaredLabel, capturedPrompt, prompt: heading?.prompt,
      title: heading?.title ?? declaredLabel ?? capturedPrompt ?? fallbackTitle,
      pendingHeading: conversation.sharingEnabled && (!heading || heading.pending),
      activity: { sessionId: entry.agent.agentId.replace(/^session:/, ''), startedAtUtc: entry.agent.startedAtUtc,
        active: entry.active, phase: entry.agent.phase, lastObservedActivity: entry.agent.lastObservedActivity,
        sharingEnabled: conversation.sharingEnabled, deliveries: conversation.control.deliveries } }
  })
  // Keep qualifiers stable while Find or the phone picker narrows the visible set.
  const suffixes = titleSuffixes(candidates, siblingIds)
  const tiles = candidates.map((tile) => {
    const titleSuffix = suffixes.get(tile.key) ?? ''
    return { ...tile, titleSuffix, filtered: !exact && matchesChat !== null
      && !matchesChat(tile.title, tile.declaredLabel, tile.prompt, tile.capturedPrompt, tile.fallbackTitle, tile.project, titleSuffix) }
  })
  const visibleKeys = new Set(visible)
  const observedIds = new Set(visible.map((key) => byRoute.get(key)!.agent.agentId.replace(/^session:/, '')))
  const native = currentDirectory?.chats.filter((item) => item.caveRoute
    ? acceptsRoute(item.caveRoute) && !visibleKeys.has(chatRouteKey(item.caveRoute)) : !observedIds.has(item.threadId)) ?? []
  const otherChats = native.filter((chat) => !matchesChat || matchesChat(chat.declaredLabel ?? 'Codex chat', chat.directoryName, chat.threadId))
  const captured = capturedEntries.filter((item) => acceptsRoute(item.route) && !visibleKeys.has(chatRouteKey(item.route))
    && !privateWorkspaces.has(item.route.workspaceId))
  const capturedChats = captured.filter((chat) => !matchesChat || matchesChat(capturedChatLabel(chat, siblingIds), chat.workspaceName))
  const matchingTiles = tiles.filter(({ filtered }) => !filtered)
  const matchingTileCount = matchingTiles.length
  const tilesMatch = matchingTileCount > 0
  const tileByKey = new Map(tiles.map((tile) => [tile.key, tile]))
  const paneKeys = exact ? tiles.map(({ key }) => key) : slots
  const waitingSlots = paneKeys.length - tiles.length
  const phoneTile = matchingTiles.find(({ key }) => key === phoneSelection)?.key ?? matchingTiles[0]?.key
  const selectPhoneTile = (key: string) => setPlacement((current) =>
    current.phoneSelection === key ? current : { ...current, phoneSelection: key })
  const searchMiss = matchesChat !== null && !tilesMatch && !otherChats.length && !capturedChats.length && !visibleChoices.length
    && (tiles.length > 0 || native.length > 0 || captured.length > 0 || choices.length > 0)
  const hasDirectory = selectedTaskId === null && (capturedChats.length > 0 || otherChats.length > 0)
  const recentDirectory = <>
    {selectedTaskId === null && capturedChats.length > 0 && <section className="active-chats-directory" aria-label="Recently captured chats">
      <h2>Recently captured chats</h2>
      <ul>{capturedChats.map((chat) => {
        const { route, workspaceName, updatedAtUtc } = chat
        const label = capturedChatLabel(chat, siblingIds)
        const time = chatTimestamp.format(Date.parse(updatedAtUtc))
        return <li key={route.workspaceId + ':' + route.taskId}>
          <div><strong className="active-chats-directory__title">{label}</strong><span className="active-chats-directory__id">{workspaceName}</span>
            <time dateTime={updatedAtUtc}>{time}</time></div>
          <button type="button" data-chat-search-result aria-label={`Open ${label} in CAVE, ${workspaceName}, ${time}`}
            onClick={() => onSelect?.(route.workspaceId, route.taskId)}>Open in CAVE</button>
        </li>
      })}</ul>
    </section>}
    {selectedTaskId === null && otherChats.length > 0 && <section className="active-chats-directory" aria-label="Recent chats in Codex">
      <h2>Recent chats in Codex</h2>
      {otherChats.some((chat) => !chat.caveRoute) && <>
        <p className="active-chats-directory__hint">
          CAVE needs a trusted hook event linking the exact chat to its project before it can open the conversation here.
          You can continue an unverified chat in Codex.
        </p>
        <ChatCaptureDiagnostics />
      </>}
      <ul>{otherChats.map((chat) => {
        const route = chat.caveRoute
        const label = chat.declaredLabel ?? 'chat ' + chat.threadId
        const nativeHref = nativeCodexChatHref(chat.threadId)
        return <li key={chat.threadId}>
        <div><strong>{chat.declaredLabel ?? 'Codex chat'}</strong>
          <span id={`recent-chat-${chat.threadId}`} className="active-chats-directory__id">{chat.directoryName} · {chat.threadId}</span>
          <time dateTime={chat.updatedAtUtc}>{chatTimestamp.format(Date.parse(chat.updatedAtUtc))}</time></div>
        {route ? <button type="button" data-chat-search-result aria-label={`Open ${label} in CAVE`}
          aria-describedby={`recent-chat-${chat.threadId}`}
          onClick={() => onSelect?.(route.workspaceId, route.taskId)}>Open in CAVE</button>
          : <span>Activity unverified</span>}
        <a href={nativeHref} data-chat-search-result={nativeHref ? true : undefined}
          aria-label={`Open ${label} in Codex`}
          aria-describedby={`recent-chat-${chat.threadId}`}>Open in Codex</a>
        </li>
      })}</ul>
    </section>}
  </>
  const tools = (searchControl || hasDirectory && tilesMatch) && <div className="active-chats-tools">
      {searchControl}
      {hasDirectory && tilesMatch && <details className="active-chats-recents" onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.open) return
        event.preventDefault()
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus()
      }}>
        <summary>Recent chats</summary>
        <div className="active-chats-recents__panel">{recentDirectory}</div>
      </details>}
    </div>
  return <>
    {toolsContainer ? createPortal(tools, toolsContainer) : tools}
    {searchMiss && <p className="active-chats__empty" role="status">
      {currentDirectory === null || tiles.some((tile) => tile.pendingHeading) ? 'Checking for matching chats…' : 'No chats match your search.'}
    </p>}
    {!searchMiss && tiles.length === 0 && otherChats.length === 0 && capturedChats.length === 0 && !visibleChoices.length
      && <p className="active-chats__empty" role="status">
      {currentDirectory === null ? 'Finding recent Codex chats…'
        : currentDirectory.available ? 'No recent Codex chats in the selected projects.'
          : 'The Codex chat directory is unavailable. You can still open chats in Codex.'}
    </p>}
    <ChatProjectChoices choices={visibleChoices} projects={projects} view="chats"
      projectEvidence={unresolvedProjects} onOpen={(route) => onSelect?.(route.workspaceId, route.taskId)} />
    {!exact && matchingTileCount > 1 && <select className="active-chats-picker" aria-label="Chat pane"
      value={phoneTile} onChange={(event) => selectPhoneTile(event.currentTarget.value)}>
      {matchingTiles.map(({ key, title, titleSuffix }) => <option key={key} value={key}>
        {title + titleSuffix}
      </option>)}
    </select>}
    {paneKeys.length > 0 && <section ref={grid} className="active-chats" aria-label="Captured Codex chats"
      onFocus={(event) => {
        const key = event.target.closest<HTMLElement>('[data-chat-route]')?.dataset.chatRoute ?? null
        setFocusedTile(key)
        if (key && !exact && window.matchMedia('(max-width: 760px)').matches) selectPhoneTile(key)
      }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTile(null) }}
      data-expanded={exact !== null} data-single={matchingTileCount + waitingSlots === 1} hidden={!tilesMatch && !waitingSlots}>
    {paneKeys.map((key) => {
      const tile = tileByKey.get(key)
      if (!tile) return <div key={key} className="active-chats__waiting-pane" aria-hidden="true" />
      const { route, project, fallbackTitle, declaredLabel, capturedPrompt, titleSuffix, filtered, pendingHeading, activity } = tile
      return <ChatPane key={key} workspaceId={route.workspaceId} taskId={route.taskId}
        draft={drafts[key] ?? ''} onDraftChange={(value) => updateDraft(key, value)}
        project={project} fallbackTitle={fallbackTitle} declaredLabel={declaredLabel} capturedPrompt={capturedPrompt} titleSuffix={titleSuffix}
        activity={activity} expanded={exact !== null} filtered={filtered} phoneSelected={phoneTile === key}
        pauseRecurring={!pendingHeading && (filtered || !exact && focusedTile !== key && outsideViewport.has(key))}
        onHeadingChange={exact ? undefined : onHeadingChange}
        onArrivalReady={exact ? onArrivalReady : undefined}
        onOpenSubagents={onOpenSubagents}
        onExpand={focused ? undefined : exact ? onClear : () => onSelect?.(route.workspaceId, route.taskId)}
        showSharingControls={!focused} phoneComposer={focused} />
    })}
    </section>}
    {hasDirectory && !tilesMatch && recentDirectory}
  </>
}
