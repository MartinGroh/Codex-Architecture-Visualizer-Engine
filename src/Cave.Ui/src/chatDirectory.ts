import { useEffect, useState } from 'react'
import { shortChatName } from './agentIdentity'
import { chatPromptHeading } from './agentChatOutputIndex'
import { readWithDeadline } from './readWithDeadline'

export interface ChatRoute {
  workspaceId: string
  taskId: string
}

export function chatRouteKey({ workspaceId, taskId }: ChatRoute): string {
  return `${workspaceId}:${taskId}`
}

export interface NativeChat {
  threadId: string
  directoryName: string
  declaredLabel: string | null
  updatedAtUtc: string
  caveRoute?: ChatRoute | null
}

export interface CapturedChat {
  route: ChatRoute
  workspaceName: string
  declaredLabel: string | null
  sharedPromptTitle?: string | null
  updatedAtUtc: string
}

export interface ChatDirectoryUpdate {
  route: ChatRoute
  role: 'Assistant' | 'User' | null
  text: string | null
  occurredAtUtc: string | null
  failedAtUtc: string | null
  sharedPromptTitle?: string | null
  publicationId?: string | null
  pendingReplyState?: 'Queued' | 'Running' | null
  outcomeUnconfirmed?: boolean
}

export interface ChatPublication {
  publicationId: string
  occurredAtUtc: string
}

interface ChatDirectory {
  available: boolean
  chats: NativeChat[]
  captured: CapturedChat[]
  updates?: ChatDirectoryUpdate[] | null
}

type ChatDirectoryRead = ChatDirectory & { workspaceId: string | null; requestFailed: boolean }

export function capturedChatLabel(chat: CapturedChat, peers?: readonly string[]) {
  return chat.declaredLabel ?? chat.sharedPromptTitle ?? shortChatName(chat.route.taskId, peers)
}

/** Reads the existing directory, including exact routes and sharing-gated captures. */
export function useChatDirectory(workspaceId: string | null, enabled: boolean, includeUpdates = false) {
  const [directory, setDirectory] = useState<ChatDirectoryRead | null>(null)
  useEffect(() => {
    if (!enabled) return
    const request = new AbortController()
    const params = new URLSearchParams()
    if (workspaceId) params.set('workspace', workspaceId)
    if (includeUpdates) params.set('includeUpdates', 'true')
    const url = '/api/agent-chat/directory' + (params.size ? '?' + params : '')
    let timer: number | undefined
    let reading = false
    let wakePending = false
    const refresh = async () => {
      if (document.hidden || request.signal.aborted) return
      if (reading) { wakePending = true; return }
      window.clearTimeout(timer)
      reading = true
      let failed = false
      try {
        const data = await readWithDeadline(request.signal, 'The chat directory request timed out.', async (signal) => {
          const response = await fetch(url, { signal, cache: 'no-store' })
          if (!response.ok) throw new Error('Directory unavailable')
          const result = await response.json() as ChatDirectory
          if (typeof result?.available !== 'boolean' || !Array.isArray(result.chats)) throw new Error('Directory unavailable')
          return result
        })
        if (!request.signal.aborted) {
          const withReadableTitle = <T extends { sharedPromptTitle?: string | null }>(chat: T): T =>
            chat.sharedPromptTitle ? { ...chat, sharedPromptTitle: chatPromptHeading(chat.sharedPromptTitle) || null } : chat
          setDirectory({ ...data, workspaceId, requestFailed: false, captured: (data.captured ?? []).map(withReadableTitle),
            updates: data.updates?.map(withReadableTitle) ?? data.updates })
        }
      } catch {
        failed = true
        if (!request.signal.aborted) setDirectory({ workspaceId, requestFailed: true, available: false, chats: [], captured: [] })
      } finally {
        reading = false
        const delay = wakePending && failed ? 0 : 15_000
        wakePending = false
        if (!request.signal.aborted) timer = window.setTimeout(() => void refresh(), delay)
      }
    }
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    void refresh()
    return () => {
      request.abort()
      window.clearTimeout(timer)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [workspaceId, enabled, includeUpdates])
  return enabled && directory?.workspaceId === workspaceId ? directory : null
}
