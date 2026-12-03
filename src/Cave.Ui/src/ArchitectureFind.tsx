import { Search, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { architectureExcludedNodeIds } from './projection'
import type { ArchitectureGraph } from './types'
import './ArchitectureFind.css'

const resultLimit = 12
const normalize = (text: string) => text.trim().toLowerCase().replace(/::|\+/g, '.')

export function ArchitectureFind({ graph, hideTests, hideExternalPackages, onSelect }: {
  graph: ArchitectureGraph | null
  hideTests: boolean
  hideExternalPackages: boolean
  onSelect: (nodeId: string) => void
}) {
  const headingId = useId()
  const listId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const index = useMemo(() => {
    if (!open || !graph) return []
    const excluded = architectureExcludedNodeIds(graph, { hideTests, hideExternalPackages })
    const byId = new Map(graph.nodes.map((node) => [node.id, node]))
    return graph.nodes.filter(({ id }) => !excluded.has(id)).map((node) => {
      let owner = node
      const visited = new Set([owner.id])
      while (owner.kind !== 'Project' && owner.parentId && !visited.has(owner.parentId)) {
        const parent = byId.get(owner.parentId)
        if (!parent) break
        owner = parent
        visited.add(owner.id)
      }
      const source = node.sourceLocations[0]
      const context = [owner.kind === 'Project' && node.id !== owner.id ? owner.name : null,
        source ? `${source.filePath}:${source.startLine}` : null].filter(Boolean).join(' · ')
      return { node, context, name: normalize(node.name), qualified: normalize(node.qualifiedName ?? '') }
    })
  }, [open, graph, hideTests, hideExternalPackages])
  const term = normalize(query)
  const matches = term ? index.flatMap((item) => {
    const { name, qualified } = item
    const rank = name === term ? 0 : qualified === term ? 1 : name.startsWith(term) ? 2
      : name.includes(term) ? 3 : qualified.includes(term) ? 4 : -1
    return rank < 0 ? [] : [{ ...item, rank }]
  }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)
    || a.qualified.localeCompare(b.qualified) || a.context.localeCompare(b.context)
    || a.node.id.localeCompare(b.node.id)) : []
  const results = matches.slice(0, resultLimit)
  const current = Math.max(0, results.findIndex(({ node }) => node.id === activeId))
  const optionId = (position: number) => `${listId}-${position}`
  const selectedId = results[current]?.node.id
  useEffect(() => {
    if (activeId && selectedId) document.getElementById(`${listId}-${current}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId, current, listId, selectedId])

  const choose = (nodeId: string) => {
    panel.current?.close()
    onSelect(nodeId)
  }
  const onKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || results.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      setActiveId(results[(current + offset + results.length) % results.length].node.id)
    }
    if (event.key === 'Enter' && selectedId) {
      event.preventDefault()
      choose(selectedId)
    }
  }

  return <>
    <button ref={trigger} type="button" className="mode-button" disabled={!graph}
      aria-haspopup="dialog" onClick={() => {
        panel.current?.showModal()
        setOpen(true)
        search.current?.focus()
        search.current?.select()
      }}><Search size={15} aria-hidden="true" /> Find nodes</button>
    <dialog ref={panel} className="architecture-find" aria-labelledby={headingId}
      onClose={() => { setOpen(false); trigger.current?.focus() }}>
      <header>
        <h2 id={headingId}>Find architecture nodes</h2>
        <button type="button" className="architecture-find__close" aria-label="Close Find" onClick={() => panel.current?.close()}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <input ref={search} role="combobox" aria-label="Node name or qualified name" aria-autocomplete="list"
        aria-expanded={results.length > 0} aria-controls={listId} aria-activedescendant={selectedId ? optionId(current) : undefined}
        value={query} placeholder="Name or qualified name" onChange={(event) => {
          setQuery(event.target.value)
          setActiveId(null)
        }} onKeyDown={onKeys} />
      <ul id={listId} role="listbox" aria-label="Matching architecture nodes" hidden={results.length === 0}>
        {results.map(({ node, context }, position) => <li key={node.id} id={optionId(position)} role="option"
          aria-selected={position === current} onClick={() => choose(node.id)}>
          <strong>{node.name}</strong>
          {node.qualifiedName && node.qualifiedName !== node.name && <span>{node.qualifiedName}</span>}
          {context && <small>{context}</small>}
        </li>)}
      </ul>
      <p role="status" hidden={!term || (matches.length > 0 && matches.length <= resultLimit)}>
        {matches.length === 0 ? 'No matches in the current graph filters.'
          : `Showing ${resultLimit} of ${matches.length} matches. Refine your search to see more.`}
      </p>
    </dialog>
  </>
}
