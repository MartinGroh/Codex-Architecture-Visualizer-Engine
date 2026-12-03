import { sharedGoal } from './goalPresentation'
import { agentRootId } from './agentIdentity'
import type {
  CodexGoalSnapshot,
  AgentActivity,
  AgentActivityPhase,
  AgentInstructionMarker,
  ConversationMessage,
  LiveArchitectureSnapshot,
  WorkspaceOverview,
} from './types'

export interface MachineActivitySource {
  workspace: WorkspaceOverview
  update: LiveArchitectureSnapshot
}

export interface MachineActivityMilestone {
  id: string
  label: string
  detail: string
  filePath?: string
  observedAtUtc: string
  positionPercent: number
  kind: 'Start' | 'Architecture' | 'Edit' | 'Phase' | 'Complete'
}

export interface MachineActivityLane {
  agent: AgentActivity
  active: boolean
  durationMs: number
  durationPercent: number
  milestones: MachineActivityMilestone[]
  completionSummary: MachineActivityNarrative | null
  prompt?: MachineActivityNarrative | null
}

export interface MachineActivityNarrative {
  text: string
  occurredAtUtc: string
  isTruncated: boolean
}

export interface MachineActivityProjectTimeline {
  workspace: WorkspaceOverview
  instructionId: string | null
  instructionAtUtc: string
  prompt: MachineActivityNarrative | null
  goal: CodexGoalSnapshot | null
  sharingEnabled: boolean
  lanes: MachineActivityLane[]
}

/** Returns the hook-observed main task owning this agent, when every parent is present. */
export function observedTaskRoot(lanes: MachineActivityLane[], agentId: string): MachineActivityLane | undefined {
  const agents = new Map(lanes.map((lane) => [lane.agent.agentId, lane]))
  const rootId = agentRootId(agentId, (id) => agents.get(id)?.agent)
  const lane = rootId ? agents.get(rootId) : undefined
  return lane?.agent.hasObservedActivity && lane.agent.publicId ? lane : undefined
}

/** Both flow presentations use the same terminal milestone projection. */
export function visibleLaneMilestones(lane: MachineActivityLane, active: boolean): MachineActivityMilestone[] {
  if (active || lane.agent.state !== 'Completed') return lane.milestones
  return [
    ...lane.milestones.filter((milestone) => milestone.kind !== 'Phase'),
    { id: `complete:${lane.agent.agentId}`, label: 'Complete', detail: lane.completionSummary?.text ?? lane.agent.lastObservedActivity ?? lane.agent.summary ?? 'No work detail was observed',
      observedAtUtc: lane.agent.updatedAtUtc, positionPercent: 100, kind: 'Complete' },
  ]
}

/** Shared final replies belong to the conversation. Activity uses only lifecycle and work evidence. */
export function agentHistoryMilestones(lane: MachineActivityLane): MachineActivityMilestone[] {
  return visibleLaneMilestones({ ...lane, completionSummary: null }, lane.active)
}

/** Builds comparable evidence-only timelines, retaining finished work for at most ten minutes. */
export function buildMachineActivityTimelines(
  sources: MachineActivitySource[],
  nowMs: number,
): MachineActivityProjectTimeline[] {
  const visible = sources.map(({ workspace, update }) => {
    const { activity, conversation, graph } = update.snapshot
    const agents = orderAgentTree(activity.agents.filter((agent) => isVisibleAgent(agent, workspace, nowMs)))
    const byId = new Map(agents.map((agent) => [agent.agentId, agent]))
    const roots = agents.filter((agent) => !agent.isSubagent)
    const rows = agents.map((agent) => {
      const root = activityRoot(agent, byId)
      const instruction = instructionFor(root, activity.latestInstruction)
      const startedAtMs = Math.max(Date.parse(agent.startedAtUtc), instruction ? Date.parse(instruction.observedAtUtc) : 0)
      const active = agent.state === 'Active' && workspace.activeAgentCount > 0
      const endAtMs = active ? nowMs : Date.parse(agent.updatedAtUtc)
      return { agent, instruction, active, startedAtMs, durationMs: Math.max(0, endAtMs - startedAtMs) }
    })
    return { workspace, update, activity, conversation, graph, roots, rows }
  })
  const maxDurationMs = Math.max(1, ...visible.flatMap(({ rows }) => rows.map(({ durationMs }) => durationMs)))

  return visible.map(({ workspace, update, conversation, graph, roots, rows, activity }) => {
    const agents = rows.map(({ agent }) => agent)
    const projectInstruction = roots.length === 1 ? instructionFor(roots[0], activity.latestInstruction) : null
    const messages = conversation.sharingEnabled ? conversation.messages : []
    const nodeNames = new Map(graph.nodes.map((node) => [node.id, node.name]))
    const earliestStart = agents.reduce(
      (earliest, agent) => Date.parse(agent.startedAtUtc) < Date.parse(earliest)
        ? agent.startedAtUtc
        : earliest,
      agents[0]?.startedAtUtc ?? update.observedAtUtc,
    )

    return {
      workspace,
      goal: roots.length === 1 && roots[0].agentId === `session:${conversation.control.sessionId}` ? sharedGoal(conversation) : null,
      sharingEnabled: conversation.sharingEnabled,
      instructionId: projectInstruction?.id ?? null,
      instructionAtUtc: projectInstruction?.observedAtUtc ?? earliestStart,
      prompt: findPrompt(messages, projectInstruction),
      lanes: rows.map(({ agent, instruction, active, startedAtMs, durationMs }) => {
        const agentStartedAtMs = Date.parse(agent.startedAtUtc)
        const architectureSteps = activity.nodes
          .filter((node) => node.agentId === agent.agentId)
          .map((node) => ({
            id: `node:${node.nodeId}:${node.updatedAtUtc}`,
            label: nodeNames.get(node.nodeId) ?? 'Architecture scope',
            detail: node.evidence === 'Observed' ? 'Observed architecture work' : 'Agent-declared scope',
            observedAtUtc: node.updatedAtUtc,
            kind: 'Architecture' as const,
          }))
        const editSteps = activity.recentEdits
          .filter((edit) => edit.agentId === agent.agentId)
          .map((edit) => ({
            id: `edit:${edit.filePath}:${edit.observedAtUtc}`,
            label: fileName(edit.filePath),
            detail: 'Observed edit',
            filePath: edit.filePath,
            observedAtUtc: edit.observedAtUtc,
            kind: 'Edit' as const,
          }))
        const middleSteps = deduplicateSteps([...architectureSteps, ...editSteps])
          .sort((left, right) => Date.parse(left.observedAtUtc) - Date.parse(right.observedAtUtc))
          .slice(-3)
        const rawSteps = [
          {
            id: `start:${agent.agentId}`,
            label: agentStartedAtMs < startedAtMs
              ? 'Continued into prompt'
              : agent.isSubagent ? 'Subagent started' : 'Main agent started',
            detail: agentStartedAtMs < startedAtMs
              ? 'Agent was already active when this instruction arrived'
              : agent.hasObservedActivity ? 'Observed lifecycle evidence' : 'Declared scope evidence',
            observedAtUtc: new Date(startedAtMs).toISOString(),
            kind: 'Start' as const,
          },
          ...middleSteps,
          {
            id: `phase:${agent.agentId}:${agent.phase ?? 'Working'}`,
            label: phaseLabel(agent.phase),
            detail: agent.summary ?? 'Current observed phase',
            observedAtUtc: agent.updatedAtUtc,
            kind: 'Phase' as const,
          },
        ]

        const milestones = spreadMilestones(rawSteps.map((step) => ({
          ...step,
          positionPercent: step.kind === 'Start'
            ? 0
            : step.kind === 'Phase'
              ? 100
              : durationMs === 0
                ? 50
                : clamp((Date.parse(step.observedAtUtc) - startedAtMs) / durationMs * 100, 8, 92),
        })))

        return {
          agent,
          active,
          durationMs,
          durationPercent: clamp(durationMs / maxDurationMs * 100, 18, 100),
          milestones,
          prompt: !agent.isSubagent && roots.length > 1 ? findPrompt(messages, instruction) : null,
          completionSummary: active ? null : findCompletionSummary(messages, instruction, agent),
        }
      }),
    }
  }).filter((project) => project.lanes.length > 0)
}

function activityRoot(agent: AgentActivity, byId: Map<string, AgentActivity>): AgentActivity | undefined {
  const rootId = agentRootId(agent.agentId, (id) => byId.get(id))
  const root = rootId ? byId.get(rootId) : undefined
  return root?.hasObservedActivity ? root : undefined
}

function instructionFor(root: AgentActivity | undefined, workspaceLatest: AgentInstructionMarker | null) {
  // Older snapshots have only a workspace prompt. It is usable only when it names this exact task.
  const session = root?.agentId.startsWith('session:') ? root.agentId.slice('session:'.length) : null
  if (!session) return null
  const marker = root?.latestInstruction ?? workspaceLatest
  return marker?.id.startsWith(session + ':') ? marker : null
}

function isVisibleAgent(agent: AgentActivity, workspace: WorkspaceOverview, nowMs: number): boolean {
  if (agent.state === 'Active' && workspace.activeAgentCount > 0) return true
  const age = nowMs - Date.parse(agent.updatedAtUtc)
  return Number.isFinite(age) && age >= 0 && age < 10 * 60_000
}

function orderAgentTree(agents: AgentActivity[]): AgentActivity[] {
  const byStart = (left: AgentActivity, right: AgentActivity) =>
    Date.parse(left.startedAtUtc) - Date.parse(right.startedAtUtc)
  const roots = agents.filter((agent) => !agent.isSubagent).sort(byStart)
  const children = agents.filter((agent) => agent.isSubagent).sort(byStart)
  return [...roots.flatMap((root) => [root, ...children.filter((child) => child.parentAgentId === root.agentId)]),
    ...children.filter((child) => !roots.some((root) => child.parentAgentId === root.agentId))]
}

function findPrompt(
  messages: ConversationMessage[],
  instruction: AgentInstructionMarker | null,
): MachineActivityNarrative | null {
  if (instruction === null) return null

  return toNarrative(findLast(messages, (message) => (
    message.role === 'User'
    && message.kind === 'Prompt'
    && belongsToInstruction(message, instruction.id)
  )), true)
}

function findCompletionSummary(
  messages: ConversationMessage[],
  instruction: AgentInstructionMarker | null,
  agent: AgentActivity,
): MachineActivityNarrative | null {
  if (instruction === null) return null

  const instructionAtMs = Date.parse(instruction.observedAtUtc)
  const finalMessage = findLast(messages, (message) => {
    if (message.role !== 'Assistant' || message.kind !== 'Final' || message.isStreaming) return false
    if (Date.parse(message.occurredAtUtc) < instructionAtMs) return false

    return agent.isSubagent
      ? message.isSubagent && message.agentId === agent.agentId && belongsToInstruction(message, instruction.id)
      : !message.isSubagent && belongsToInstruction(message, instruction.id)
  })
  return toNarrative(finalMessage)
}

function belongsToInstruction(message: ConversationMessage, instructionId: string): boolean {
  const messageInstructionId = `${message.sessionId ?? 'session'}:${message.turnId ?? message.eventId}`
  return messageInstructionId === instructionId
}

function findLast<T>(items: T[], predicate: (item: T) => boolean): T | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index])) return items[index]
  }
  return null
}

function toNarrative(
  message: ConversationMessage | null,
  sanitizeInstruction = false,
): MachineActivityNarrative | null {
  return message === null
    ? null
    : {
        text: sanitizeInstruction ? extractUserInstructionText(message.text) : message.text,
        occurredAtUtc: message.occurredAtUtc,
        isTruncated: message.isTruncated,
      }
}

/**
 * Conversation evidence can include Codex-supplied ambient UI context before the
 * user's real instruction. That context is useful to the agent, but it is not the
 * project prompt and must not become a visible timeline root.
 */
export function extractUserInstructionText(text: string): string {
  const withoutLeadingAmbientContext = text.replace(
    /^\s*<in-app-browser-context source=(?:"ambient-ui-state"|'ambient-ui-state')>[\s\S]*?<\/in-app-browser-context>\s*(?:## My request:\s*(?:\r?\n|$))?/i,
    '',
  ).trim()

  return withoutLeadingAmbientContext.length > 0
    ? withoutLeadingAmbientContext
    : 'User instruction received'
}

function spreadMilestones(
  milestones: MachineActivityMilestone[],
): MachineActivityMilestone[] {
  if (milestones.length <= 2) return milestones

  const middleCount = milestones.length - 2
  const minimumGap = Math.min(14, 72 / (middleCount + 1))
  let previousPosition = 0
  return milestones.map((milestone, index) => {
    if (index === 0 || index === milestones.length - 1) return milestone

    const remainingMiddle = middleCount - index
    const minimum = previousPosition + minimumGap
    const maximum = 92 - Math.max(0, remainingMiddle) * minimumGap
    const positionPercent = clamp(milestone.positionPercent, minimum, maximum)
    previousPosition = positionPercent
    return { ...milestone, positionPercent }
  })
}

function deduplicateSteps<T extends { label: string; kind: string }>(steps: T[]): T[] {
  const latest = new Map<string, T>()
  for (const step of steps) latest.set(`${step.kind}:${step.label}`, step)
  return [...latest.values()]
}

function fileName(path: string): string {
  const normalized = path.replaceAll('\\', '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1) || path
}

function phaseLabel(phase: AgentActivityPhase | null): string {
  return phase === null ? 'Working' : phase
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}
