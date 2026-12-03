import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { ChevronRight, CircleAlert, ExternalLink, Folder, Radio, Search, Star } from 'lucide-react'
import { ChatCaptureDiagnostics } from './ActivityCaptureStatus'
import { AgentAvatar } from './AgentAvatar'
import { ChatProjectChoices, filterChatProjectChoices } from './ChatProjectChoices'
import type { ChatSearchMatch } from './ChatSearch'
import { agentChatName, agentDisplayName, agentRootId, isGenericAgentChatName, nativeCodexChatHref, shortChatName } from './agentIdentity'
import { capturedChatLabel, chatRouteKey, useChatDirectory, type ChatDirectoryUpdate, type ChatPublication, type ChatRoute } from './chatDirectory'
import { ambiguousChatProjects, nativeChatsByTask } from './chatOwnership'
import { getLongTextExcerpt } from './longTextPreview'
import { isPlainActivityClick, machineActivityParams } from './machineActivityRoute'
import type { AgentActivityPhase, AgentFlowLightAgent, WorkspaceOverview } from './types'
import { useAgentFlowLight } from './useAgentFlowLight'
import { useFollowStars } from './useFollowStars'

const recentActivityMs = 30 * 60_000
const pageSize = 8
const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const followGroups = ['Needs attention', 'New updates', 'Working now', 'Recent', 'Saved chats'] as const
type FollowGroup = Exclude<typeof followGroups[number], 'New updates'>
type RowFocus = { key: string; control: 'link' | 'star' }
type FollowUpdate = { at: string | null; source: 'Activity' | 'Codex activity' | 'Shared update' | 'Shared prompt' | 'Reply failure' | 'Reply receipt'; text?: string }

interface FollowRow {
  route: ChatRoute
  name: string
  project: string
  group: FollowGroup
  status: string
  phase: AgentActivityPhase | null
  update: FollowUpdate
  shared: boolean | null
  observed?: string | null
  demo?: boolean
  pendingReply?: 'Reply queued' | 'Reply delivering'
  canOpenSaved?: boolean
}

function updateTime(at: string | null | undefined): number {
  const time = Date.parse(at ?? '')
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

function followRowUpdate(row: FollowRow, preview: ChatDirectoryUpdate | undefined, nowMs: number): FollowRow {
  const failedAt = updateTime(preview?.failedAtUtc)
  const failed = failedAt >= nowMs - recentActivityMs
  const publicationAt = preview?.text && preview.role ? updateTime(preview.occurredAtUtc) : Number.NEGATIVE_INFINITY
  let update = row.update
  if (preview?.text && Number.isFinite(publicationAt) && publicationAt >= updateTime(update.at)) {
    update = { at: preview.occurredAtUtc, source: preview.role === 'Assistant' ? 'Shared update' : 'Shared prompt', text: preview.text }
  }
  if (failed && failedAt >= updateTime(update.at) && failedAt > publicationAt) {
    update = { at: preview?.failedAtUtc ?? null, source: preview?.outcomeUnconfirmed === true ? 'Reply receipt' : 'Reply failure' }
  }
  const pendingReply = preview?.pendingReplyState === 'Queued' ? 'Reply queued'
    : preview?.pendingReplyState === 'Running' ? 'Reply delivering' : undefined
  return failed ? { ...row, update, group: 'Needs attention',
    status: preview?.outcomeUnconfirmed === true ? 'Delivery unconfirmed' : 'Reply failed' } : { ...row, update, pendingReply }
}

function FollowChatRow({ row, onOpen, restoreFocus, onFocusRestored, starred, starredOnly, newUpdate, onToggleStar, movedFocus, onRowFocus }: {
  row: FollowRow
  onOpen: (route: ChatRoute) => void
  restoreFocus: 'paging' | 'return' | null
  onFocusRestored: () => void
  starred: boolean
  starredOnly: boolean
  newUpdate: boolean
  onToggleStar: (route: ChatRoute, starred: boolean, button: HTMLButtonElement) => void
  movedFocus: RefObject<RowFocus | null>
  onRowFocus: (key: string | null) => void
}) {
  const { route, name, group, phase, project, shared, status, update, observed, pendingReply } = row
  const statusLabel = useId()
  const updateLabel = useId()
  const pendingReplyLabel = useId()
  const descriptions = [statusLabel, newUpdate ? updateLabel : null, pendingReply ? pendingReplyLabel : null].filter(Boolean).join(' ')
  const key = chatRouteKey(route)
  const saved = group === 'Saved chats'
  const available = !saved || row.canOpenSaved === true
  const link = useRef<HTMLAnchorElement>(null)
  const star = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!restoreFocus) return
    if (restoreFocus === 'paging' || document.activeElement === document.body) (link.current ?? star.current)?.focus()
    onFocusRestored()
  }, [restoreFocus, onFocusRestored])
  useLayoutEffect(() => {
    const controls = { link: link.current, star: star.current }
    const previous = movedFocus.current
    if (previous?.key === key && document.activeElement === document.body) {
      const control = controls[previous.control] ?? controls.star
      control?.focus()
    }
    // A live group change replaces the node. Remember focus only for the matching row in this commit.
    return () => {
      if (document.activeElement === controls.link) movedFocus.current = { key, control: 'link' }
      else if (document.activeElement === controls.star) movedFocus.current = { key, control: 'star' }
    }
  }, [available, key, movedFocus])
  const lastAction = update.source === 'Activity' && observed ? getLongTextExcerpt(observed, 'plain') : null
  const updated = updateTime(update.at)
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainActivityClick(event)) return
    event.preventDefault()
    onOpen(route)
  }
  const body = <div className="agent-follow-row__body">
    <div className="agent-follow-row__title"><strong>{name}</strong><span className="agent-follow-row__state" id={statusLabel}>{status}</span>
      {pendingReply && <span className="agent-follow-row__reply" id={pendingReplyLabel}>{pendingReply}</span>}
      {newUpdate && <span className="agent-follow-row__new" id={updateLabel}>New update</span>}</div>
    <div className="agent-follow-row__meta"><span>{project}</span>{Number.isFinite(updated) &&
      <time dateTime={new Date(updated).toISOString()}>{update.source} · {localTime.format(updated)}</time>}</div>
    {update.text ? <p>{update.text}</p> : lastAction ? <p><span>Last observed action</span> {lastAction}</p>
      : shared === false ? <p>Conversation sharing is off.</p> : null}
  </div>
  return <li className="agent-follow-item" onFocus={() => onRowFocus(key)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onRowFocus(null) }}>
    {available ? <a ref={link} className="agent-follow-row" data-group={group} data-chat-search-result onClick={open}
      href={'/activity?' + machineActivityParams('follow', route.workspaceId, { kind: 'task', id: route.taskId }, starredOnly)}
      aria-label={`Open ${name}${saved ? '' : ' chat'} in ${project}`} aria-describedby={descriptions}>
      <AgentAvatar phase={phase} active={group === 'Working now'} size={34} />{body}
      <ChevronRight className="agent-follow-row__arrow" size={18} aria-hidden="true" />
    </a> : <div className="agent-follow-row agent-follow-row--saved" data-group={group}>
      <CircleAlert size={20} aria-hidden="true" />{body}
    </div>}
    <button ref={star} className="agent-follow-star" type="button" data-follow-star data-starred={starred}
      aria-label={saved ? `Remove star for ${name} in ${project}` : `Star ${name} in ${project}`}
      aria-pressed={saved ? undefined : starred}
      title={starred ? 'Remove star' : 'Star chat'} onClick={(event) => onToggleStar(route, !starred, event.currentTarget)}>
      <Star size={18} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  </li>
}

export function AgentFollowList({ workspaces, workspaceId, nowMs, waiting, catalogAvailable, starredOnly, matchesChat,
  onOpenProject, returnProject, focusStarredFilter, onOpen, returnTarget, onReturnHandled }: {
  workspaces: WorkspaceOverview[]
  workspaceId: string | null
  nowMs: number
  waiting: boolean
  catalogAvailable: boolean
  starredOnly: boolean
  matchesChat: ChatSearchMatch | null
  onOpenProject: (workspaceId: string, view: 'follow' | 'graph') => void
  returnProject: string | null
  focusStarredFilter: () => void
  onOpen: (route: ChatRoute) => void
  returnTarget: ChatRoute | null
  onReturnHandled: () => void
}) {
  const { stars, error: starError, setStar, hasNewUpdate, establishBaselines } = useFollowStars()
  const [limit, setLimit] = useState(pageSize)
  const [pageFocusKey, setPageFocusKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const movedFocus = useRef<RowFocus | null>(null)
  useLayoutEffect(() => { movedFocus.current = null })
  useLayoutEffect(() => {
    if (!returnTarget && !returnProject) return
    // Back can restore focus once, unless the operator has already started using the list.
    const events = ['focusin', 'pointerdown', 'keydown']
    for (const event of events) document.addEventListener(event, onReturnHandled, true)
    return () => { for (const event of events) document.removeEventListener(event, onReturnHandled, true) }
  }, [returnTarget, returnProject, onReturnHandled])
  const projects = new Map(workspaces.map((project) => [project.workspaceId, project.name]))
  const availableProjects = new Set(workspaces.filter((project) => project.isAvailable).map((project) => project.workspaceId))
  const scopedStars = starredOnly ? stars.filter((star) => !workspaceId || star.workspaceId === workspaceId) : []
  const starredKeys = new Set(stars.map(chatRouteKey))
  const starredProjects = new Set(scopedStars.map((star) => star.workspaceId))
  const selectedProjects = workspaces.filter((project) => project.isAvailable
    && (starredOnly ? starredProjects.has(project.workspaceId)
      : workspaceId ? project.workspaceId === workspaceId : project.activeAgentCount > 0))
  const onlyStarredProject = starredOnly && selectedProjects.length === 1 ? selectedProjects[0].workspaceId : null
  const eligibleProjects = new Set(selectedProjects.map((project) => project.workspaceId))
  const directory = useChatDirectory(onlyStarredProject ?? workspaceId, !starredOnly || selectedProjects.length > 0, true)
  const reads = useAgentFlowLight(selectedProjects.map((project) => project.workspaceId), { preserveActiveAncestry: true })
  const limitedProjects = selectedProjects.filter((project) => reads[project.workspaceId]?.snapshot?.activeAncestryLimited)
  const blockedGoals = (starredOnly || matchesChat ? [] : selectedProjects).flatMap((workspace) => {
    const snapshot = reads[workspace.workspaceId]?.snapshot
    const mainGoal = snapshot?.mainGoal
    return mainGoal?.status === 'Ready' && mainGoal.goal?.status === 'Blocked'
      ? [{ workspace, objective: getLongTextExcerpt(mainGoal.goal.objective, 'plain'), demo: snapshot?.sourceMode === 'Demo' }]
      : []
  })
  const previews = new Map(directory?.updates?.map((update) => [chatRouteKey(update.route), update]))
  const captures = new Map(directory?.captured.map((chat) => [chatRouteKey(chat.route), chat]))
  const nativeByTask = nativeChatsByTask(directory?.chats)
  const rows = new Map<string, FollowRow>()
  const observedRoutes: ChatRoute[] = []
  const sharing = new Map<string, boolean>()
  const rowKey = (route: ChatRoute) => starredOnly ? chatRouteKey(route) : route.taskId
  const acceptsRoute = (route: ChatRoute) => availableProjects.has(route.workspaceId)
    && (!workspaceId || route.workspaceId === workspaceId)
    && (!starredOnly || starredKeys.has(chatRouteKey(route)) && eligibleProjects.has(route.workspaceId))
  for (const workspace of selectedProjects) {
    const snapshot = reads[workspace.workspaceId]?.snapshot
    if (!snapshot) continue
    const isShared = snapshot.mainGoal.status !== 'Private'
    sharing.set(workspace.workspaceId, isShared)
    const observedAgents = new Map(snapshot.agents.filter((agent) => agent.agentId && agent.evidence === 'Observed')
      .map((agent) => [agent.agentId, agent]))
    const byRoot = new Map<string, { activeCount: number; newestActive?: AgentFlowLightAgent; newest: AgentFlowLightAgent }>()
    for (const descendant of observedAgents.values()) {
      const active = descendant.state === 'Active'
      const time = updateTime(descendant.updatedAtUtc)
      const recentlyCompleted = descendant.state === 'Completed' && time >= nowMs - recentActivityMs
      if (!descendant.isSubagent || (!active && !recentlyCompleted)) continue
      const rootId = agentRootId(descendant.agentId, (id) => observedAgents.get(id))
      if (!rootId) continue
      const previous = byRoot.get(rootId)
      const newest = !previous || time > updateTime(previous.newest.updatedAtUtc) ? descendant : previous.newest
      const newestActive = active && (!previous?.newestActive || time > updateTime(previous.newestActive.updatedAtUtc))
        ? descendant : previous?.newestActive
      byRoot.set(rootId, { activeCount: (previous?.activeCount ?? 0) + Number(active), newestActive, newest })
    }
    for (const agent of observedAgents.values()) {
      const taskId = agent.agentId
      if (agent.isSubagent || agent.parentAgentId) continue
      const route = { workspaceId: workspace.workspaceId, taskId }
      if (!acceptsRoute(route)) continue
      const key = chatRouteKey(route)
      const preview = isShared ? previews.get(key) : undefined
      const capture = isShared ? captures.get(key) : undefined
      const descendantWork = byRoot.get(taskId)
      const activeDescendant = descendantWork?.newestActive
      const rootActive = agent.state === 'Active'
      const active = rootActive || activeDescendant !== undefined
      const newestDescendant = descendantWork?.newest
      const latest = newestDescendant && updateTime(newestDescendant.updatedAtUtc) > updateTime(agent.updatedAtUtc)
        ? newestDescendant : agent
      const parallelWork = descendantWork && descendantWork.activeCount > 1 ? `${descendantWork.activeCount} subagents working` : null
      const status = rootActive ? [agent.phase, parallelWork].filter(Boolean).join(' · ') || 'Working'
        : parallelWork ?? (activeDescendant ? `${agentDisplayName(activeDescendant)} working`
          : agent.state === 'Completed' ? 'Finished' : 'Idle')
      if (!active && !preview?.pendingReplyState && Math.max(updateTime(latest.updatedAtUtc), updateTime(preview?.failedAtUtc), updateTime(preview?.occurredAtUtc))
        < nowMs - recentActivityMs) continue
      observedRoutes.push(route)
      const native = nativeByTask.get(taskId)
      const exactNative = native?.caveRoute?.workspaceId === route.workspaceId ? native : undefined
      if (!starredOnly && !workspaceId && native && !exactNative) continue
      if (rows.has(rowKey(route))) continue
      const label = exactNative?.declaredLabel ?? capture?.declaredLabel ?? agentChatName(agent)
      const sharedTitle = isShared ? preview?.sharedPromptTitle ?? capture?.sharedPromptTitle : null
      rows.set(rowKey(route), {
        route, name: isGenericAgentChatName(label) ? sharedTitle ?? shortChatName(taskId) : label, project: workspace.name,
        group: active ? 'Working now' : 'Recent',
        status,
        phase: (rootActive ? agent.phase : null) ?? activeDescendant?.phase ?? null,
        update: { at: latest.updatedAtUtc, source: 'Activity' }, shared: isShared,
        observed: latest.lastObservedActivity ?? (latest.summaryEvidence === 'Observed' ? latest.summary : null),
        demo: snapshot.sourceMode === 'Demo',
      })
    }
  }
  const sharedRoutes = [...(directory?.captured ?? []), ...(directory?.updates ?? [])]
    .map(({ route }) => route).filter((route) => acceptsRoute(route) && sharing.get(route.workspaceId) !== false)
  const projectChoices = !starredOnly && !workspaceId ? ambiguousChatProjects([...observedRoutes, ...sharedRoutes], nativeByTask) : []
  const ambiguous = new Set(projectChoices.map((routes) => routes[0].taskId))
  for (const taskId of ambiguous) rows.delete(taskId)
  for (const chat of directory?.captured ?? []) {
    if (!acceptsRoute(chat.route) || sharing.get(chat.route.workspaceId) === false
      || rows.has(rowKey(chat.route)) || ambiguous.has(chat.route.taskId)
      || !starredOnly && !workspaceId && nativeByTask.has(chat.route.taskId)) continue
    rows.set(rowKey(chat.route), { route: chat.route, name: capturedChatLabel(chat), project: chat.workspaceName,
      group: 'Recent', status: 'Captured', phase: null, update: { at: chat.updatedAtUtc, source: 'Activity' }, shared: null })
  }
  for (const chat of directory?.chats ?? []) {
    const route = chat.caveRoute
    if (!route || !acceptsRoute(route) || rows.has(rowKey(route)) || !projects.has(route.workspaceId)) continue
    const sharedTitle = sharing.get(route.workspaceId) === false ? null : previews.get(chatRouteKey(route))?.sharedPromptTitle
    rows.set(rowKey(route), { route, name: chat.declaredLabel ?? sharedTitle ?? shortChatName(route.taskId),
      project: projects.get(route.workspaceId)!, group: 'Recent', status: 'Captured', phase: null,
      update: { at: chat.updatedAtUtc, source: 'Codex activity' }, shared: sharing.get(route.workspaceId) ?? null })
  }
  for (const route of scopedStars) {
    const key = chatRouteKey(route)
    if (rows.has(key)) continue
    const eligible = eligibleProjects.has(route.workspaceId)
    const sharingEnabled = sharing.get(route.workspaceId)
    const preview = eligible && sharingEnabled !== false ? previews.get(key) : undefined
    const canOpenSaved = eligible && sharingEnabled === true
    const checkPending = waiting || eligible && (directory === null || !reads[route.workspaceId])
    const status = preview ? 'Captured' : sharingEnabled === false ? 'Sharing off'
      : canOpenSaved ? directory && !directory.requestFailed ? 'No recent activity' : 'Saved chat'
      : checkPending ? 'Checking availability…' : 'Unavailable'
    rows.set(key, { route, phase: null, shared: null,
      name: preview?.sharedPromptTitle ?? shortChatName(route.taskId),
      project: projects.get(route.workspaceId) ?? 'Project unavailable',
      group: preview ? 'Recent' : 'Saved chats',
      status, canOpenSaved,
      update: { at: preview?.occurredAtUtc ?? null, source: 'Activity' } })
  }
  const publicationFor = (route: ChatRoute): ChatPublication | null => {
    if (sharing.get(route.workspaceId) === false) return null
    const update = previews.get(chatRouteKey(route))
    return update?.publicationId && update.occurredAtUtc && update.role && update.text
      ? { publicationId: update.publicationId, occurredAtUtc: update.occurredAtUtc } : null
  }
  const ranked = [...rows.values()].map((row) => {
    const preview = row.group !== 'Saved chats' && row.shared !== false ? previews.get(chatRouteKey(row.route)) : undefined
    const updated = followRowUpdate(row, preview, nowMs)
    const newUpdate = preview !== undefined && hasNewUpdate(row.route, publicationFor(row.route))
    const section: typeof followGroups[number] = starredOnly && newUpdate && updated.group !== 'Needs attention' ? 'New updates' : updated.group
    return { ...updated, section, newUpdate }
  }).sort((first, second) => followGroups.indexOf(first.section) - followGroups.indexOf(second.section)
    || updateTime(second.update.at) - updateTime(first.update.at))
  const names = new Map<string, number>()
  for (const row of ranked) {
    const key = `${row.route.workspaceId}:${row.name}`
    names.set(key, (names.get(key) ?? 0) + 1)
  }
  const recent = ranked.map((row) => (names.get(`${row.route.workspaceId}:${row.name}`) ?? 0) > 1
    ? { ...row, name: `${row.name} · ${row.route.taskId.slice(0, 8)}` } : row)
    .filter((row) => !matchesChat || matchesChat(row.name, row.project))
  const matchesReturnTarget = (row: FollowRow) => row.route.taskId === returnTarget?.taskId
    && row.route.workspaceId === returnTarget.workspaceId
  const returnLimit = recent.findIndex(matchesReturnTarget) + 1
  const focusLimit = focusedKey === null ? 0 : recent.findIndex((row) => chatRouteKey(row.route) === focusedKey) + 1
  const visibleCount = Math.max(limit, returnLimit, focusLimit)
  const visible = recent.slice(0, visibleCount)
  const restoreFocus = () => {
    if (limit < returnLimit) setLimit(returnLimit)
    onReturnHandled()
  }
  const nativeOnly = starredOnly ? [] : directory?.chats.filter((chat) => !chat.caveRoute && chat.declaredLabel && nativeCodexChatHref(chat.threadId)) ?? []
  const selectedProject = workspaceId ? projects.get(workspaceId) : undefined
  const nativeMatches = nativeOnly.filter((chat) => !matchesChat || matchesChat(chat.declaredLabel, selectedProject))
  const visibleChoices = filterChatProjectChoices(projectChoices, projects, matchesChat)
  const representedProjects = new Set([...ranked.map(({ route }) => route.workspaceId),
    ...projectChoices.flatMap((routes) => routes.map(({ workspaceId }) => workspaceId))])
  // Catalog evidence gives a route into recently quiet projects without reading their Light feeds.
  const recentProjects = workspaceId || starredOnly || waiting || !catalogAvailable ? [] : workspaces.flatMap((project) => {
    const at = updateTime(project.lastActivityAtUtc)
    return project.isAvailable && project.activityError === null && project.activeAgentCount === 0
      && project.knownAgentCount > 0 && at >= nowMs - recentActivityMs && !representedProjects.has(project.workspaceId)
      ? [{ project, at }] : []
  }).sort((first, second) => second.at - first.at)
  const matchingProjects = recentProjects.filter(({ project }) => !matchesChat || matchesChat(project.name))
  const hasVerifiedRows = visible.length > 0 || blockedGoals.length > 0 || visibleChoices.length > 0 || matchingProjects.length > 0
  const awaitingLight = selectedProjects.some((workspace) => !reads[workspace.workspaceId])
  const directoryUnavailable = directory?.requestFailed === true
  const lightUnavailable = selectedProjects.some((workspace) => {
    const read = reads[workspace.workspaceId]
    return read?.error || read?.snapshot?.sourceStatus === 'Degraded'
  })
  const readyToRestore = !waiting && !awaitingLight && (directory !== null || starredOnly && selectedProjects.length === 0)
  const knownReturnRoute = returnTarget ? nativeByTask.get(returnTarget.taskId)?.caveRoute : null
  const canRestoreRow = readyToRestore || (!waiting && returnTarget !== null
    && knownReturnRoute?.workspaceId === returnTarget.workspaceId && Boolean(reads[returnTarget.workspaceId]?.snapshot))
  const returnProjectControl = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (!returnProject || !readyToRestore) return
    if (document.activeElement === document.body) returnProjectControl.current?.focus()
    onReturnHandled()
  }, [readyToRestore, returnProject, onReturnHandled])
  const noMatches = matchesChat !== null && readyToRestore && recent.length === 0 && nativeMatches.length === 0
    && visibleChoices.length === 0 && matchingProjects.length === 0
    && (ranked.length > 0 || nativeOnly.length > 0 || projectChoices.length > 0 || recentProjects.length > 0)
  useEffect(() => {
    if (!starredOnly || !returnTarget || returnLimit !== 0 || !readyToRestore) return
    if (document.activeElement === document.body) focusStarredFilter()
    onReturnHandled()
  }, [starredOnly, returnTarget, returnLimit, readyToRestore, focusStarredFilter, onReturnHandled])
  const onRowFocus = (key: string | null) => {
    setFocusedKey(key)
    if (key && limit < visibleCount) setLimit(visibleCount)
  }
  useEffect(() => {
    // Upgraded stars get one baseline from permitted evidence; later list reads never mark it seen.
    establishBaselines(stars.flatMap((route) => {
      if (eligibleProjects.has(route.workspaceId) && !reads[route.workspaceId]) return []
      const publication = publicationFor(route)
      return publication ? [{ route, publication }] : []
    }))
  })
  const toggleStar = (route: ChatRoute, next: boolean, button: HTMLButtonElement) => {
    if (!setStar(route, next, next ? publicationFor(route) : null) || next || !starredOnly || document.activeElement !== button) return
    const item = button.closest('li')
    const nextControl = item?.nextElementSibling?.querySelector<HTMLButtonElement>('button[data-follow-star]')
      ?? item?.previousElementSibling?.querySelector<HTMLButtonElement>('button[data-follow-star]')
    if (nextControl) nextControl.focus()
    else focusStarredFilter()
  }
  return <>
    {starError && <p className="agent-follow-source" role="alert">{starError}</p>}
    {(visible.some((row) => row.demo) || blockedGoals.some((goal) => goal.demo)) && <p className="agent-follow-source">Sample data</p>}
    <ChatProjectChoices choices={visibleChoices} projects={projects} view="follow" onOpen={onOpen}
      returnTarget={readyToRestore ? returnTarget : null} onFocusRestored={onReturnHandled} />
    {lightUnavailable && <p className="agent-follow-source" role="status">Some live agent updates are unavailable.</p>}
    {limitedProjects.map((project) => <p className="agent-follow-source agent-follow-overflow" role="status" key={project.workspaceId}>
      Some active work in {workspaceId === null ? <a ref={returnProject === project.workspaceId ? returnProjectControl : undefined}
        href={'/activity?' + machineActivityParams('graph', project.workspaceId)} aria-label={`Open full Flow for ${project.name}`}
        onClick={(event) => {
          if (!isPlainActivityClick(event)) return
          event.preventDefault()
          onOpenProject(project.workspaceId, 'graph')
        }}>{project.name}</a> : project.name} is outside this view.
    </p>)}
    {directoryUnavailable && <p className="agent-follow-source" role="status">Shared chat updates are temporarily unavailable.</p>}
    {followGroups.map((group) => {
      const members = visible.filter((row) => row.section === group)
      const goals = group === 'Needs attention' ? blockedGoals : []
      return (members.length > 0 || goals.length > 0) && <section className="agent-follow-group" key={group} aria-label={group}>
        <h2>{group}</h2>
        <ul>{goals.map(({ workspace, objective }) => <li key={workspace.workspaceId}>
          <a className="agent-follow-row" data-group={group}
            href={'/activity/light?' + new URLSearchParams({ workspace: workspace.workspaceId })}
            aria-label={`View blocked goal for ${workspace.name}`}>
            <CircleAlert size={22} aria-hidden="true" />
            <div className="agent-follow-row__body">
              <div className="agent-follow-row__title"><strong>{workspace.name}</strong><span className="agent-follow-row__state">Goal blocked</span></div>
              {objective && <p>{objective}</p>}
            </div>
            <ChevronRight className="agent-follow-row__arrow" size={18} aria-hidden="true" />
          </a>
        </li>)}{members.map((row) => {
          const key = chatRouteKey(row.route)
          const focusAfterPaging = pageFocusKey === key
          return <FollowChatRow key={key} row={row} onOpen={onOpen}
            restoreFocus={focusAfterPaging ? 'paging' : canRestoreRow && matchesReturnTarget(row) ? 'return' : null}
            onFocusRestored={focusAfterPaging ? () => setPageFocusKey(null) : restoreFocus}
            starred={starredKeys.has(key)} starredOnly={starredOnly} onToggleStar={toggleStar}
            newUpdate={row.newUpdate} movedFocus={movedFocus} onRowFocus={onRowFocus} />
        })}</ul>
      </section>
    })}
    {recent.length > visible.length && <button type="button" className="agent-follow-more" onClick={(event) => {
      // Keyboard and assistive activation continue from the new page. Pointer focus stays native.
      if (event.detail === 0) setPageFocusKey(chatRouteKey(recent[visible.length].route))
      setLimit(visibleCount + pageSize)
    }}>Show more agents</button>}
    {matchingProjects.length > 0 && <section className="agent-follow-group" aria-label="Recent projects">
      <h2>Recent projects</h2>
      <ul>{matchingProjects.map(({ project, at }) => <li key={project.workspaceId}>
        <a ref={returnProject === project.workspaceId ? returnProjectControl : undefined}
          className="agent-follow-row" href={'/activity?' + machineActivityParams('follow', project.workspaceId)}
          aria-label={`View recent activity in ${project.name}`} onClick={(event) => {
            if (!isPlainActivityClick(event)) return
            event.preventDefault()
            onOpenProject(project.workspaceId, 'follow')
          }}>
          <Folder size={21} aria-hidden="true" />
          <div className="agent-follow-row__body"><strong>{project.name}</strong>
            <div className="agent-follow-row__meta"><time dateTime={new Date(at).toISOString()}>{localTime.format(at)}</time></div>
          </div>
          <ChevronRight className="agent-follow-row__arrow" size={18} aria-hidden="true" />
        </a>
      </li>)}</ul>
    </section>}
    {noMatches && <div className="agent-follow-empty" role="status">
      <Search size={22} aria-hidden="true" />
      <strong>{recentProjects.length > 0 ? 'No chats or projects match your search.' : 'No chats match your search.'}</strong>
    </div>}
    {starredOnly && scopedStars.length === 0 && <div className="agent-follow-empty" role="status">
      <Star size={22} aria-hidden="true" />
      <strong>{stars.length > 0 && selectedProject ? `No starred chats in ${selectedProject}.` : 'No starred chats yet.'}</strong>
      {stars.length === 0 && <span>Use the star beside a chat to save it here.</span>}
    </div>}
    {!starredOnly && !noMatches && !directoryUnavailable && !hasVerifiedRows && nativeMatches.length === 0 && limitedProjects.length === 0
      && <div className="agent-follow-empty" role="status">
      {directory?.available === false ? <CircleAlert size={22} aria-hidden="true" /> : <Radio size={22} aria-hidden="true" />}
      <strong>{waiting || awaitingLight || directory === null ? 'Checking for agent activity…' : directory.available
        ? selectedProject ? `No recent agent activity for ${selectedProject}` : 'No recent agent activity'
        : 'Recent chats are unavailable'}</strong>
    </div>}
    {nativeMatches.length > 0 && <section className="agent-follow-group agent-follow-group--native" aria-label="Open in Codex">
      <h2>Open in Codex</h2>
      <ul>{nativeMatches.map((chat) => <li key={chat.threadId}>
        <a className="agent-follow-row" href={nativeCodexChatHref(chat.threadId)} data-chat-search-result aria-label={`Open ${chat.declaredLabel} in Codex`}>
          <div className="agent-follow-row__body"><strong>{chat.declaredLabel}</strong>
            <div className="agent-follow-row__meta"><span>Activity unverified</span>{selectedProject && <span>{selectedProject}</span>}</div></div>
          <ExternalLink size={17} aria-hidden="true" />
        </a>
      </li>)}</ul>
      {readyToRestore && !hasVerifiedRows && <ChatCaptureDiagnostics />}
    </section>}
  </>
}
