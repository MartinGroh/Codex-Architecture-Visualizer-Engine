import { AgentCompletionSummary, MainGoal } from './AgentWorkContext'
import { AgentFlowGraph } from './AgentFlowGraph'
import { AgentFlowCompact } from './AgentFlowCompact'
import { AgentWall } from './AgentWall'
import { ActiveChats } from './ActiveChats'
import { agentDisplayName, agentFocusLabel } from './agentIdentity'
import { useEffect, useId, useMemo, useState } from 'react'
import {
  Activity,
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
} from 'lucide-react'
import { AgentAvatar } from './AgentAvatar'
import { AgentModelLabel } from './AgentModel'
import { AgentStatisticsPanel } from './AgentStatisticsPanel'
import { connectArchitectureFeed } from './api'
import { LongText } from './LongText'
import { getLongTextExcerpt } from './longTextPreview'
import { MachinePageFrame } from './MachinePageFrame'
import {
  buildMachineActivityTimelines,
  agentHistoryMilestones,
  observedTaskRoot,
  type MachineActivityLane,
  type MachineActivityProjectTimeline,
} from './machineActivityTimeline'
import type { LiveArchitectureSnapshot, WorkspaceOverview } from './types'
import { useWorkspaceOverview } from './useWorkspaceOverview'

const clockRefreshMs = 1_000
const machineActivityLayoutKey = 'cave.machine-activity.layout'
type MachineActivityLayout = 'grid' | 'list'
type MachineActivityView = 'timeline' | 'compact' | 'graph' | 'wall' | 'chats'
type WallSelection = { workspaceId: string; taskId: string }
const machineActivityViewKey = 'cave.machine-activity.view'

/** Shows the current work streams across every active machine workspace. */
export function MachineActivityPage() {
  const { workspaces, diagnostics, error, isLoading, refresh } = useWorkspaceOverview()
  const requestedWorkspaceId = new URLSearchParams(window.location.search).get('workspace')
  const requestedAgentId = new URLSearchParams(window.location.search).get('agent')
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
  const [dismissedAgents, setDismissedAgents] = useState<string[]>([])
  const [layout, setLayout] = useState<MachineActivityLayout>(readMachineActivityLayout)
  const [view, setView] = useState(readMachineActivityView)
  const [wallSelection, setWallSelection] = useState<WallSelection | null>(null)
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
  const visibleWorkspaceIds = visibleWorkspaceIdList.join('|')
  const visibleWorkspaces = useMemo(() => {
    const workspacesById = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace]))
    return visibleWorkspaceIdList.flatMap((workspaceId) => {
      const workspace = workspacesById.get(workspaceId)
      return workspace?.isAvailable === true ? [workspace] : []
    })
  }, [visibleWorkspaceIdList, workspaces])

  useEffect(() => {
    const workspaceIds = visibleWorkspaceIds.length === 0 ? [] : visibleWorkspaceIds.split('|')
    let disposed = false
    const disconnectors: Array<() => void> = []

    for (const workspaceId of workspaceIds) {
      void connectArchitectureFeed(
        (update) => {
          if (disposed) return
          setNowMs(Date.now())
          setUpdates((current) => ({ ...current, [workspaceId]: update }))
          setFeedErrors((current) => {
            if (!(workspaceId in current)) return current
            const next = { ...current }
            delete next[workspaceId]
            return next
          })
        },
        (reason) => {
          if (!disposed) setFeedErrors((current) => ({ ...current, [workspaceId]: reason.message }))
        },
        () => undefined,
        workspaceId,
      ).then((disconnect) => {
        if (disposed) disconnect()
        else disconnectors.push(disconnect)
      }).catch((reason: unknown) => {
        if (!disposed) setFeedErrors((current) => ({
          ...current,
          [workspaceId]: reason instanceof Error ? reason.message : 'Live activity is unavailable.',
        }))
      })
    }

    return () => {
      disposed = true
      for (const disconnect of disconnectors) disconnect()
    }
  }, [visibleWorkspaceIds])

  const sources = useMemo(() => visibleWorkspaces.flatMap((workspace) => {
    const latestUpdate = updates[workspace.workspaceId]
    return latestUpdate === undefined ? [] : [{ workspace, update: latestUpdate }]
  }), [updates, visibleWorkspaces])
  const hasTimelineSources = sources.length > 0
  useEffect(() => {
    if (!hasTimelineSources) return
    let interval: number | undefined
    const scheduleClock = () => {
      window.clearInterval(interval)
      if (document.hidden) return
      interval = window.setInterval(() => setNowMs(Date.now()), clockRefreshMs)
    }
    const updateVisibility = () => {
      if (!document.hidden) setNowMs(Date.now())
      scheduleClock()
    }
    scheduleClock()
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      document.removeEventListener('visibilitychange', updateVisibility)
      window.clearInterval(interval)
    }
  }, [hasTimelineSources])
  const timelines = useMemo(
    () => buildMachineActivityTimelines(sources, nowMs),
    [nowMs, sources],
  )
  const displayWorkspaces = visibleWorkspaces.filter((workspace) =>
    (requestedWorkspaceId === null || requestedWorkspaceId === workspace.workspaceId)
    && (workspace.activeAgentCount > 0 || timelines.some((item) => item.workspace.workspaceId === workspace.workspaceId)))
  const activeAgentCount = activeWorkspaces.reduce(
    (total, workspace) => total + workspace.activeAgentCount,
    0,
  )
  const activeSubagentCount = activeWorkspaces.reduce(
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

  const selectView = (nextView: MachineActivityView) => {
    setView(nextView)
    const url = new URL(window.location.href)
    url.pathname = '/activity'
    url.searchParams.set('view', nextView)
    window.history.replaceState(null, '', url)
    try { window.localStorage.setItem(machineActivityViewKey, nextView) } catch { /* Optional preference. */ }
  }

  const switchToWall = (selection: WallSelection | null) => {
    setWallSelection(selection)
    selectView('wall')
  }
  const wallChoices = view === 'wall' ? timelines.flatMap((timeline) =>
    requestedWorkspaceId !== null && requestedWorkspaceId !== timeline.workspace.workspaceId ? []
      : timeline.lanes.filter(({ agent }) => !agent.isSubagent && agent.hasObservedActivity && agent.publicId)
      .map((root) => ({
        key: timeline.workspace.workspaceId + ':' + root.agent.publicId,
        workspaceId: timeline.workspace.workspaceId,
        taskId: root.agent.publicId!,
        root,
        timeline,
      }))) : []
  const selectedWall = wallSelection
    ? wallChoices.find((choice) => choice.workspaceId === wallSelection.workspaceId && choice.taskId === wallSelection.taskId)
    : wallChoices.length === 1 ? wallChoices[0] : undefined
  if (!wallSelection && selectedWall) {
    setWallSelection({ workspaceId: selectedWall.workspaceId, taskId: selectedWall.taskId })
  }
  const wallLanes = selectedWall?.timeline.lanes.filter((lane) =>
    observedTaskRoot(selectedWall.timeline.lanes, lane.agent.agentId)?.agent.publicId === selectedWall.taskId) ?? []
  const focusedCanvas = view === 'chats' || view === 'wall' || view === 'graph' && displayWorkspaces.length === 1
  return (
    <MachinePageFrame className={`machine-activity-page${focusedCanvas ? ' machine-activity-page--focused' : ''}${view === 'chats' ? ' machine-activity-page--chats' : ''}`}>
      <section className="dashboard-content machine-activity-content">
        <div className="machine-activity-overview">
          <div className="machine-activity-heading">
            <h1>Agent flow</h1>
            <div className="machine-activity-heading__actions">
              <label className="machine-activity-project-select">
                <select aria-label="Project" value={requestedWorkspaceId ?? ''} onChange={(event) => {
                  const params = new URLSearchParams({ view })
                  if (event.target.value) params.set('workspace', event.target.value)
                  window.location.href = '/activity?' + params.toString()
                }}>
                  <option value="">All active projects</option>
                  {workspaces.filter((workspace) => workspace.isAvailable).map((workspace) =>
                    <option key={workspace.workspaceId} value={workspace.workspaceId}>{workspace.name}</option>)}
                </select>
              </label>
              <div className="machine-activity-layout-toggle" role="group" aria-label="Agent flow view">
                <button type="button" aria-pressed={view === 'graph'} className={view === 'graph' ? 'is-active' : ''} onClick={() => selectView('graph')}><Route size={14} /> Graph</button>
                <button type="button" aria-pressed={view === 'wall'} className={view === 'wall' ? 'is-active' : ''} onClick={() => switchToWall(null)}><LayoutGrid size={14} /> Wall</button>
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
                <RefreshCw size={15} className={isLoading ? 'is-spinning' : ''} /> Refresh
              </button>
            </div>
          </div>

          <div className="machine-activity-overview__status">
            <section className="machine-activity-summary" aria-label="Active agent summary">
              <span><Bot size={14} /><b>{activeAgentCount}</b><small>{activeAgentCount === 1 ? 'active agent' : 'active agents'}</small></span>
              <span><Activity size={14} /><b>{activeWorkspaces.length}</b><small>{activeWorkspaces.length === 1 ? 'project' : 'projects'}</small></span>
              {activeSubagentCount > 0 && <span><Route size={14} /><b>{activeSubagentCount}</b><small>{activeSubagentCount === 1 ? 'subagent' : 'subagents'}</small></span>}
            </section>
            <a className="machine-activity-back" href="/activity/light">Agent Flow Light</a>
          </div>
        </div>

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

        {view === 'chats' ? (
          sources.length > 0 || activeAgentCount > 0
            ? <ActiveChats sources={sources.filter(({ workspace }) => requestedWorkspaceId === null || requestedWorkspaceId === workspace.workspaceId)}
                nowMs={nowMs} />
            : isLoading ? <p role="status">Finding active Codex chats…</p> : <ActivityCaptureEmpty canCheck={error === null} />
        ) : view === 'wall' ? <div className="machine-agent-wall">
          {wallChoices.length > 0 && (wallChoices.length > 1 || !selectedWall) && <label className="machine-activity-project-select">
            <span>Task</span>
            <select value={selectedWall?.key ?? ''} onChange={(event) => {
              const selected = wallChoices.find((choice) => choice.key === event.target.value)
              setWallSelection(selected ? { workspaceId: selected.workspaceId, taskId: selected.taskId } : null)
            }}>
              <option value="">Choose a task</option>
              {wallChoices.map(({ key, root, timeline }) => <option key={key} value={key}>
                {timeline.workspace.name} · {formatClock(root.agent.startedAtUtc)} {root.agent.summary ? '· ' + root.agent.summary.slice(0, 80) : ''}
              </option>)}
            </select>
          </label>}
          {selectedWall ? <AgentWall key={selectedWall.key} workspaceId={selectedWall.workspaceId}
            taskId={selectedWall.taskId} lanes={wallLanes} sharingEnabled={selectedWall.timeline.sharingEnabled}
            onBack={() => selectView('graph')} />
            : wallChoices.length === 0 && activeAgentCount === 0 && !isLoading && error === null
              && displayWorkspaces.length === 0 ? <ActivityCaptureEmpty />
            : <p role="status">{wallChoices.length === 0
              ? isLoading || displayWorkspaces.length > 0 && timelines.length === 0
                ? 'Finding recent Codex tasks…' : 'No recent Codex tasks are available.'
              : 'Choose a task to follow its agents.'}</p>}
        </div> : isLoading && workspaces.length === 0 ? (
          <div className="dashboard-empty"><span className="loading-orbit"><Route size={22} /></span>Reading active work…</div>
        ) : displayWorkspaces.length === 0 ? (
          <ActivityCaptureEmpty canCheck={error === null} />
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
                  onOpenWall={(taskId) => switchToWall({ workspaceId: workspace.workspaceId, taskId })}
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

const captureMessages = {
  Checking: ['No live activity yet', 'Checking whether Codex can send activity to CAVE.'],
  Trusted: ['No live activity yet', 'CAVE hooks are trusted. Start work in an initialized Codex project to see it here.'],
  ReviewRequired: ['CAVE hooks need your review', 'Open /hooks in the Codex CLI and trust the current CAVE definitions. Then start work in your project.'],
  Disabled: ['Some CAVE hooks are disabled', 'Open /hooks in the Codex CLI to review and enable the CAVE hooks.'],
  Missing: ['Codex did not find CAVE hooks', 'Check that the CAVE plugin is enabled in the Codex installation this viewer uses.'],
  Unavailable: ['Could not check CAVE hooks', 'Check /hooks in the Codex CLI to see whether CAVE can capture activity.'],
  Demo: ['No demo activity yet', 'Choose a project to see its demo activity.'],
} as const

function ActivityCaptureEmpty({ canCheck = true }: { canCheck?: boolean }) {
  const [status, setStatus] = useState<keyof typeof captureMessages>('Checking')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!canCheck) return
    const request = new AbortController()
    void fetch('/api/activity/capture', { signal: request.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Hook check failed')
        const result = await response.json() as { status?: string }
        if (!Object.hasOwn(captureMessages, result.status ?? '')) throw new Error('Invalid hook status')
        if (!request.signal.aborted) setStatus(result.status as keyof typeof captureMessages)
      })
      .catch(() => {
        if (!request.signal.aborted) setStatus('Unavailable')
      })
    return () => request.abort()
  }, [attempt, canCheck])

  const [title, detail] = canCheck ? captureMessages[status]
    : ['Live activity is unavailable', 'Refresh Agent Flow to try again.']
  const needsAttention = status === 'ReviewRequired' || status === 'Disabled' || status === 'Missing'
  return <div className="dashboard-empty machine-activity-empty">
    {needsAttention ? <CircleAlert size={26} aria-hidden="true" /> : <Clock3 size={26} aria-hidden="true" />}
    <div className="machine-activity-capture-status" role="status"><strong>{title}</strong><span>{detail}</span></div>
    <div className="machine-activity-capture-actions">
      {canCheck && status !== 'Demo' && <button type="button" disabled={status === 'Checking'} onClick={() => {
        setStatus('Checking')
        setAttempt((previous) => previous + 1)
      }}>Check hooks</button>}
      <a href="/">Open project overview</a>
    </div>
  </div>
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
            </div> : <p className="machine-prompt-root__text is-private">Prompt text is not shared. Enable public conversation sharing for this workspace to show it.</p>}
          </div>
          <time dateTime={timeline.prompt?.occurredAtUtc ?? timeline.instructionAtUtc}>{formatClock(timeline.prompt?.occurredAtUtc ?? timeline.instructionAtUtc)}</time>
        </div>
      </details>}
      {lanes.length === 0 && <p className="machine-agent-empty">{selectedAgentId === null ? 'No recent agents remain in this flow.' : 'This agent is no longer in the recent flow.'}</p>}
      {view === 'graph' ? <AgentFlowGraph timeline={timeline} lanes={lanes} focused={focused} onOpenWall={onOpenWall} /> : view === 'compact' ? <AgentFlowCompact lanes={lanes} workspaceId={timeline.workspace.workspaceId} openAgentId={selectedAgentId === null ? null : lanes[0]?.agent.agentId} onDismiss={onDismissAgent} /> : <div className="machine-agent-lanes">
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
          <small>{active ? phase : 'Done'} · {formatDuration(lane.durationMs)}</small>
          <AgentModelLabel configuration={agent.configuration} />
        </span>
      </div>
      {active ? (
        <div className="machine-agent-lane__action">
          <small>{focusLabel}</small>
          {focus ? <LongText text={focus} title={focusLabel.toLowerCase()} compact /> : <p>No work detail was observed.</p>}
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

function readMachineActivityView(): MachineActivityView {
  const params = new URLSearchParams(window.location.search)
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
  return value === 'compact' || value === 'timeline' || value === 'wall' || value === 'graph' || value === 'chats'
}
