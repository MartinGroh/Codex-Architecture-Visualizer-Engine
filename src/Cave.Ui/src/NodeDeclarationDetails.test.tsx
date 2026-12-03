import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NodeDeclarationDetails } from './NodeDeclarationDetails'
import type { ArchitectureNode } from './types'

const node: ArchitectureNode = {
  id: 'clock', name: 'Clock', qualifiedName: 'Tests::ClockTests::Clock', kind: 'Class',
  parentId: 'tests', categoryId: null, description: null, tags: [], sourceLocations: [],
}

afterEach(cleanup)

it('shows the exact qualified name and keeps additional distinct declarations collapsed', () => {
  const sourceLocations = [1, 4, 8, 20, 20].map((startLine) => ({ filePath: 'tests/ClockTests.cs', startLine, endLine: startLine + 2 }))
  render(<NodeDeclarationDetails node={{ ...node, sourceLocations }} />)

  expect(screen.getByText('Tests::ClockTests::Clock').tagName).toBe('CODE')
  const section = screen.getByRole('region', { name: 'Source declarations' })
  const main = section.querySelector<HTMLUListElement>(':scope > ul')!
  expect(within(main).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
    'tests/ClockTests.cs:1', 'tests/ClockTests.cs:4', 'tests/ClockTests.cs:8',
  ])
  const disclosure = screen.getByText('1 more declaration').closest('details')!
  expect(disclosure.open).toBe(false)
  disclosure.open = true
  const extra = within(section).getByRole('list', { name: 'Additional declarations' })
  expect(within(extra).getByRole('listitem').textContent).toBe('tests/ClockTests.cs:20')
})

it('omits redundant names and a source section without declarations', () => {
  const { container } = render(<NodeDeclarationDetails node={{ ...node, qualifiedName: ' Clock ' }} />)

  expect(container.childElementCount).toBe(0)
})
