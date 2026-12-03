import type { MouseEvent } from 'react'

export type MachineActivityView = 'timeline' | 'compact' | 'graph' | 'wall' | 'chats' | 'follow'
export type MachineActivityDetail = { kind: 'agent' | 'task'; id: string }
export const wallSubagentParam = 'subagent'
export const wallLightParam = 'light'

export function isPlainActivityClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/** Builds activity links from the fields that this view explicitly accepts. */
export function machineActivityParams(view: MachineActivityView, workspaceId: string | null,
  detail?: MachineActivityDetail, starred = false): URLSearchParams {
  const params = new URLSearchParams({ view })
  if (workspaceId) params.set('workspace', workspaceId)
  if (view === 'follow' && starred) params.set('starred', '1')
  if (detail) params.set(detail.kind, detail.id)
  return params
}
