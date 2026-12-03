import { getViewportForBounds, type Viewport } from '@xyflow/react'
import type { ArchitectureFlowNode } from './graphPresentation'

type LayoutNode = Pick<ArchitectureFlowNode, 'id' | 'hidden' | 'position' | 'width' | 'height'>

export function architectureViewportForNodes(
  nodes: readonly LayoutNode[],
  canvasWidth: number,
  canvasHeight: number,
  focusNodeIds?: ReadonlySet<string>,
  maxZoom = 0.78,
): Viewport | null {
  if (canvasWidth <= 0 || canvasHeight <= 0) return null

  // CONSTRAINT: Use ELK's declared sizes and the current canvas beside the inspector.
  // React Flow's built-in fit can skip unmeasured cards and keep pre-resize bounds.
  const visible = nodes.filter((node) => !node.hidden && (node.width ?? 0) > 0 && (node.height ?? 0) > 0)
  if (visible.length === 0) return null

  const focused = focusNodeIds ? visible.filter((node) => focusNodeIds.has(node.id)) : visible
  const included = focused.length > 0 ? focused : visible
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { position, width, height } of included) {
    left = Math.min(left, position.x)
    top = Math.min(top, position.y)
    right = Math.max(right, position.x + (width ?? 0))
    bottom = Math.max(bottom, position.y + (height ?? 0))
  }
  return getViewportForBounds(
    { x: left, y: top, width: right - left, height: bottom - top },
    canvasWidth,
    canvasHeight,
    0.1,
    maxZoom,
    '5.36%',
  )
}
