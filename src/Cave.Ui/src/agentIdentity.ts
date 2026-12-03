import type { AgentActivity } from './types'

/** Makes a native Codex link only when the identity is a complete thread UUID. */
export function nativeCodexChatHref(agentId: string): string | undefined {
  const threadId = agentId.replace(/^session:/, '')
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(threadId) ? 'codex://threads/' + threadId : undefined
}

/** All views consume the application-owned name; unenriched evidence uses its role label. */
export function agentDisplayName(agent: Pick<AgentActivity, 'isSubagent' | 'displayName'>): string {
  return agent.displayName ?? (agent.isSubagent ? 'Subagent' : 'Main agent')
}

export function agentRoleLabel(agent: Pick<AgentActivity, 'agentType' | 'isSubagent'>): string {
  return agent.agentType.trim() || (agent.isSubagent ? 'Subagent' : 'Main agent')
}

/** Uses an exact chat's role label when it is more specific than the generic main-agent label. */
export function agentChatName(agent: Pick<AgentActivity, 'agentType' | 'isSubagent' | 'displayName'>): string {
  const role = agent.agentType.trim()
  return isGenericAgentChatName(role) ? agentDisplayName(agent) : role
}

export function isGenericAgentChatName(name: string): boolean {
  return /^(agent|main( agent)?|codex)?$/i.test(name.trim())
}

export function shortChatName(taskId: string, peers: readonly string[] = []): string {
  return 'Chat ' + distinguishingId(taskId, peers)
}

/** Adds just enough of the exact opaque ID to distinguish matching prefixes. */
export function distinguishingId(id: string, peers: readonly string[]): string {
  const prefix = id.slice(0, 8)
  const collisions = peers.filter((peer) => peer !== id && peer.startsWith(prefix))
  if (!collisions.length) return prefix
  for (let width = 4; width < id.length - prefix.length; width += 1) {
    const suffix = id.slice(-width)
    if (collisions.every((peer) => !peer.endsWith(suffix))) return `${prefix}…${suffix}`
  }
  return id
}

/** Follows only the supplied parent evidence to a root, rejecting missing and cyclic paths. */
export function agentRootId(agentId: string, findAgent: (id: string) => Pick<AgentActivity, 'isSubagent' | 'parentAgentId'> | undefined): string | undefined {
  const seen = new Set<string>()
  let currentId = agentId
  while (!seen.has(currentId)) {
    const agent = findAgent(currentId)
    if (!agent) return undefined
    if (!agent.isSubagent) return agent.parentAgentId ? undefined : currentId
    if (!agent.parentAgentId) return undefined
    seen.add(currentId)
    currentId = agent.parentAgentId
  }
  return undefined
}

/** A declared focus is intent; an observed tool summary is an action, not a subgoal. */
export function agentFocusLabel(agent: AgentActivity): string {
  return agent.summaryEvidence === 'Declared'
    ? 'Current focus / subgoal'
    : agent.summaryEvidence === 'Observed' ? 'Observed action' : 'Work summary'
}
