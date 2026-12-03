import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ArchitectureFind } from './ArchitectureFind'
import type { ArchitectureGraph, ArchitectureNode } from './types'

function node(id: string, name: string, options: Partial<ArchitectureNode> = {}): ArchitectureNode {
  return { id, name, kind: 'Class', qualifiedName: name, parentId: null, description: null,
    categoryId: null, tags: [], sourceLocations: [], ...options }
}

afterEach(cleanup)

it('searches exact qualified names and exposes duplicate context within the current graph filters', () => {
  const graph: ArchitectureGraph = { nodes: [
    node('core', 'Core', { kind: 'Project' }),
    node('tests', 'Test suite', { kind: 'Project', tags: ['project-type:test'] }),
    node('one', 'Clock', { parentId: 'core', qualifiedName: 'Core::First::Clock' }),
    node('two', 'Clock', { parentId: 'core', qualifiedName: 'Core::Second::Clock' }),
    node('three', 'Clock', { parentId: 'tests', qualifiedName: 'Tests::Clock' }),
  ], relations: [] }
  const select = vi.fn()
  const view = render(<ArchitectureFind graph={graph} hideTests hideExternalPackages onSelect={select} />)
  const opener = screen.getByRole('button', { name: 'Find nodes' })
  const dialog = view.container.querySelector('dialog')!
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false; fireEvent(dialog, new Event('close')) }
  fireEvent.click(opener)
  const input = screen.getByRole('combobox', { name: 'Node name or qualified name' })
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: 'Tests.Clock' } })
  expect(screen.getByText('No matches in the current graph filters.')).toBeTruthy()
  view.rerender(<ArchitectureFind graph={graph} hideTests={false} hideExternalPackages onSelect={select} />)
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('Test suite')
  fireEvent.change(input, { target: { value: 'Clock' } })
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(3)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('Core::Second::Clock')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(select).toHaveBeenCalledExactlyOnceWith('two')
  expect(document.activeElement).toBe(opener)
})
