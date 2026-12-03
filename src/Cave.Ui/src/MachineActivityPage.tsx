import { AgentCompletionSummary, MainGoal } from './AgentWorkContext'
import { AgentFlowGraph } from './AgentFlowGraph'
import { AgentFlowCompact } from './AgentFlowCompact'
import { AgentWall } from './AgentWall'
import { ActiveChats } from './ActiveChats'
import { AgentFollowList } from './AgentFollowList'
import { ChatSearch, useChatSearch } from './ChatSearch'
import type { ChatRoute } from './chatDirectory'
import { ActivityCaptureEmpty } from './ActivityCaptureStatus'
import { UnavailableDetail } from './ActivityDetailStatus'
import { agentChatName, agentDisplayName, agentFocusLabel, distinguishingId, isGenericAgentChatName } from './agentIdentity'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  Activity,
  ArrowLeft,
  Bot,
  Check,
  CircleAlert,
  Clock3,
  GitCommitHorizontal,
  Info,
  LayoutGrid,
  List,
  MessageSquare,
  RefreshCw,
  Route,
  Star,
} from 'lucide-react'
import { AgentAvatar } from './AgentAvatar'
import { AgentModelLabel } from './AgentModel'
import { AgentStatisticsPanel } from './AgentStatisticsPanel'
import { connectArchitectureFeed } from './api'
import { LongText } from './LongText'
import { getLongTextExcerpt } from './longTextPreview'
import { MachinePageFrame } from './MachinePageFrame'
import { isPlainActivityClick, machineActivityParams, wallLightParam, wallSubagentParam, type MachineActivityDetail, type MachineActivityView } from './machineActivityRoute'
import {
  buildMachineActivityTimelines,
  agentHistoryMilestones,
  observedTaskRoot,
  type MachineActivityLane,
  type MachineActivityProjectTimeline,
} from './machineActivityTimeline'
import type { AgentActivity, LiveArchitectureSnapshot, WorkspaceOverview } from './types'
import { useAgentFlowLight } from './useAgentFlowLight'
import { useWorkspaceOverview } from './useWorkspaceOverview'
import { useVisibleClock } from './useVisibleClock'
import './AgentFollowList.css'

const clockRefreshMs = 1_000
const machineActivityLayoutKey = 'cave.machine-activity.layout'
type MachineActivityLayout = 'grid' | 'list'
const machineActivityViewKey = 'cave.machine-activity.view'

function readFollowReturnTarget(state: unknown): ChatRoute | null {
  if (!state || typeof state !== 'object' || !('caveFollowReturnTarget' in state)) return null
  const target = state.caveFollowReturnTarget
  if (!target || typeof target !== 'object' || !('workspaceId' in target) || !('taskId' in target)
    || typeof target.workspaceId !== 'string' || typeof target.taskId !== 'string') return null
  return { workspaceId: target.workspaceId, taskId: target.taskId }
}

function readFollowReturnProject(state: unknown): string | null {
  return state && typeof state === 'object' && 'caveFollowReturnProject' in state && typeof state.caveFollowReturnProject === 'string'
    ? state.caveFollowReturnProject : null
}

interface WallParticipant extends ChatRoute { participantId: string }

function readWallParticipant(state: unknown): WallParticipant | null {
  if (!state || typeof state !== 'object' || !('caveWallParticipant' in state)) return null
  const saved = state.caveWallParticipant
  if (!saved || typeof saved !== 'object' || !('workspaceId' in saved) || !('taskId' in saved) || !('participantId' in saved)
    || typeof saved.workspaceId !== 'string' || typeof saved.taskId !== 'string' || typeof saved.participantId !== 'string') return null
  return { workspaceId: saved.workspaceId, taskId: saved.taskId, participantId: saved.participantId }
}

function wallChoice(workspaceId: string, workspaceName: string, taskId: string,
  agent: Pick<AgentActivity, 'agentType' | 'displayName' | 'isSubagent' | 'startedAtUtc' | 'summary'>,
  timeline?: MachineActivityProjectTimeline) {
  const name = agentChatName(agent)
  return {
    key: `${workspaceId}:${taskId}`, workspaceId, taskId, timeline,
    label: [workspaceName, isGenericAgentChatName(name) ? null : name,
      formatClock(agent.startedAtUtc), agent.summary?.slice(0, 80)].filter(Boolean).join(' · '),
  }
}

/** Shows the current work streams across every active machine workspace. */
export function MachineActivityPage({ phoneHome = false }: { phoneHome?: boolean }) {
  const [followReturnTarget, setFollowReturnTarget] = useState(() => readFollowReturnTarget(window.history.state))
  const [followReturnProject, setFollowReturnProject] = useState(() => readFollowReturnProject(window.history.state))
  const onFollowReturnHandled = useCallback(() => {
    setFollowReturnTarget(null)
    setFollowReturnProject(null)
  }, [])
  const [wallParticipant, setWallParticipant] = useState(() => readWallParticipant(window.history.state))
  const [chatArrival, setChatArrival] = useState<{ trigger: Element | null } | null>(null)
  const [chatToolsContainer, setChatToolsContainer] = useState<HTMLDivElement | null>(null)
  const [route, setRoute] = useState(() => new URLSearchParams(phoneHome ? 'view=follow' : window.location.search))
  useEffect(() => {
    const restore = (event: PopStateEvent) => {
      setFollowReturnTarget(readFollowReturnTarget(event.state))
      setFollowReturnProject(readFollowReturnProject(event.state))
      setWallParticipant(readWallParticipant(event.state))
      setChatArrival(null)
      setRoute(new URLSearchParams(window.location.search))
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  useEffect(() => {
    if (phoneHome && window.location.pathname === '/' && window.location.search === '') {
      window.history.replaceState(null, '', '/activity?view=follow')
    }
  }, [phoneHome])
  const requestedWorkspaceId = route.get('workspace')
  const requestedAgentId = requestedWorkspaceId ? route.get('agent') : null
  const requestedTaskId = requestedWorkspaceId ? route.get('task') : null
  const view = readMachineActivityView(route)
  const follow = view === 'follow'
  const wallSubagent = view === 'wall' && requestedTaskId ? route.get(wallSubagentParam) : null
  const lightWall = view === 'wall' && Boolean(requestedTaskId && (wallSubagent || route.get(wallLightParam) === '1'))
  const wallOrigin: unknown = lightWall ? window.history.state?.caveDetailOrigin : null
  const wallFromChats = typeof wallOrigin === 'string' && readMachineActivityView(new URLSearchParams(wallOrigin)) === 'chats'
  const wallLightProject = lightWall ? requestedWorkspaceId : null
  const wallLightRead = useAgentFlowLight(wallLightProject ? [wallLightProject] : [], { preserveActiveAncestry: true })[wallLightProject ?? '']
  const wallLight = wallLightRead?.snapshot?.sourceStatus === 'Ready' ? wallLightRead.snapshot : null
  const { workspaces, diagnostics, error, isLoading, refresh } = useWorkspaceOverview({
    pauseRecurring: (follow || view === 'chats') && requestedTaskId !== null,
  })
  const selectedWorkspace = workspaces.find((workspace) => workspace.workspaceId === requestedWorkspaceId)
  const { query, setQuery, matches: matchesChat } = useChatSearch(view)
  const starredOnly = follow && route.get('starred') === '1'
  const starredFilter = useRef<HTMLButtonElement>(null)
  const activeWorkspaces = useMemo(() => workspaces.filter((workspace) => (
    workspace.isAvailable && workspace.activeAgentCount > 0
  )), [workspaces])
  const activeWorkspaceIdList = useMemo(
    () => appendWorkspaceIds(activeWorkspaces.map((workspace) => workspace.workspaceId),
      workspaces.filter((workspace) => workspace.isAvailable && workspace.workspaceId === requestedWorkspaceId)
        .map((workspace) => workspace.workspaceId)),
    [activeWorkspaces, requestedWorkspaceId, workspaces],
  )
  const activeWorkspaceIds = activeWorkspaceIdList.join('|')
  const [retainedWorkspaceIds, setRetainedWorkspaceIds] = useState<string[]>([])
  const [updates, setUpdates] = useState<Record<string, LiveArchitectureSnapshot>>({})
  const [feedErrors, setFeedErrors] = useState<Record<string, string>>({})
  const feeds = useRef(new Map<string, { transport: 'events' | 'poll'; disconnect: () => void }>())
  const [dismissedAgents, setDismissedAgents] = useState<string[]>([])
  const [layout, setLayout] = useState<MachineActivityLayout>(readMachineActivityLayout)
  const [nowMs, setNowMs] = useState(Date.now)

  useEffect(() => {
    if (activeWorkspaceIdList.length === 0) return

    setRetainedWorkspaceIds((current) => {
      const next = appendWorkspaceIds(current, activeWorkspaceIdList)
      return next.length === current.length && next.every((item, index) => item === current[index])
        ? current
        : next
    })
  }, [activeWorkspaceIdList, activeWorkspaceIds])

  const visibleWorkspaceIdList = useMemo(
    () => appendWorkspaceIds(retainedWorkspaceIds, activeWorkspaceIdList),
    [activeWorkspaceIdList, retainedWorkspaceIds],
  )
  const visibleWorkspaces = useMemo(() => {
    const workspacesById = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace]))
    return visibleWorkspaceIdList.flatMap((workspaceId) => {
      const workspace = workspacesById.get(workspaceId)
      return workspace?.isAvailable === true ? [workspace] : []
    })
  }, [visibleWorkspaceIdList, workspaces])
  // Follow, exact Chats and the subagent shortcut have scoped reads independent of the graph.
  const scopedGraph = requestedWorkspaceId !== null
  const feedTransport = scopedGraph ? 'events' : 'poll'
  const visibleWorkspaceIds = follow || lightWall || (view === 'chats' && requestedTaskId) ? ''
    : scopedGraph ? selectedWorkspace?.isAvailable ? selectedWorkspace.workspaceId : ''
    : visibleWorkspaces.map(({ workspaceId }) => workspaceId).join('|')

  useEffect(() => {
    const active = feeds.current
    return () => {
      for (const feed of active.values()) feed.disconnect()
      active.clear()
    }
  }, [])

  useEffect(() => {
    const workspaceIds = new Set(visibleWorkspaceIds ? visibleWorkspaceIds.split('|') : [])
    const active = feeds.current
    for (const [id, feed] of active) {
      if (workspaceIds.has(id) && feed.transport === feedTransport) continue
      feed.disconnect()
      active.delete(id)
    }

    for (const workspaceId of workspaceIds) {
      if (active.has(workspaceId)) continue
      let disposed = false
      let disconnect: (() => void) | undefined
      active.set(workspaceId, { transport: feedTransport, disconnect: () => { disposed = true; disconnect?.() } })
      const clearError = () => setFeedErrors((current) => disposed ? current : omitWorkspace(current, workspaceId))
      void connectArchitectureFeed(
        (update) => {
          if (disposed) return
          setNowMs(Date.now())
          setUpdates((current) => disposed ? current : { ...current, [workspaceId]: update })
          clearError()
        },
        (reason) => {
          if (!disposed) setFeedErrors((current) => ({ ...current, [workspaceId]: reason.message }))
        },
        ({ status }) => { if (status === 'Connected') clearError() },
        workspaceId,
        undefined,
        undefined,
        feedTransport,
      ).then((stop) => {
        if (disposed) stop()
        else disconnect = stop
      }).catch((reason: unknown) => {
        if (!disposed) setFeedErrors((current) => ({
          ...current,
          [workspaceId]: reason instanceof Error ? reason.message : 'Live activity is unavailable.',
        }))
      })
    }

  }, [visibleWorkspaceIds, feedTransport])

  const sources = useMemo(() => visibleWorkspaces.flatMap((workspace) => {
    const latestUpdate = updates[workspace.workspaceId]
    return latestUpdate === undefined ? [] : [{ workspace, update: latestUpdate }]
  }), [updates, visibleWorkspaces])
  const hasTimelineSources = follow || sources.length > 0
  useVisibleClock(setNowMs, hasTimelineSources ? follow ? 5_000 : clockRefreshMs : null)
  const timelines = useMemo(
    () => follow || lightWall ? [] : buildMachineActivityTimelines(sources, nowMs),
    [follow, lightWall, nowMs, sources],
  )
  const displayWorkspaces = visibleWorkspaces.filter((workspace) =>
    (requestedWorkspaceId === null || requestedWorkspaceId === workspace.workspaceId)
    && (workspace.activeAgentCount > 0 || timelines.some((item) => item.workspace.workspaceId === workspace.workspaceId)
      || (requestedAgentId !== null && updates[workspace.workspaceId] === undefined && !feedErrors[workspace.workspaceId])))
  const countedWorkspaces = requestedWorkspaceId === null ? activeWorkspaces
    : activeWorkspaces.filter((workspace) => workspace.workspaceId === requestedWorkspaceId)
  const activeAgentCount = countedWorkspaces.reduce(
    (total, workspace) => total + workspace.activeAgentCount,
    0,
  )
  const activeSubagentCount = countedWorkspaces.reduce(
    (total, workspace) => total + workspace.activeSubagentCount,
    0,
  )
  const dismissCompletedProject = (workspaceId: string) => {
    setRetainedWorkspaceIds((current) => current.filter((item) => item !== workspaceId))
    setUpdates((current) => omitWorkspace(current, workspaceId))
    setFeedErrors((current) => omitWorkspace(current, workspaceId))
  }
  const dismissAgent = (workspaceId: string, agentId: string, updatedAtUtc: string) =>
    setDismissedAgents((keys) => [...keys, `${workspaceId}:${agentId}:${updatedAtUtc}`])
  const selectLayout = (nextLayout: MachineActivityLayout) => {
    setLayout(nextLayout)
    try {
      window.localStorage.setItem(machineActivityLayoutKey, nextLayout)
    } catch {
      // The preference is optional when browser storage is unavailable.
    }
  }

  const commitRoute = (params: URLSearchParams, prior: string | null, replace = false) => {
    if (params.toString() === route.toString()) return
    const nextView = params.get('view')
    setChatArrival((nextView === 'follow' || nextView === 'chats') && params.has('workspace') && params.has('task')
      ? { trigger: document.activeElement } : null)
    window.history[replace ? 'replaceState' : 'pushState'](prior !== null ? { caveDetailOrigin: prior } : null,
      '', '/activity?' + params.toString())
    setFollowReturnTarget(null)
    setFollowReturnProject(null)
    setWallParticipant(null)
    setRoute(params)
  }
  const onArrivalReady = chatArrival ? (heading: HTMLHeadingElement) => {
    setChatArrival(null)
    const active = document.activeElement
    if (!active || active === document.body || active === chatArrival.trigger) heading.focus()
  } : undefined
  const navigate = (nextView: MachineActivityView, workspaceId: string | null,
    detail?: MachineActivityDetail, replace = false, nextStarred = starredOnly) => {
    const params = machineActivityParams(nextView, workspaceId, detail, nextStarred)
    const prior = detail ? window.history.state?.caveDetailOrigin ?? window.location.search : null
    commitRoute(params, prior, replace)
  }
  const clearDetail = () => {
    if (wallFromChats) { window.history.back(); return }
    if (lightWall) { navigate('follow', requestedWorkspaceId, undefined, true); return }
    const prior: unknown = window.history.state?.caveDetailOrigin
    if (typeof prior === 'string') {
      if (follow) { window.history.back(); return }
      const origin = new URLSearchParams(prior)
      if (readMachineActivityView(origin) === view && !origin.has('task') && !origin.has('agent')) {
        window.history.replaceState(null, '', '/activity' + prior)
        setWallParticipant(null)
        setRoute(origin)
        return
      }
    }
    navigate(view, requestedWorkspaceId, undefined, true)
  }
  const selectView = (nextView: MachineActivityView) => {
    const taskId = (view === 'chats' || view === 'wall') && (nextView === 'chats' || nextView === 'wall') ? requestedTaskId : null
    if (nextView !== view) navigate(nextView, requestedWorkspaceId, taskId ? { kind: 'task', id: taskId } : undefined)
    try { window.localStorage.setItem(machineActivityViewKey, nextView) } catch { /* Optional preference. */ }
  }
  const wallChoices = wallLight ? wallLight.agents.filter((agent) => !agent.isSubagent && !agent.parentAgentId && agent.evidence === 'Observed')
    .map((agent) => wallChoice(wallLight.workspaceId, wallLight.workspaceName, agent.agentId, {
      ...agent, summary: agent.lastObservedActivity ?? (agent.summaryEvidence === 'Observed' ? agent.summary : null),
    })) : view === 'wall' ? timelines.flatMap((timeline) =>
    requestedWorkspaceId !== null && requestedWorkspaceId !== timeline.workspace.workspaceId ? []
      : timeline.lanes.filter(({ agent }) => !agent.isSubagent && agent.hasObservedActivity && agent.publicId)
      .map(({ agent }) => wallChoice(timeline.workspace.workspaceId, timeline.workspace.name, agent.publicId!, agent, timeline))) : []
  const wallLabelGroups = new Map<string, typeof wallChoices>()
  for (const choice of wallChoices) {
    const group = wallLabelGroups.get(choice.label)
    if (group) group.push(choice)
    else wallLabelGroups.set(choice.label, [choice])
  }
  const wallOptions = wallChoices.map((choice) => {
    const peers = wallLabelGroups.get(choice.label)?.filter((peer) => peer.key !== choice.key) ?? []
    if (!peers.length) return choice
    const prettyTask = distinguishingId(choice.taskId, peers.filter((peer) => peer.taskId !== choice.taskId).map((peer) => peer.taskId))
    const sameTask = peers.filter((peer) => peer.taskId === choice.taskId)
    const context = sameTask.length > 0 ? ` · ${distinguishingId(choice.workspaceId, sameTask.map((peer) => peer.workspaceId))}` : ''
    return { ...choice, label: `${choice.label} · Chat ${prettyTask}${context}` }
  })
  const selectedWall = requestedTaskId
    ? wallChoices.find((choice) => choice.workspaceId === requestedWorkspaceId && choice.taskId === requestedTaskId)
    : wallChoices.length === 1 ? wallChoices[0] : undefined
  const wallRoute = requestedTaskId && requestedWorkspaceId ? { taskId: requestedTaskId, workspaceId: requestedWorkspaceId } : selectedWall
  const wallChoiceKey = wallRoute ? `${wallRoute.workspaceId}:${wallRoute.taskId}` : ''
  const rememberedWallParticipant = wallParticipant && wallParticipant.workspaceId === wallRoute?.workspaceId
    && wallParticipant.taskId === wallRoute.taskId ? wallParticipant.participantId : null
  const selectWallParticipant = (participantId: string) => {
    if (!wallRoute) return
    const selection = { workspaceId: wallRoute.workspaceId, taskId: wallRoute.taskId, participantId }
    window.history.replaceState({ ...window.history.state, caveWallParticipant: selection }, '')
    setWallParticipant(selection)
  }
  const detailPending = requestedWorkspaceId !== null
    && (isLoading || selectedWorkspace?.isAvailable === true && !updates[requestedWorkspaceId] && !feedErrors[requestedWorkspaceId])
  const emptyActivity = selectedWorkspace && error === null
    ? <div className="dashboard-empty machine-activity-empty" role="status">
        <Clock3 size={26} aria-hidden="true" />
        <strong>No current activity for {selectedWorkspace.name}</strong>
        <a href={`/?workspace=${encodeURIComponent(selectedWorkspace.workspaceId)}`}>Open architecture</a>
      </div>
    : <ActivityCaptureEmpty canCheck={error === null} />
  const selectedWallTimeline = selectedWall?.timeline
  const wallLanes = selectedWallTimeline?.lanes.filter((lane) =>
    observedTaskRoot(selectedWallTimeline.lanes, lane.agent.agentId)?.agent.publicId === selectedWall?.taskId) ?? []
  const scopedSources = sources.filter(({ workspace }) => requestedWorkspaceId === null || requestedWorkspaceId === workspace.workspaceId)
  const pendingChatWorkspaces = new Set(visibleWorkspaces.filter(({ workspaceId }) =>
    !updates[workspaceId] && !feedErrors[workspaceId]).map(({ workspaceId }) => workspaceId))
  const projectEvidence = view !== 'chats' || requestedWorkspaceId !== null ? null
    : visibleWorkspaces.some(({ workspaceId }) => feedErrors[workspaceId] || updates[workspaceId]?.refreshError) ? 'Unavailable'
    : isLoading || visibleWorkspaces.some(({ workspaceId }) => !updates[workspaceId]) ? 'Checking' : null
  const chatDetail = (follow || view === 'chats' || view === 'wall') && requestedTaskId
    ? { kind: 'task' as const, id: requestedTaskId } : undefined
  const otherView = follow ? chatDetail ? 'chats' : 'graph' : 'follow'
  const otherRoute = machineActivityParams(otherView, requestedWorkspaceId, chatDetail)
  const otherViewLink = {
    href: '/activity?' + otherRoute,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainActivityClick(event)) return
      event.preventDefault()
      // A view handoff opens an independent destination, so its detail closes to its own list.
      commitRoute(otherRoute, null)
    },
  }
  if (follow) {
    const selectProject = (workspaceId: string | null) => navigate('follow', workspaceId)
    return <MachinePageFrame fullViewLink={otherViewLink}
      className={`machine-activity-page agent-follow-page${requestedTaskId ? ' agent-follow-page--detail' : ''}`}>
      <section className="dashboard-content agent-follow-content">
        {requestedTaskId ? <>
          <button className="agent-follow-back" type="button" onClick={clearDetail}><ArrowLeft size={18} aria-hidden="true" /> Back to agents</button>
          <ActiveChats focused sources={scopedSources} nowMs={nowMs} workspaceId={requestedWorkspaceId}
            projectName={selectedWorkspace?.name} selectedTaskId={requestedTaskId} onClear={clearDetail} onArrivalReady={onArrivalReady}
            onOpenSubagents={(params) => commitRoute(params, null)} />
        </> : <>
          <header className="agent-follow-heading">
            <h1>Follow agents</h1>
            <div className="agent-follow-heading__actions">
              <label><span>Project</span><select value={requestedWorkspaceId ?? ''} onChange={(event) => selectProject(event.target.value || null)}>
                <option value="">All projects</option>
                {requestedWorkspaceId && !selectedWorkspace?.isAvailable && <option value={requestedWorkspaceId} disabled>Project unavailable</option>}
                {workspaces.filter((workspace) => workspace.isAvailable).map((workspace) =>
                  <option key={workspace.workspaceId} value={workspace.workspaceId}>{workspace.name}</option>)}
              </select></label>
              <button ref={starredFilter} className="agent-follow-filter" type="button" aria-pressed={starredOnly}
                onClick={() => navigate('follow', requestedWorkspaceId, undefined, false, !starredOnly)}>
                <Star size={16} aria-hidden="true" /> Starred
              </button>
            </div>
          </header>
          <ChatSearch query={query} onChange={setQuery} />
          {error && <p className="agent-follow-source" role="alert">CAVE is reconnecting. {error}</p>}
          <AgentFollowList key={starredOnly ? `starred:${requestedWorkspaceId ?? ''}` : 'follow'} workspaces={workspaces}
            workspaceId={requestedWorkspaceId} nowMs={nowMs} waiting={isLoading} catalogAvailable={error === null} starredOnly={starredOnly}
            matchesChat={matchesChat}
            returnProject={followReturnProject}
            onOpenProject={(project, destination) => {
              window.history.replaceState({ ...window.history.state, caveFollowReturnTarget: null, caveFollowReturnProject: project }, '')
              navigate(destination, project)
            }}
            focusStarredFilter={() => starredFilter.current?.focus()}
            returnTarget={followReturnTarget} onReturnHandled={onFollowReturnHandled}
            onOpen={(chat) => {
              // Both Back paths can return to a fresh document after the detail page reloads.
              window.history.replaceState({ ...window.history.state, caveFollowReturnTarget: chat, caveFollowReturnProject: null }, '')
              navigate('follow', chat.workspaceId, { kind: 'task', id: chat.taskId })
            }} />
        </>}
      </section>
    </MachinePageFrame>
  }
  const focusedCanvas = view === 'chats' || view === 'wall' || view === 'graph' && displayWorkspaces.length === 1
  const overview = <div className="machine-activity-overview">
    <div className="machine-activity-heading">
      <h1>Agent flow</h1>
      <div className="machine-activity-heading__actions">
        <label className="machine-activity-project-select">
          <select aria-label="Project" value={requestedWorkspaceId ?? ''} onChange={(event) => {
            navigate(view, event.target.value || null)
          }}>
            <option value="">All active projects</option>
            {workspaces.filter((workspace) => workspace.isAvailable).map((workspace) =>
              <option key={workspace.workspaceId} value={workspace.workspaceId}>{workspace.name}</option>)}
          </select>
        </label>
        <div className="machine-activity-layout-toggle" role="group" aria-label="Agent flow view">
          <button type="button" aria-pressed={view === 'graph'} className={view === 'graph' ? 'is-active' : ''} onClick={() => selectView('graph')}><Route size={14} /> Graph</button>
          <button type="button" aria-pressed={view === 'wall'} className={view === 'wall' ? 'is-active' : ''} onClick={() => selectView('wall')}><LayoutGrid size={14} /> Wall</button>
          <button type="button" aria-pressed={view === 'chats'} className={view === 'chats' ? 'is-active' : ''} onClick={() => selectView('chats')}><MessageSquare size={14} /> Chats</button>
          <button type="button" aria-pressed={view === 'timeline'} className={view === 'timeline' ? 'is-active' : ''} onClick={() => selectView('timeline')}><Route size={14} /> Timeline</button>
          <button type="button" aria-pressed={view === 'compact'} className={view === 'compact' ? 'is-active' : ''} onClick={() => selectView('compact')}><List size={14} /> Compact</button>
        </div>
        {displayWorkspaces.length > 1 && (view === 'timeline' || view === 'compact') && <div className="machine-activity-layout-toggle" role="group" aria-label="Project layout">
          <button
            type="button"
            className={layout === 'grid' ? 'is-active' : ''}
            aria-pressed={layout === 'grid'}
            onClick={() => selectLayout('grid')}
            title="Show projects side by side"
          >
            <LayoutGrid size={14} /> Grid
          </button>
          <button
            type="button"
            className={layout === 'list' ? 'is-active' : ''}
            aria-pressed={layout === 'list'}
            onClick={() => selectLayout('list')}
            title="Show projects in one column"
          >
            <List size={14} /> List
          </button>
        </div>}
        <button type="button" aria-label="Refresh" title="Refresh" onClick={() => void refresh()} disabled={isLoading}>
          <RefreshCw size={15} className={isLoading ? 'is-spinning' : ''} /> <span>Refresh</span>
        </button>
      </div>
    </div>

    <div className="machine-activity-overview__status">
      <section className="machine-activity-summary" aria-label="Active agent summary">
        <span><Bot size={14} /><b>{activeAgentCount}</b><small>{activeAgentCount === 1 ? 'active agent' : 'active agents'}</small></span>
        <span><Activity size={14} /><b>{countedWorkspaces.length}</b><small>{countedWorkspaces.length === 1 ? 'project' : 'projects'}</small></span>
        {activeSubagentCount > 0 && <span><Route size={14} /><b>{activeSubagentCount}</b><small>{activeSubagentCount === 1 ? 'subagent' : 'subagents'}</small></span>}
      </section>
      <div className="machine-activity-view-links">
        <a className="machine-activity-back" aria-label="Follow agents" {...otherViewLink}>{view === 'chats' ? 'Follow' : 'Follow agents'}</a>
        <a className="machine-activity-back" aria-label="Agent Flow Light" href={requestedWorkspaceId
          ? '/activity/light?' + new URLSearchParams({ workspace: requestedWorkspaceId }) : '/activity/light'}>{view === 'chats' ? 'Light' : 'Agent Flow Light'}</a>
      </div>
    </div>
  </div>
  const chatNavigation = view === 'chats' && <div className="machine-chats-navigation">
    {overview}
    {!requestedTaskId && <div className="machine-chats-navigation__tools" ref={setChatToolsContainer} />}
  </div>
  return (
    <MachinePageFrame className={`machine-activity-page${focusedCanvas ? ' machine-activity-page--focused' : ''}${view === 'chats' ? ' machine-activity-page--chats' : ''}`}
      navigation={chatNavigation}>
      <section className="dashboard-content machine-activity-content">
        {view !== 'chats' && overview}

        {error !== null && (
          <div className="dashboard-alert" role="alert">
            <CircleAlert size={17} />
            <span><strong>The CAVE service is reconnecting.</strong>{error}</span>
          </div>
        )}
        {diagnostics.length > 0 && (
          <div className="dashboard-alert dashboard-alert--warning" role="status">
            <CircleAlert size={17} />
            <span><strong>Some workspace records need attention.</strong>{diagnostics.join(' ')}</span>
          </div>
        )}

        {view === 'chats' ? <>
          <ActiveChats sources={scopedSources}
            nowMs={nowMs} workspaceId={requestedWorkspaceId} projectName={selectedWorkspace?.name} selectedTaskId={requestedTaskId}
            matchesChat={requestedTaskId ? null : matchesChat} projectEvidence={projectEvidence} pendingWorkspaces={pendingChatWorkspaces}
            searchControl={!requestedTaskId && <ChatSearch query={query} onChange={setQuery} />}
            toolsContainer={chatToolsContainer}
            onSelect={(workspaceId, taskId) => navigate('chats', workspaceId, { kind: 'task', id: taskId })}
            onClear={clearDetail} onArrivalReady={onArrivalReady}
            onOpenSubagents={(params) => commitRoute(params, window.location.search)} />
        </> : view === 'wall' ? <div className="machine-agent-wall">
          {wallChoices.length > 0 && (wallChoices.length > 1 || !selectedWall) && <label className="machine-activity-project-select">
            <span>Task</span>
            <select value={wallChoiceKey} onChange={(event) => {
              const selected = wallChoices.find((choice) => choice.key === event.target.value)
              if (selected && lightWall) {
                const next = machineActivityParams('wall', selected.workspaceId, { kind: 'task', id: selected.taskId })
                next.set(wallLightParam, '1')
                commitRoute(next, null)
              } else if (selected) navigate('wall', selected.workspaceId, { kind: 'task', id: selected.taskId })
              else if (!lightWall) navigate('wall', requestedWorkspaceId, undefined, true)
            }}>
              <option value="" disabled={lightWall}>Choose a task</option>
              {requestedTaskId && !selectedWall && <option value={wallChoiceKey} disabled>Selected chat</option>}
              {wallOptions.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
          {wallRoute ? <AgentWall workspaceId={wallRoute.workspaceId} taskId={wallRoute.taskId}
            lanes={wallLanes} sharingEnabled={selectedWallTimeline?.sharingEnabled ?? null} preferredSubagentId={wallSubagent}
            rememberedParticipantId={rememberedWallParticipant} onSelectParticipant={selectWallParticipant}
            lightAgents={wallLight?.agents} lightUnavailable={Boolean(wallLightRead?.error || wallLightRead?.snapshot?.sourceStatus === 'Degraded')}
            lightLimited={wallLight?.activeAncestryLimited}
            onBack={wallFromChats ? clearDetail : () => selectView('graph')} backLabel={wallFromChats ? 'Back to Chats' : undefined}
            onClear={requestedTaskId ? clearDetail : undefined} />
            : wallChoices.length === 0 && activeAgentCount === 0 && !isLoading && error === null
              && displayWorkspaces.length === 0 ? emptyActivity
            : <p role="status">{wallChoices.length === 0
              ? isLoading || displayWorkspaces.length > 0 && timelines.length === 0
                ? 'Finding recent Codex tasks…' : 'No recent Codex tasks are available.'
              : 'Choose a task to follow its agents.'}</p>}
        </div> : isLoading && workspaces.length === 0 ? (
          <div className="dashboard-empty"><span className="loading-orbit"><Route size={22} /></span>Reading active work…</div>
        ) : displayWorkspaces.length === 0 ? (
          requestedAgentId ? <UnavailableDetail kind="agent" pending={detailPending}
            onClear={clearDetail} /> : emptyActivity
        ) : (
          <div className={`machine-activity-projects machine-activity-projects--${view === 'graph' ? 'graphs' : layout}`}>
            {displayWorkspaces.map((workspace) => {
              const timeline = timelines.find((item) => item.workspace.workspaceId === workspace.workspaceId)
              const isActive = workspace.activeAgentCount > 0
              return timeline === undefined ? (
                <ActivityProjectLoading
                  key={workspace.workspaceId}
                  workspace={workspace}
                  error={feedErrors[workspace.workspaceId] ?? null}
                  active={isActive}
                  onDismiss={() => dismissCompletedProject(workspace.workspaceId)}
                />
              ) : (
                <ActivityProjectFlow
                  key={workspace.workspaceId}
                  focused={displayWorkspaces.length === 1}
                  timeline={requestedAgentId === null || view === 'graph' ? timeline : {
                    ...timeline,
                    lanes: timeline.lanes.filter((lane) => lane.agent.publicId === requestedAgentId),
                  }}
                  view={view}
                  nowMs={nowMs}
                  active={isActive}
                  selectedAgentId={requestedAgentId}
                  onDismissAgent={(agentId, updatedAtUtc) => dismissAgent(workspace.workspaceId, agentId, updatedAtUtc)}
                  dismissedAgents={dismissedAgents}
                  onSelectAgent={(agentId) => {
                    if (agentId) navigate('graph', workspace.workspaceId, { kind: 'agent', id: agentId })
                    else clearDetail()
                  }}
                  onOpenWall={(taskId) => navigate('wall', workspace.workspaceId, { kind: 'task', id: taskId })}
                  onDismiss={() => dismissCompletedProject(workspace.workspaceId)}
                />
              )
            })}
          </div>
        )}
      </section>
    </MachinePageFrame>
  )
}

function ActivityProjectLoading({
  workspace,
  error,
  active,
  onDismiss,
}: {
  workspace: WorkspaceOverview
  error: string | null
  active: boolean
  onDismiss: () => void
}) {
  return (
    <section className={`machine-project-flow is-loading ${active ? '' : 'is-complete'}`}>
      <header>
        <div><span className={active ? 'loading-orbit' : ''}><Route size={16} /></span><strong>{workspace.name}</strong></div>
        <ProjectFlowActions workspace={workspace} active={active} onDismiss={onDismiss} />
      </header>
      <p>{error ?? (active
        ? 'Connecting to this project’s live activity feed…'
        : 'Work completed before detailed timeline evidence arrived.')}</p>
    </section>
  )
}

function ActivityProjectFlow({
  view,
  focused,
  timeline,
  nowMs,
  active,
  selectedAgentId,
  dismissedAgents,
  onOpenWall,
  onSelectAgent,
  onDismissAgent,
  onDismiss,
}: {
  view: MachineActivityView
  focused: boolean
  timeline: MachineActivityProjectTimeline
  nowMs: number
  active: boolean
  selectedAgentId: string | null
  dismissedAgents: string[]
  onOpenWall: (taskId: string) => void
  onSelectAgent: (agentId: string | null) => void
  onDismissAgent: (agentId: string, updatedAtUtc: string) => void
  onDismiss: () => void
}) {
  const lanes = timeline.lanes.filter((lane) =>
    lane.active || !dismissedAgents.includes(`${timeline.workspace.workspaceId}:${lane.agent.agentId}:${lane.agent.updatedAtUtc}`))
  const headline = timeline.goal?.goal?.objective ?? timeline.prompt?.text
  return (
    <section className={`machine-project-flow ${view === 'graph' && lanes.length > 0 ? 'machine-project-flow--graph' : ''} ${active ? '' : 'is-complete'}`}>
      <header>
        <div>
          <span className="machine-project-flow__icon"><Route size={18} /></span>
          <span><strong title={timeline.workspace.name}>{timeline.workspace.name}</strong><small title={timeline.workspace.rootPath}>{timeline.workspace.rootPath}</small></span>
        </div>
        <ProjectFlowActions workspace={timeline.workspace} active={active} onDismiss={onDismiss} />
      </header>

      {view !== 'graph' && <details className="machine-project-work">
        <summary>Current work {headline && <span>{getLongTextExcerpt(headline, 'plain')}</span>}</summary>
        <MainGoal goal={timeline.goal} sharingEnabled={timeline.sharingEnabled} />
        <div className="machine-prompt-root">
          <span><GitCommitHorizontal size={17} /></span>
          <div>
            <strong>{timeline.prompt ? 'Shared project prompt' : timeline.instructionId === null ? 'Observed task root' : 'Current prompt root'}</strong>
            {timeline.prompt ? <div className="machine-prompt-root__text">
              <LongText text={timeline.prompt.text} title="project prompt" truncated={timeline.prompt.isTruncated} compact />
            </div> : <p className="machine-prompt-root__text is-private">{timeline.sharingEnabled
              ? 'No shared prompt was captured for this task.' : 'Prompt sharing is off for this project.'}</p>}
          </div>
          <time dateTime={timeline.prompt?.occurredAtUtc ?? timeline.instructionAtUtc}>{formatClock(timeline.prompt?.occurredAtUtc ?? timeline.instructionAtUtc)}</time>
        </div>
      </details>}
      {lanes.length === 0 && <p className="machine-agent-empty">{selectedAgentId === null ? 'No recent agents remain in this flow.' : 'This agent is no longer in the recent flow.'}</p>}
      {view === 'graph' ? <AgentFlowGraph timeline={timeline} lanes={lanes} focused={focused} onOpenWall={onOpenWall}
        selectedAgentKey={selectedAgentId} onSelectAgent={onSelectAgent} /> : view === 'compact' ? <AgentFlowCompact lanes={lanes} workspaceId={timeline.workspace.workspaceId} openAgentId={selectedAgentId === null ? null : lanes[0]?.agent.agentId} onDismiss={onDismissAgent} /> : <div className="machine-agent-lanes">
        {lanes.map((lane) => (
          <AgentTimelineLane key={lane.agent.agentId} lane={lane} workspaceId={timeline.workspace.workspaceId} nowMs={nowMs} active={lane.active}
            onDismiss={() => onDismissAgent(lane.agent.agentId, lane.agent.updatedAtUtc)} />
        ))}
      </div>}
    </section>
  )
}

function ProjectFlowActions({
  workspace,
  active,
  onDismiss,
}: {
  workspace: WorkspaceOverview
  active: boolean
  onDismiss: () => void
}) {
  return (
    <div className="machine-project-flow__actions">
      {!active && (
        <button
          type="button"
          className="machine-project-flow__dismiss"
          onClick={onDismiss}
          title="Remove this completed project from Agent flow"
          aria-label={`Clear completed work for ${workspace.name}`}
        >
          <Check size={14} /> Done
        </button>
      )}
      <a href={`/?workspace=${encodeURIComponent(workspace.workspaceId)}`}>Open architecture</a>
    </div>
  )
}

function AgentTimelineLane({
  lane,
  workspaceId,
  nowMs,
  active,
  onDismiss,
}: {
  lane: MachineActivityLane
  workspaceId: string
  nowMs: number
  active: boolean
  onDismiss: () => void
}) {
  const { agent } = lane
  const phase = agent.phase ?? 'Working'
  const milestones = agentHistoryMilestones(lane)
  const [selectedMilestone, setSelectedMilestone] = useState<string | null>(null)
  const evidenceId = useId()
  const evidence = milestones.find((milestone) => milestone.id === selectedMilestone)
  const focusLabel = agentFocusLabel(agent)
  const focus = agent.summary ?? agent.lastObservedActivity
  return (
    <article className={`machine-agent-lane phase-${phase.toLowerCase()} ${active ? '' : 'is-complete'} ${agent.isSubagent ? 'is-subagent' : 'is-main-agent'}`}>
      <div className="machine-agent-lane__identity">
        <AgentAvatar phase={agent.phase} active={active} isSubagent={agent.isSubagent} configuration={agent.configuration ?? null} size={35} />
        <span>
          <strong>{agent.publicId ? <a href={`/activity?workspace=${encodeURIComponent(workspaceId)}&agent=${encodeURIComponent(agent.publicId)}`}>{agentDisplayName(agent)}</a> : agentDisplayName(agent)}</strong>
          <small>{active ? phase : agent.state === 'Completed' || lane.completionSummary ? 'Done' : 'Idle'} · {formatDuration(lane.durationMs)}</small>
          <AgentModelLabel configuration={agent.configuration} />
        </span>
      </div>
      {active || agent.state !== 'Completed' && !lane.completionSummary ? (
        <div className="machine-agent-lane__action">
          <small>{focusLabel}</small>
          {focus ? <LongText text={focus} title={focusLabel.toLowerCase()} compact /> : <p>No work detail was observed.</p>}
          {lane.prompt && <LongText text={lane.prompt.text} title="task prompt" truncated={lane.prompt.isTruncated} compact />}
        </div>
      ) : (
        <section className="machine-agent-lane__action machine-completion-summary" aria-label={`${agentDisplayName(agent)} completion summary`}>
          <div className="machine-completion-summary__body">
            <strong>Completed summary</strong>
            <AgentCompletionSummary lane={lane} />
          </div>
          <button type="button" className="machine-project-flow__dismiss" onClick={onDismiss} aria-label={`Dismiss ${agentDisplayName(agent)}`}><Check size={14} /> Done</button>
        </section>
      )}

      <div className="machine-agent-track" aria-label={`${agent.agentId} observed work timeline`}>
        <div className="machine-agent-track__line">
          <span
            className="machine-agent-track__progress"
            style={{ width: `${lane.durationPercent}%` }}
            aria-hidden="true"
          />
          {milestones.map((milestone, index) => (
            <button
              type="button"
              key={milestone.id}
              className={`machine-agent-milestone is-${milestone.kind.toLowerCase()} ${milestoneLabelRow(index, milestones.length)} ${index === 0 ? 'is-first' : ''} ${index === milestones.length - 1 ? 'is-last' : ''}`}
              style={{ left: `${milestone.positionPercent}%` }}
              aria-label={milestone.label}
              aria-expanded={selectedMilestone === milestone.id}
              aria-controls={evidenceId}
              onClick={() => setSelectedMilestone((current) => current === milestone.id ? null : milestone.id)}
            >
              <i />
              <b>{milestone.label}</b>
              <span className="machine-evidence-popover machine-agent-milestone__popover" role="tooltip">
                <strong><Info size={12} /> {milestone.detail === 'Agent-declared scope' || milestone.detail === 'Declared scope evidence' ? 'Declared work detail' : 'Observed work detail'}</strong>
                <span>{getLongTextExcerpt(milestone.detail, 'plain')}</span>
                <time>{formatClock(milestone.observedAtUtc)}</time>
              </span>
            </button>
          ))}
        </div>
        <time>{formatClock(active ? new Date(nowMs).toISOString() : lane.completionSummary?.occurredAtUtc ?? agent.updatedAtUtc)}</time>
      </div>

      <div id={evidenceId} className="machine-agent-evidence" hidden={!evidence}>
        {evidence && <>
          <div className="machine-agent-evidence__heading">
            <strong>{evidence.label}</strong>
            <time dateTime={evidence.observedAtUtc}>{formatClock(evidence.observedAtUtc)}</time>
          </div>
          <LongText text={evidence.detail} title="work detail" compact />
          {evidence.filePath && <code>{evidence.filePath}</code>}
        </>}
      </div>

      {agent.statisticsTaskId && !agent.isSubagent && <AgentStatisticsPanel title="Task statistics" workspaceId={workspaceId} taskId={agent.statisticsTaskId} />}
    </article>
  )
}

function appendWorkspaceIds(current: string[], additions: string[]): string[] {
  const known = new Set(current)
  const next = [...current]
  for (const workspaceId of additions) {
    if (known.has(workspaceId)) continue
    known.add(workspaceId)
    next.push(workspaceId)
  }
  return next
}

function readMachineActivityLayout(): MachineActivityLayout {
  try {
    return window.localStorage.getItem(machineActivityLayoutKey) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

function omitWorkspace<T>(current: Record<string, T>, workspaceId: string): Record<string, T> {
  if (!(workspaceId in current)) return current

  const next = { ...current }
  delete next[workspaceId]
  return next
}

function milestoneLabelRow(index: number, count: number): string {
  return index > 0 && index < count - 1 && index % 2 === 1
    ? 'label-row-1'
    : 'label-row-0'
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

function formatClock(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Unknown time'
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function readMachineActivityView(params: URLSearchParams): MachineActivityView {
  const requested = params.get('view')
  if (isMachineActivityView(requested)) return requested
  if (window.location.pathname === '/activity/flow2') return 'graph'
  if (params.has('agent')) return 'compact'
  try {
    const saved = window.localStorage.getItem(machineActivityViewKey)
    if (isMachineActivityView(saved)) return saved
  } catch { /* Optional preference. */ }
  return window.matchMedia?.('(max-width: 760px)').matches ? 'compact' : 'graph'
}

function isMachineActivityView(value: string | null): value is MachineActivityView {
  return value === 'compact' || value === 'timeline' || value === 'wall' || value === 'graph' || value === 'chats' || value === 'follow'
}
