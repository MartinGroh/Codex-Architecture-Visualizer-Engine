import { useCallback, useState } from 'react'
import { ChatPane } from './ChatPane'
import { agentDisplayName } from './agentIdentity'
import type { MachineActivitySource } from './machineActivityTimeline'
import type { AgentActivity } from './types'
import './ActiveChats.css'

const recentlyCompletedMs = 10 * 60_000

interface ChatEntry {
  agent: AgentActivity
  source: MachineActivitySource
  active: boolean
}

/** Keeps observed chats in stable slots through their final reply. */
export function ActiveChats({ sources, nowMs }: { sources: MachineActivitySource[]; nowMs: number }) {
  const [order, setOrder] = useState<string[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const toggleExpanded = useCallback((id: string) => setExpandedId((current) => current === id ? null : id), [])
  const byId = new Map<string, ChatEntry>()
  for (const source of sources) {
    const snapshot = source.update.snapshot
    for (const agent of snapshot.activity.agents) {
      const id = agent.publicId
      if (!id || agent.isSubagent || !agent.hasObservedActivity) continue
      const active = agent.state === 'Active' && source.workspace.activeAgentCount > 0
      if (!active && Date.parse(agent.updatedAtUtc) < nowMs - recentlyCompletedMs) continue
      const previous = byId.get(id)
      if (!previous || (!previous.source.update.snapshot.conversation.sharingEnabled && snapshot.conversation.sharingEnabled)) {
        byId.set(id, { agent, source, active: active || previous?.active === true })
      } else if (active) {
        previous.active = true
      }
    }
  }
  const known = new Set(order)
  const added = [...byId].filter(([id, entry]) => entry.active && !known.has(id)).map(([id]) => id)
  const visible = [...order, ...added].filter((id) => byId.has(id))
  if (added.length || visible.length !== order.length) setOrder(visible)
  const expanded = expandedId && visible.includes(expandedId) ? expandedId : null
  return visible.length === 0 ? <p className="active-chats__empty" role="status">
    Waiting for an active Codex chat in the selected projects.
  </p> : <section className="active-chats" aria-label="Active Codex chats" data-expanded={expanded !== null}>
    {visible.map((id) => {
      const { agent, source, active } = byId.get(id)!
      const { workspace } = source
      const conversation = source.update.snapshot.conversation
      const name = agentDisplayName(agent)
      const sessionId = agent.agentId.replace(/^session:/, '')
      const title = name === 'Main agent' ? workspace.name : workspace.name + ' · ' + name
      return <ChatPane key={workspace.workspaceId + ':' + id}
        taskId={id} sessionId={sessionId} workspaceId={workspace.workspaceId}
        title={title} startedAtUtc={agent.startedAtUtc} active={active} sharingEnabled={conversation.sharingEnabled}
        deliveries={conversation.control.deliveries} expanded={expanded === id}
        hidden={expanded !== null && expanded !== id}
        onExpand={toggleExpanded} />
    })}
  </section>
}
