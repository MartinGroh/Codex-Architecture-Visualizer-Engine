import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationDelivery } from './types'
import type { ChatPublication } from './chatDirectory'

export type AgentChatSharing = 'Private' | 'Legacy' | 'Shared'
export type AgentChatAvailability = 'Available' | 'Partial' | 'Unavailable'
export type AgentChatStatus = AgentChatAvailability | 'Idle' | 'Loading' | 'Reconnecting'

export interface AgentChatArtifact {
  id: string
  contentType: string | null
}

export interface AgentChatMessage {
  id: string
  role: 'User' | 'Assistant'
  kind: 'Prompt' | 'Commentary' | 'Final'
  isQuestion?: boolean
  nativeOrder?: number
  occurredAtUtc: string
  text: string
  isTruncated: boolean
  artifacts: AgentChatArtifact[]
}

export interface AgentChatAgent {
  id: string
  parentId: string | null
  displayName: string
  startedAtUtc: string | null
  status: AgentChatAvailability
  messages: AgentChatMessage[]
}

export interface AgentChatResponse {
  sharing: AgentChatSharing
  status: AgentChatAvailability
  agents: AgentChatAgent[]
  periodId: string | null
  sourceMode?: 'Live' | 'Demo'
  replies?: { canQueue: boolean; canSteer: boolean; canPickUpWhileWorking?: boolean } | null
  sharedPromptTitle?: string | null
  compose?: AgentChatComposeState | null
  latestPublication?: (ChatPublication & { messageId: string }) | null
}

interface AgentChatComposeState {
  label: string | null
  startedAtUtc: string
  active: boolean
  deliveries: (Pick<ConversationDelivery, 'messageId' | 'state' | 'error' | 'outcomeUnconfirmed' | 'activePickup' | 'activePickupRequested'> & {
    ownerWait?: { observedAtUtc: string | null } | null
  })[]
}

export interface AgentChatSession {
  sharing: AgentChatSharing | null
  status: AgentChatStatus
  agents: AgentChatAgent[]
  periodId: string | null
  sourceMode?: 'Live' | 'Demo'
  replies?: AgentChatResponse['replies']
  sharedPromptTitle?: string | null
  compose?: AgentChatComposeState | null
  latestPublication?: AgentChatResponse['latestPublication']
  missing?: boolean
  refresh?: () => void
  artifactUrl: (artifactId: string) => string
  enableSharing: () => Promise<void>
}

const pollIntervalMs = 2_000
const retryIntervalMs = 5_000
const requestTimeoutMs = 20_000
const historyLimit = 512
const emptyAgents: AgentChatAgent[] = []
const emptyMessages: readonly AgentChatMessage[] = []

export function sharedAgentMessages(chat: AgentChatSession, agent?: AgentChatAgent): readonly AgentChatMessage[] {
  return chat.sharing === 'Shared' || chat.sharing === 'Legacy' ? agent?.messages ?? emptyMessages : emptyMessages
}

export function agentChatNotice(chat: AgentChatSession, agent?: AgentChatAgent): string | null {
  if (chat.sharing === 'Private') return 'Conversation sharing is off.'
  if (chat.status === 'Loading') return 'Loading conversation…'
  if (chat.status === 'Reconnecting') return 'Reconnecting to the conversation feed…'
  if (chat.sharing === 'Legacy') return agent?.messages.length ? null
    : agent?.parentId ? 'No published messages yet.' : 'No captured messages yet.'
  if (chat.status === 'Unavailable' || agent?.status === 'Unavailable') return 'Conversation unavailable for this agent.'
  if (agent?.status === 'Partial' || chat.status === 'Partial' && !agent) return 'Some messages are unavailable for this agent.'
  if (chat.status === 'Idle') return 'Conversation unavailable for this task.'
  return sharedAgentMessages(chat, agent).length > 0 ? null
    : agent?.parentId ? 'No published messages yet.' : 'No shared messages yet.'
}

export function compareChatMessages(left: AgentChatMessage, right: AgentChatMessage) {
  return Date.parse(left.occurredAtUtc) - Date.parse(right.occurredAtUtc)
    || ((left.nativeOrder ?? -1) - (right.nativeOrder ?? -1))
    || left.id.localeCompare(right.id)
}

/** Retain rolling pages only within the same confirmed sharing period and agent identity. */
export function mergeChatHistory(previous: AgentChatResponse | null, incoming: AgentChatResponse): AgentChatResponse {
  if (incoming.sharing === 'Private') return { ...incoming, agents: [] }
  const continuesPeriod = incoming.sharing === 'Shared' && incoming.periodId !== null && incoming.status !== 'Unavailable'
    && previous?.sharing === 'Shared' && previous.periodId === incoming.periodId
  const oldAgents = new Map(continuesPeriod ? previous.agents.map((agent) => [agent.id, agent]) : [])
  const agents = incoming.agents.map((agent) => {
    const oldAgent = oldAgents.get(agent.id)
    const sameIdentity = oldAgent?.parentId === agent.parentId
    const messages = new Map(agent.status !== 'Unavailable' && sameIdentity
      ? oldAgent.messages.map((message) => [message.id, message])
      : [])
    agent.messages.forEach((message) => messages.set(message.id, message))
    return { ...agent, messages: [...messages.values()].sort(compareChatMessages) }
  })
  const retained = new Set(agents.flatMap(({ messages }) => messages).sort(compareChatMessages).slice(-historyLimit))
  return { ...incoming, agents: agents.map((agent) => ({
    ...agent, messages: agent.messages.filter((message) => retained.has(message)),
  })) }
}

function readChatResponse(value: unknown): AgentChatResponse {
  const response = value as Partial<AgentChatResponse> | null
  if (!response || !['Private', 'Legacy', 'Shared'].includes(response.sharing ?? '')
    || !['Available', 'Partial', 'Unavailable'].includes(response.status ?? '')
    || !Array.isArray(response.agents)
    || response.agents.some((agent) => !agent || typeof agent.id !== 'string' || !Array.isArray(agent.messages))) {
    throw new Error('Invalid agent chat response')
  }
  return { ...response, periodId: typeof response.periodId === 'string' ? response.periodId : null } as AgentChatResponse
}

interface AgentChatReadOptions {
  intervalMs?: number | null
  mode?: 'read' | 'revalidate' | 'compose'
  pauseRecurring?: boolean
}

/** One cancelable refresh loop for the selected task, shared by all visible panes. */
export function useAgentChat(
  workspaceId: string, taskId: string | null | undefined, sharingEnabled: boolean | null,
  { intervalMs = pollIntervalMs, mode = 'read', pauseRecurring = false }: AgentChatReadOptions = {},
): AgentChatSession {
  const scope = taskId ? new URLSearchParams({ workspace: workspaceId, task: taskId }).toString() : null
  const allowed = scope !== null && sharingEnabled !== false
  const [version, refresh] = useState(0)
  const pollingPaused = useRef(pauseRecurring)
  const applyPause = useRef<((paused: boolean) => void) | null>(null)
  const [state, setState] = useState<{ scope: string; response: AgentChatResponse | null; unavailable?: boolean } | null>(null)
  if (state && (!allowed || state.scope !== scope)) setState(null)

  useEffect(() => {
    pollingPaused.current = pauseRecurring
    applyPause.current?.(pauseRecurring)
  }, [pauseRecurring])

  useEffect(() => {
    if (!allowed || scope === null || intervalMs === null) return
    let disposed = false
    let activeRequest: AbortController | null = null
    let timer: number | undefined
    // The validator is scoped to this live reader. Browser HTTP and persistent storage remain unused.
    let validator: string | undefined
    let validatedDelay = intervalMs

    const poll = async () => {
      if (disposed || activeRequest || document.hidden) return
      const request = new AbortController()
      activeRequest = request
      let delay = intervalMs
      let timedOut = false
      const deadline = window.setTimeout(() => {
        timedOut = true
        request.abort()
      }, requestTimeoutMs)
      try {
        const url = '/api/agent-chat?' + scope + (mode === 'read' ? '' : `&${mode}=true`)
        const result = await fetch(url, { cache: 'no-store', signal: request.signal,
          headers: validator ? { 'If-None-Match': validator } : undefined })
        if (disposed || request.signal.aborted) return
        if (result.status === 304 && validator && result.headers.get('ETag') === validator) {
          delay = validatedDelay
          return
        }
        validator = undefined
        if (result.status === 404 || result.status === 400) {
          delay = retryIntervalMs
          setState({ scope, response: null, unavailable: true })
          return
        }
        if (!result.ok) throw new Error('Agent chat request failed')
        const response = readChatResponse(await result.json())
        if (disposed || request.signal.aborted) return
        if (response.compose?.active || response.compose?.deliveries.some(({ state }) => state === 'Queued' || state === 'Running')) {
          delay = Math.min(delay, pollIntervalMs)
        }
        if (mode !== 'read' && response.sharing !== 'Private') {
          validator = result.headers?.get('ETag') ?? undefined
          validatedDelay = delay
        }
        setState((current) => ({
          scope,
          response: mergeChatHistory(current?.scope === scope ? current.response : null, response),
        }))
      } catch {
        if (disposed || (request.signal.aborted && !timedOut)) return
        validator = undefined
        delay = retryIntervalMs
        setState({ scope, response: null })
      } finally {
        window.clearTimeout(deadline)
        activeRequest = null
        if (!disposed && !document.hidden && !pollingPaused.current) timer = window.setTimeout(() => void poll(), delay)
      }
    }
    const wake = () => {
      if (document.hidden) return
      window.clearTimeout(timer)
      void poll()
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        window.clearTimeout(timer)
        activeRequest?.abort()
      } else wake()
    }
    // Let the active read finish. Reveal and online still use the coalesced refresh path.
    applyPause.current = (paused) => {
      if (paused) window.clearTimeout(timer)
      else wake()
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', onVisibilityChange)
    void poll()
    return () => {
      disposed = true
      applyPause.current = null
      activeRequest?.abort()
      window.clearTimeout(timer)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [allowed, scope, version, intervalMs, mode])

  const snapshot = allowed && state?.scope === scope ? state : null
  const response = snapshot?.response ?? null
  const artifactUrl = useCallback((artifactId: string) =>
    '/api/agent-chat/artifacts?' + (scope ?? '') + '&artifact=' + encodeURIComponent(artifactId), [scope])
  return {
    sharing: sharingEnabled === false ? 'Private' : response?.sharing ?? null,
    status: scope === null || sharingEnabled === false ? 'Idle'
      : response?.status ?? (snapshot === null ? 'Loading' : snapshot.unavailable ? 'Unavailable' : 'Reconnecting'),
    agents: response?.agents ?? emptyAgents,
    periodId: response?.periodId ?? null,
    sourceMode: response?.sourceMode,
    replies: response?.replies,
    sharedPromptTitle: response?.sharing === 'Shared' || response?.sharing === 'Legacy' ? response.sharedPromptTitle : null,
    compose: response?.compose,
    latestPublication: response?.sharing === 'Shared' || response?.sharing === 'Legacy' ? response.latestPublication : null,
    missing: snapshot?.unavailable === true,
    refresh: () => refresh((value) => value + 1),
    artifactUrl,
    enableSharing: async () => {
      const response = await fetch('/api/conversation/sharing?' + new URLSearchParams({ workspace: workspaceId }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })
      if (!response.ok) throw new Error('Could not enable live agent chat.')
      refresh((value) => value + 1)
    },
  }
}
