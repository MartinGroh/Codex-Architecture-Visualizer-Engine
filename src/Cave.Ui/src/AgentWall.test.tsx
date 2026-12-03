import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentWall } from './AgentWall'
import type { MachineActivityLane } from './machineActivityTimeline'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('revalidates the read-only Wall and shows new child content only in the confirmed sharing period', async () => {
  const root = { id: 'task', parentId: null, displayName: 'Lead', status: 'Available', messages: [] }
  const child = (text: string) => ({ id: 'child', parentId: 'task', displayName: 'Reviewer', status: 'Available', messages: [{
    id: 'final', role: 'Assistant', kind: 'Final', text, occurredAtUtc: '2026-11-01T09:01:00Z', isTruncated: false, artifacts: [],
  }] })
  const shared = (text: string, periodId: string) => Response.json({ sharing: 'Shared', status: 'Available', periodId,
    agents: [root, child(text)] }, { headers: { ETag: `"${periodId}-${text}"` } })
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(shared('First report', 'p1'))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"p1-First report"' } }))
    .mockResolvedValueOnce(shared('New child report', 'p1'))
    .mockResolvedValueOnce(Response.json({ sharing: 'Private', status: 'Unavailable', agents: [] }))
    .mockResolvedValueOnce(shared('Different sharing period', 'p2'))
  vi.stubGlobal('fetch', fetcher)
  render(<AgentWall workspaceId="workspace" taskId="task" lanes={[]} sharingEnabled={null}
    preferredSubagentId="child" onBack={vi.fn()} />)
  await screen.findByText('First report')
  const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
  const tag = () => new Headers(fetcher.mock.lastCall?.[1]?.headers).get('If-None-Match')
  await refresh()
  expect(tag()).toBe('"p1-First report"')
  expect(screen.getByText('First report')).toBeTruthy()
  await refresh()
  expect(await screen.findByText('New child report')).toBeTruthy()
  await refresh()
  expect(tag()).toBe('"p1-New child report"')
  expect(screen.getByText('Conversation sharing is off.')).toBeTruthy()
  expect(screen.queryByText('New child report')).toBeNull()
  await refresh()
  expect(tag()).toBeNull()
  expect(await screen.findByText('Different sharing period')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(fetcher.mock.calls.every(([url, options]) => url === '/api/agent-chat?workspace=workspace&task=task&revalidate=true'
    && options?.cache === 'no-store' && !options.method)).toBe(true)
})

function lane(id: string, name: string, startedAtUtc: string, active = true): MachineActivityLane {
  return {
    agent: {
      agentId: 'native-' + id, publicId: id, displayName: name, agentType: id === 'task' ? 'main' : 'worker',
      state: active ? 'Active' : 'Completed', phase: 'Working', isSubagent: id !== 'task', summary: null,
      hasObservedActivity: true, hasDeclaredScope: false, startedAtUtc, updatedAtUtc: startedAtUtc,
    },
    active, durationMs: 0, durationPercent: 0, milestones: [], completionSummary: null,
  }
}

it('places the parent first and keeps pane identity when an older child is newly observed or another finishes', () => {
  const root = lane('task', 'Main', '2026-11-01T09:00:00Z')
  const alpha = lane('alpha', 'Rowan', '2026-11-01T09:02:00Z')
  const beta = lane('beta', 'Kai', '2026-11-01T09:01:00Z')
  const props = { workspaceId: 'workspace', taskId: 'task', sharingEnabled: false, onBack: vi.fn() }
  const { rerender } = render(<AgentWall {...props} lanes={[alpha, root]} />)
  const headings = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
  expect(headings()).toEqual(['Main', 'Rowan'])
  const alphaFeed = screen.getByRole('region', { name: 'Rowan conversation and activity' })

  rerender(<AgentWall {...props} lanes={[beta, { ...alpha, active: false, agent: { ...alpha.agent, state: 'Completed' } }, root]} />)
  expect(headings()).toEqual(['Main', 'Rowan', 'Kai'])
  expect(screen.getByRole('region', { name: 'Rowan conversation and activity' })).toBe(alphaFeed)
  expect(within(screen.getByRole('article', { name: 'Rowan · worker' })).getByText('worker · Completed')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Expand Kai · worker' }))
  expect(headings()).toEqual(['Kai'])
  fireEvent.click(screen.getByRole('button', { name: 'Restore wall from Kai · worker' }))
  expect(headings()).toEqual(['Main', 'Rowan', 'Kai'])
  expect(screen.getByRole('region', { name: 'Rowan conversation and activity' })).toBe(alphaFeed)
})

it('distinguishes repeated names by observed role and keeps identical roles addressable', () => {
  const root = lane('task', 'Main', '2026-11-01T09:00:00Z')
  const reader = lane('reader', 'Kai', '2026-11-01T09:01:00Z')
  reader.agent.agentType = 'Review agent'
  const builder = lane('builder', 'Kai', '2026-11-01T09:02:00Z')
  const secondBuilder = lane('second-builder', 'Kai', '2026-11-01T09:03:00Z')
  render(<AgentWall workspaceId="workspace" taskId="task" lanes={[root, reader, builder, secondBuilder]} sharingEnabled={false} onBack={vi.fn()} />)
  expect(screen.getByRole('option', {name: 'Kai · Review agent'})).toBeTruthy()
  expect(screen.getByRole('button', {name: 'Expand Kai · worker · 3'})).toBeTruthy()
  expect(within(screen.getByRole('article', {name: 'Kai · worker · 4'})).getByRole('heading').textContent).toBe('Kai · 4')
})

it('shows verified empty child chats with available activity evidence and an explicit unknown state', async () => {
  const root = { id: 'task', parentId: null, displayName: 'Lead', status: 'Available', messages: [{
    id: 'main-reply', role: 'Assistant', kind: 'Commentary', text: 'Published parent progress',
    occurredAtUtc: '2026-11-01T09:01:00Z', isTruncated: false, artifacts: [],
  }] }
  const child = { id: 'reviewer', parentId: 'task', displayName: 'Reviewer', status: 'Available', messages: [] }
  const unknown = { ...child, id: 'native-only', displayName: 'Native only' }
  const foreign = { ...child, id: 'foreign', parentId: 'another-root', displayName: 'Foreign' }
  const observed = lane('reviewer', 'Reviewer', '2026-11-01T09:02:00Z', false)
  observed.agent.lastObservedActivity = 'Validated the selected files'
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sharing: 'Shared', status: 'Available', periodId: 'period',
    agents: [root, child, unknown, foreign] })))

  render(<AgentWall workspaceId="workspace" taskId="task" lanes={[observed]} sharingEnabled onBack={vi.fn()} />)
  await screen.findByText('Published parent progress')
  const reviewer = within(screen.getByRole('article', { name: 'Reviewer · worker' }))
  expect(reviewer.getByText('worker · Completed')).toBeTruthy()
  expect(reviewer.getByText('Parent · Lead')).toBeTruthy()
  expect(reviewer.getByText(/Validated the selected files/)).toBeTruthy()
  expect(reviewer.getByText('No published messages yet.')).toBeTruthy()
  const nativeOnly = within(screen.getByRole('article', { name: 'Native only · Subagent' }))
  expect(nativeOnly.getByText('Agent activity is unavailable.')).toBeTruthy()
  expect(nativeOnly.getByText('No published messages yet.')).toBeTruthy()
  expect(screen.queryByText('Foreign')).toBeNull()
})

it.each([['reviewer', 'reviewer'], ['foreign', 'task'], [null, 'task']])(
  'defaults the narrow Wall to a preferred exact child only when the shared root proves it', async (preferredSubagentId, selected) => {
    const agent = (id: string, parentId: string | null, displayName: string) => ({ id, parentId, displayName, status: 'Available', messages: [] })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sharing: 'Shared', status: 'Available',
      agents: [agent('task', null, 'Lead'), agent('reviewer', 'task', 'Reviewer'), agent('foreign', 'another root', 'Other reviewer')],
    })))
    render(<AgentWall workspaceId="workspace" taskId="task" lanes={[]} sharingEnabled={null} preferredSubagentId={preferredSubagentId} onBack={vi.fn()} />)
    await screen.findByRole('option', { name: 'Reviewer · Subagent' })
    expect((screen.getByRole('combobox', { name: 'Agent conversation' }) as HTMLSelectElement).value).toBe(selected)
  },
)

it('falls back safely when a remembered participant leaves the authorized branch or sharing becomes private', async () => {
  const agent = (id: string, parentId: string | null, displayName: string) => ({ id, parentId, displayName, status: 'Available', messages: [] })
  const root = agent('task', null, 'Lead')
  const direct = agent('direct', 'task', 'Direct reviewer')
  const nested = agent('nested', 'direct', 'Nested reviewer')
  const foreign = agent('nested', 'another-root', 'Foreign reviewer')
  let shared = true
  let agents = [root, direct, nested]
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sharing: shared ? 'Shared' : 'Private', status: 'Available',
    agents: shared ? agents : [] })))
  const props = { workspaceId: 'workspace', taskId: 'task', sharingEnabled: null, onBack: vi.fn(),
    lanes: [lane('task', 'Lead', '2026-11-01T09:00:00Z')] }
  render(<AgentWall {...props} rememberedParticipantId="nested" preferredSubagentId="direct" />)
  const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Agent conversation' })
  const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
  await screen.findByRole('option', { name: 'Nested reviewer · Subagent' })
  expect(picker().value).toBe('nested')
  agents = [root, direct]
  await refresh()
  expect(picker().value).toBe('direct')
  agents = [root, direct, foreign]
  await refresh()
  expect(picker().value).toBe('direct')
  expect(screen.queryByText('Foreign reviewer')).toBeNull()
  shared = false
  await refresh()
  expect(picker().value).toBe('task')
  expect(within(screen.getByRole('region', { name: 'Lead conversation and activity' })).getByText('Conversation sharing is off.')).toBeTruthy()
})

it('defers unvisited compact feeds and retains visited feed instances when the Wall changes width', async () => {
  const css = document.createElement('style')
  css.textContent = '.agent-wall__toolbar { --agent-wall-compact: 1; }'
  document.head.append(css)
  let remeasure: () => void = () => { throw new Error('The Wall did not observe its container.') }
  vi.stubGlobal('ResizeObserver', class {
    readonly observe: (target: Element) => void
    constructor(callback: () => void) {
      this.observe = (target) => { if (target.classList.contains('agent-wall')) remeasure = callback }
    }
    disconnect() {}
  })
  const members = Array.from({ length: 32 }, (_, index) => ({
    id: index ? `child-${index}` : 'task', parentId: index ? 'task' : null, displayName: `Agent ${index}`, status: 'Available',
    messages: [{ id: `message-${index}`, role: 'Assistant', kind: 'Final', occurredAtUtc: '2026-11-01T09:01:00Z',
      text: `Final report from ${index}`, isTruncated: false, artifacts: [] }],
  }))
  const fetcher = vi.fn(async () => Response.json({ sharing: 'Shared', status: 'Available', agents: members }))
  vi.stubGlobal('fetch', fetcher)
  try {
    render(<AgentWall workspaceId="workspace" taskId="task" sharingEnabled={null} lanes={[]} onBack={vi.fn()} />)
    const picker = await screen.findByRole('combobox', { name: 'Agent conversation' })
    const report = await screen.findByText('Final report from 0')
    expect(within(picker).getAllByRole('option')).toHaveLength(32)
    expect(screen.getAllByText(/Final report from/)).toHaveLength(1)
    fireEvent.change(picker, { target: { value: 'child-25' } })
    expect(screen.getByText('Final report from 25')).toBeTruthy()
    expect(screen.getAllByText(/Final report from/)).toHaveLength(2)
    expect(screen.getByText('Final report from 0')).toBe(report)

    css.textContent = ''
    await act(async () => remeasure())
    expect(screen.getAllByText(/Final report from/)).toHaveLength(32)
    const another = screen.getByRole('region', { name: 'Agent 31 conversation and activity' })
    fireEvent.wheel(another)
    css.textContent = '.agent-wall__toolbar { --agent-wall-compact: 1; }'
    await act(async () => remeasure())
    expect(screen.getAllByText(/Final report from/)).toHaveLength(3)
    expect(screen.getByText('Final report from 0')).toBe(report)
    expect(screen.getByRole('region', { name: 'Agent 31 conversation and activity' })).toBe(another)
    expect(fetcher).toHaveBeenCalledTimes(1)
  } finally {
    css.remove()
  }
})
