import type { ChatRoute, NativeChat } from './chatDirectory'

export function nativeChatsByTask(chats: readonly NativeChat[] | undefined) {
  return new Map(chats?.flatMap((chat) => chat.caveRoute ? [[chat.caveRoute.taskId, chat] as const] : []))
}

/** Collect separately observed contexts without choosing among them by display or arrival order. */
export function ambiguousChatProjects(routes: Iterable<ChatRoute>, native: ReadonlyMap<string, NativeChat>, includeUnverified = false): ChatRoute[][] {
  const byTask = new Map<string, Map<string, ChatRoute>>()
  for (const route of routes) {
    if (native.has(route.taskId)) continue
    const candidates = byTask.get(route.taskId) ?? new Map<string, ChatRoute>()
    candidates.set(route.workspaceId, route)
    byTask.set(route.taskId, candidates)
  }
  return [...byTask.values()].filter((candidates) => includeUnverified || candidates.size > 1).map((candidates) => [...candidates.values()])
}
