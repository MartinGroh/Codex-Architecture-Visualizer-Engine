import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { ArrowLeft, Maximize2, Minimize2 } from 'lucide-react'
import { AgentAvatar } from './AgentAvatar'
import { UnavailableDetail } from './ActivityDetailStatus'
import { AgentChatFeed } from './AgentChatFeed'
import { AgentModelLabel } from './AgentModel'
import { useAgentChat, type AgentChatAgent } from './agentChat'
import { agentDisplayName, agentRoleLabel, agentRootId } from './agentIdentity'
import { agentModelFamily } from './agentModelPresentation'
import type { MachineActivityLane } from './machineActivityTimeline'
import type { AgentFlowLightAgent } from './types'
import './AgentWall.css'

interface AgentWallProps {
  workspaceId: string
  taskId: string
  lanes: MachineActivityLane[]
  sharingEnabled: boolean | null
  onBack: () => void
  backLabel?: string
  onClear?: () => void
  preferredSubagentId?: string | null
  rememberedParticipantId?: string | null
  onSelectParticipant?: (id: string) => void
  lightAgents?: readonly AgentFlowLightAgent[]
  lightUnavailable?: boolean
  lightLimited?: boolean
}

interface WallAgent {
  id: string
  name: string
  startedAtUtc: string | null
  lane?: MachineActivityLane
  light?: AgentFlowLightAgent
  chat?: AgentChatAgent
}

/** Displays one task's verified root and descendants with a single shared request loop. */
export function AgentWall(props: AgentWallProps) {
  return <TaskAgentWall key={JSON.stringify([props.workspaceId, props.taskId, props.preferredSubagentId])} {...props} />
}

function TaskAgentWall({ workspaceId, taskId, lanes, sharingEnabled, onBack, backLabel = 'Back to flow', onClear, preferredSubagentId, rememberedParticipantId, onSelectParticipant,
  lightAgents, lightUnavailable, lightLimited }: AgentWallProps) {
  const chat = useAgentChat(workspaceId, taskId, sharingEnabled, { mode: 'revalidate' })
  const agents = useMemo(() => {
    const entries = new Map<string, WallAgent>()
    for (const lane of lanes) {
      const id = lane.agent.publicId ?? lane.agent.agentId
      entries.set(id, { id, lane, name: agentDisplayName(lane.agent), startedAtUtc: lane.agent.startedAtUtc })
    }
    const observed = new Map(lightAgents?.filter((agent) => agent.evidence === 'Observed').map((agent) => [agent.agentId, agent]))
    for (const agent of observed.values()) {
      if (agentRootId(agent.agentId, (id) => observed.get(id)) !== taskId) continue
      entries.set(agent.agentId, { id: agent.agentId, light: agent, name: agentDisplayName(agent), startedAtUtc: agent.startedAtUtc })
    }
    const chatParents = new Map(chat.agents.map(({ id, parentId }) => [id, { isSubagent: parentId != null, parentAgentId: parentId }]))
    for (const agent of chat.agents) {
      if (agentRootId(agent.id, (id) => chatParents.get(id)) !== taskId) continue
      const existing = entries.get(agent.id)
      entries.set(agent.id, existing ? { ...existing, chat: agent } : {
        id: agent.id, name: agent.displayName, startedAtUtc: agent.startedAtUtc, chat: agent,
      })
    }
    return [...entries.values()].sort((left, right) => {
      if (left.id === taskId) return -1
      if (right.id === taskId) return 1
      return startTime(left) - startTime(right) || left.id.localeCompare(right.id)
    })
  }, [chat.agents, lanes, lightAgents, taskId])

  const [order, setOrder] = useState<string[]>([])
  const [localSelection, setLocalSelection] = useState<{ id: string; activityOnly: boolean } | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [enabling, setEnabling] = useState(false)
  const [sharingError, setSharingError] = useState<string | null>(null)
  const [wall, setWall] = useState<HTMLElement | null>(null)
  const [compact, setCompact] = useState(false)
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set())
  const visit = useCallback((id: string) => setVisited((current) => current.has(id) ? current : new Set([...current, id])), [])

  useLayoutEffect(() => {
    const toolbar = wall?.querySelector('.agent-wall__toolbar')
    if (!wall || !toolbar || typeof ResizeObserver === 'undefined') return
    // The same CSS size and pointer queries drive the layout and which transcripts mount.
    const measure = () => setCompact(getComputedStyle(toolbar).getPropertyValue('--agent-wall-compact').trim() === '1')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wall)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [wall])

  const known = new Set(order)
  const added = agents.map(({ id }) => id).filter((id) => !known.has(id) && id !== taskId)
  if (added.length > 0) setOrder([...order, ...added])

  const byId = new Map(agents.map((agent) => [agent.id, agent]))
  const byObservedId = new Map(agents.flatMap((agent) => agent.lane ? [[agent.lane.agent.agentId, agent] as const] : []))
  const visibleAgents = [...new Set([taskId, ...order, ...byId.keys()])].flatMap((id) => {
    const agent = byId.get(id)
    return agent ? [agent] : []
  })
  const shared = chat.sharing === 'Shared' || chat.sharing === 'Legacy'
  // A restored child needs confirmed sharing. A new pick can still inspect observed activity in this visit.
  const selectable = (id: string | null | undefined): id is string => Boolean(id && byId.has(id)
    && (id === taskId || shared || localSelection?.id === id && localSelection.activityOnly))
  const expanded = selectable(expandedId) ? expandedId : null
  const verifiedSubagent = shared && preferredSubagentId !== taskId && preferredSubagentId
    && byId.get(preferredSubagentId)?.chat?.parentId === taskId ? preferredSubagentId : null
  const explicit = rememberedParticipantId === undefined ? localSelection?.id : rememberedParticipantId
  const selected = expanded ?? (selectable(explicit) ? explicit : verifiedSubagent ?? visibleAgents[0]?.id)
  useLayoutEffect(() => {
    if (selected) visit(selected)
  }, [selected, visit])
  const selectParticipant = (id: string) => {
    setLocalSelection({ id, activityOnly: !shared })
    onSelectParticipant?.(id)
  }
  const roles = visibleAgents.map(({ id, lane, light }) => {
    const observed = lane?.agent ?? light
    return observed ? agentRoleLabel(observed) : id === taskId ? 'Main agent' : 'Subagent'
  })
  const labels = visibleAgents.map(({ name }, i) => name === roles[i] ? name : `${name} · ${roles[i]}`)
  const paneLabels = labels.map((label, i) => labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label} · ${i + 1}`)

  const enableSharing = async () => {
    setEnabling(true)
    setSharingError(null)
    try {
      await chat.enableSharing()
    } catch {
      setSharingError('Could not enable live agent chats.')
    } finally {
      setEnabling(false)
    }
  }

  const notice = chat.sourceMode === 'Demo' ? 'Demo'
    : chat.sharing === 'Private' ? 'Conversation sharing is off.'
    : chat.sharing === 'Legacy' ? 'Showing previously shared messages.'
    : chat.status === 'Partial' ? 'Some agent conversations are unavailable.'
    : null

  if (chat.missing && onClear) return <UnavailableDetail kind="chat" pending={false} onClear={onClear} />

  return <section ref={setWall} className="agent-wall" aria-label="Agent wall" data-compact={compact}>
    <div className="agent-wall__toolbar">
      <button type="button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> {backLabel}</button>
      {visibleAgents.length > 0 && <select
        className="agent-wall__agent-selector"
        aria-label="Agent conversation"
        value={selected}
        onChange={(event) => { setExpandedId(null); selectParticipant(event.currentTarget.value) }}
      >
        {visibleAgents.map((agent, index) => <option key={agent.id} value={agent.id}>
          {paneLabels[index]}
        </option>)}
      </select>}
      {notice && <span className="agent-wall__notice">{notice}</span>}
      {lightUnavailable && <span className="agent-wall__notice" role="status">Live agent activity is unavailable.</span>}
      {lightLimited && <span className="agent-wall__notice" role="status">Some active work in this project is outside this view.</span>}
      {chat.sourceMode !== 'Demo' && (chat.sharing === 'Legacy' || chat.sharing === 'Private') && <button
        type="button"
        className="agent-wall__enable"
        disabled={enabling}
        onClick={() => void enableSharing()}
      >Enable live agent chats</button>}
      {sharingError && <span className="agent-wall__error" role="alert">{sharingError}</span>}
    </div>

    {visibleAgents.length === 0 ? <p className="agent-wall__empty" role="status">{chat.status === 'Loading'
      ? 'Loading the selected task…'
      : chat.status === 'Reconnecting' ? 'Reconnecting to the conversation feed…'
      : chat.status === 'Unavailable' ? 'The selected task is unavailable.'
      : 'No agents are available for this task.'}</p>
      : <div className="agent-wall__panes" data-expanded={expanded !== null}>
        {visibleAgents.map((agent, index) => {
          if (compact && agent.id !== selected && !visited.has(agent.id)) return null
          const isExpanded = expanded === agent.id
          const isMain = agent.id === taskId
          const evidence = agent.lane?.agent ?? agent.light
          const parentId = agent.chat?.parentId ?? evidence?.parentAgentId
          const parent = !isMain && parentId && parentId !== agent.id
            ? byId.get(parentId) ?? byObservedId.get(parentId) : undefined
          const phase = evidence?.phase ?? null
          const active = agent.lane?.active ?? agent.light?.state === 'Active'
          const configuration = evidence?.configuration
          const heading = paneLabels[index] === labels[index] ? agent.name : `${agent.name} · ${index + 1}`
          const operation = evidence ? active ? phase ?? 'Working' : evidence.state : null
          const lastAction = agent.light?.lastObservedActivity
          return <article
            className="agent-wall__pane"
            aria-label={paneLabels[index]}
            key={agent.id}
            hidden={expanded !== null && !isExpanded}
            data-phone-selected={selected === agent.id}
            onPointerDownCapture={compact ? undefined : () => visit(agent.id)}
            onWheelCapture={compact ? undefined : () => visit(agent.id)}
            onFocusCapture={compact ? undefined : () => visit(agent.id)}
            onKeyDown={(event) => {
              const dialogOpen = event.target instanceof Element && event.target.closest('dialog[open]')
              if (event.key === 'Escape' && isExpanded && !event.defaultPrevented && !dialogOpen) {
                event.stopPropagation()
                setExpandedId(null)
              }
            }}
          >
            <header className={`agent-wall__pane-heading model-family-${agentModelFamily(configuration?.model)}`}>
              <AgentAvatar phase={phase} active={active} isSubagent={!isMain} size={32} configuration={configuration} />
              <div className="agent-wall__identity">
                <h3 title={heading}>{heading}</h3>
                <span>{[roles[index] === agent.name ? null : roles[index], operation].filter(Boolean).join(' · ')}</span>
                {parent && <span>Parent · {parent.name}</span>}
                {lastAction && <span className="agent-wall__last-action">
                  Last observed action · {lastAction}
                </span>}
                {!isMain && !evidence && <span>Agent activity is unavailable.</span>}
              </div>
              {configuration && <AgentModelLabel configuration={configuration} />}
              <button
                className="agent-wall__expand"
                type="button"
                aria-label={(isExpanded ? 'Restore wall from ' : 'Expand ') + paneLabels[index]}
                title={isExpanded ? 'Restore wall' : 'Expand pane'}
                aria-pressed={isExpanded}
                onClick={() => {
                  selectParticipant(agent.id)
                  setExpandedId(isExpanded ? null : agent.id)
                }}
              >{isExpanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}</button>
            </header>
            <AgentChatFeed lane={agent.lane} agent={agent.chat} chat={chat} compactSelected={compact ? selected === agent.id : undefined} />
          </article>
        })}
      </div>}
  </section>
}

function startTime(agent: WallAgent) {
  const time = Date.parse(agent.startedAtUtc ?? '')
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER
}
