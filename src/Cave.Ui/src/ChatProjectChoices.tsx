import { useEffect, useRef } from 'react'
import { shortChatName } from './agentIdentity'
import { chatRouteKey, type ChatRoute } from './chatDirectory'
import type { ChatSearchMatch } from './ChatSearch'
import { isPlainActivityClick, machineActivityParams } from './machineActivityRoute'
import './ChatProjectChoices.css'

export function filterChatProjectChoices(choices: ChatRoute[][], projects: ReadonlyMap<string, string>, matches: ChatSearchMatch | null) {
  return matches ? choices.map((routes) => routes.filter((route) => matches(shortChatName(route.taskId), projects.get(route.workspaceId))))
    .filter((routes) => routes.length > 0) : choices
}

export function ChatProjectChoices({ choices, projects, view, onOpen, returnTarget, onFocusRestored, projectEvidence = null }: {
  choices: readonly ChatRoute[][]
  projects: ReadonlyMap<string, string>
  view: 'follow' | 'chats'
  onOpen: (route: ChatRoute) => void
  returnTarget?: ChatRoute | null
  onFocusRestored?: () => void
  projectEvidence?: 'Checking' | 'Unavailable' | null
}) {
  const returnControl = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (!returnControl.current) return
    if (document.activeElement === document.body) returnControl.current.focus()
    onFocusRestored?.()
  }, [returnTarget, onFocusRestored])
  if (!choices.length) return null
  return <section className="chat-project-choices" aria-label="Choose a project for a chat">
    <h2>Choose a project</h2>
    <p>{projectEvidence === 'Checking' ? 'Checking chat ownership across projects.'
      : projectEvidence === 'Unavailable' ? 'Some project activity is unavailable.'
      : `${choices.length === 1 ? 'This chat was' : 'These chats were'} observed in more than one project.`}</p>
    <ul>{choices.map((routes) => <li key={routes[0].taskId}>
      <strong>{shortChatName(routes[0].taskId)}</strong>
      <div>{routes.map((route) => ({ route, project: projects.get(route.workspaceId) ?? 'Project' }))
        .sort((first, second) => first.project.localeCompare(second.project) || first.route.workspaceId.localeCompare(second.route.workspaceId))
        .map(({ route, project }) => <a key={chatRouteKey(route)} data-chat-search-result
          ref={returnTarget?.taskId === route.taskId && returnTarget.workspaceId === route.workspaceId ? returnControl : undefined}
          aria-label={`Open ${shortChatName(route.taskId)} in ${project}`}
          href={'/activity?' + machineActivityParams(view, route.workspaceId, { kind: 'task', id: route.taskId })}
          onClick={(event) => {
            if (!isPlainActivityClick(event)) return
            event.preventDefault()
            onOpen(route)
          }}>{project}</a>)}</div>
    </li>)}</ul>
  </section>
}
