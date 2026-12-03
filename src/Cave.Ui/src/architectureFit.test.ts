import { describe, expect, it } from 'vitest'
import { architectureViewportForNodes } from './architectureFit'

const layout = [
  { id: 'application', position: { x: 24, y: 500 }, width: 236, height: 148 },
  { id: 'domain', position: { x: 1480, y: 820 }, width: 236, height: 148 },
]
const hidden = { id: 'hidden', position: { x: 5000, y: 0 }, width: 236, height: 148, hidden: true }

describe('architectureViewportForNodes', () => {
  it('frames every declared card in the smaller canvas beside an open inspector', () => {
    const width = 825
    const height = 510
    const viewport = architectureViewportForNodes([...layout, hidden], width, height)!
    for (const { position, width: nodeWidth, height: nodeHeight } of layout) {
      expect(viewport.x + position.x * viewport.zoom).toBeGreaterThan(0)
      expect(viewport.y + position.y * viewport.zoom).toBeGreaterThan(0)
      expect(viewport.x + (position.x + nodeWidth) * viewport.zoom).toBeLessThan(width)
      expect(viewport.y + (position.y + nodeHeight) * viewport.zoom).toBeLessThan(height)
    }
    expect(viewport.zoom).toBeGreaterThan(0.4)
  })

  it('frames a focused branch and uses the current layout when that branch disappears', () => {
    expect(architectureViewportForNodes([...layout, hidden], 825, 510, new Set(['domain', 'hidden'])))
      .toEqual(architectureViewportForNodes([layout[1]], 825, 510))
    expect(architectureViewportForNodes(layout, 825, 510, new Set(['removed'])))
      .toEqual(architectureViewportForNodes(layout, 825, 510))
  })
})
