import { useLayoutEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { MachineActivityView } from './machineActivityRoute'
import './ChatSearch.css'

const queryLimit = 160
type SearchView = 'follow' | 'chats'
type SearchFields = (string | null | undefined)[]
export type ChatSearchMatch = (...fields: SearchFields) => boolean

const storageKey = (view: SearchView) => `cave:chat-search:${view}`
const normalize = (text: string) => text.normalize('NFKC').toLowerCase()

/** Matches only the presentation fields supplied by the owning list. */
export function chatSearchMatch(query: string): ChatSearchMatch | null {
  const trimmed = normalize(query).trim()
  if (!trimmed) return null
  const words = trimmed.split(/\s+/)
  return (...fields) => {
    const visible = normalize(fields.join(' '))
    return words.every((word) => visible.includes(word))
  }
}

function readQuery(view: SearchView): string {
  try { return (window.sessionStorage.getItem(storageKey(view)) ?? '').slice(0, queryLimit) }
  catch { return '' }
}

/** Retains plain input in the current tab so an exact detail can reload independently. */
export function useChatSearch(view: MachineActivityView) {
  const [queries, setQueries] = useState(() => ({ follow: readQuery('follow'), chats: readQuery('chats') }))
  const chatView = view === 'follow' || view === 'chats' ? view : null
  const query = chatView ? queries[chatView] : ''
  const setQuery = (value: string) => {
    if (!chatView) return
    const next = value.slice(0, queryLimit)
    setQueries((current) => ({ ...current, [chatView]: next }))
    try {
      if (next) window.sessionStorage.setItem(storageKey(chatView), next)
      else window.sessionStorage.removeItem(storageKey(chatView))
    } catch { /* The query remains usable in the current page. */ }
  }
  return { query, setQuery, matches: chatSearchMatch(query) }
}

export function ChatSearch({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  // Install before the first visible frame so a newly opened list accepts the first shortcut.
  useLayoutEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      const field = input.current
      if (!field || event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !event.shiftKey
        || event.ctrlKey === event.metaKey || event.key.toLowerCase() !== 'f') return
      const focused = document.activeElement
      if (document.querySelector('dialog[open], [aria-modal="true"]') ||
        focused !== field && focused?.closest('input, textarea, [role="textbox"], [role="dialog"], [contenteditable]:not([contenteditable="false"])')) return
      if (field.closest('[hidden], [inert]') || field.checkVisibility?.() === false) return
      event.preventDefault()
      if (focused !== field) field.focus()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [])
  const clear = () => {
    onChange('')
    input.current?.focus()
  }
  return <div className="chat-search">
    <Search size={17} aria-hidden="true" />
    <input ref={input} type="search" aria-label="Find chats" aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
      title="Find chats (Ctrl+Shift+F or Cmd+Shift+F). Down Arrow focuses the first result." placeholder="Find chats" value={query}
      maxLength={queryLimit} onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape' && query) { event.preventDefault(); clear(); return }
        if (event.key !== 'ArrowDown' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const actions = event.currentTarget.closest('main')?.querySelectorAll<HTMLElement>('[data-chat-search-result]')
        const first = actions && Array.from(actions).find((action) => !action.matches(':disabled')
          && !action.closest('[hidden], [inert], [aria-hidden="true"], details:not([open])') && action.checkVisibility?.() !== false)
        if (!first) return
        event.preventDefault()
        first.focus()
      }} />
    {query && <button type="button" aria-label="Clear search" title="Clear search" onClick={clear}>
      <X size={17} aria-hidden="true" />
    </button>}
  </div>
}
