import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectArchitectureFeed, readAgentFlowLight, readCaveInfo } from './api'
import { MachineActivityPage } from './MachineActivityPage'
import type { AgentFlowLightSnapshot, LiveArchitectureSnapshot, WorkspaceOverview } from './types'
import { acknowledgeFollowPublication, followStarsStorageKey } from './useFollowStars'
import { useWorkspaceOverview } from './useWorkspaceOverview'

vi.mock('./api', () => ({
  connectArchitectureFeed: vi.fn(),
  readAgentFlowLight: vi.fn(),
  readCaveInfo: vi.fn(),
}))

vi.mock('./useWorkspaceOverview', () => ({
  useWorkspaceOverview: vi.fn(),
}))

const activeWorkspace: WorkspaceOverview = {
  workspaceId: 'workspace-1',
  name: 'Architecture Engine',
  rootPath: 'C:\\Code\\Architecture Engine',
  isAvailable: true,
  lastSeenAtUtc: '2026-08-23T10:04:00Z',
  knownAgentCount: 1,
  activeAgentCount: 1,
  activeSubagentCount: 0,
  currentPhase: 'Editing',
  activitySummary: 'Editing App',
  lastActivityAtUtc: '2026-08-23T10:04:00Z',
  activityError: null,
}

const activeUpdate: LiveArchitectureSnapshot = {
  version: 4,
  observedAtUtc: '2026-08-23T10:04:00Z',
  refreshError: null,
  changedPaths: [],
  activityChanged: true,
  conversationChanged: false,
  snapshot: {
    metadata: {
      workspaceName: 'Architecture Engine',
      sourceKind: 'CodeGraph',
      providerId: 'codegraph',
      isLive: true,
      generatedAtUtc: '2026-08-23T10:04:00Z',
    },
    graph: {
      nodes: [{
        id: 'project:app',
        kind: 'Project',
        parentId: null,
        name: 'App',
        qualifiedName: 'src/App',
        description: null,
        categoryId: null,
        sourceLocations: [],
        tags: [],
      }],
      relations: [],
    },
    git: {
      status: 'Unavailable', baseline: null, worktree: null, files: [], nodes: [],
      unmappedFiles: [], error: null,
    },
    activity: {
      agents: [{
        agentId: 'session:task-1',
        agentType: 'main',
        isSubagent: false,
        state: 'Active',
        phase: 'Editing',
        summary: 'Editing App',
        hasObservedActivity: true,
        hasDeclaredScope: true,
        startedAtUtc: '2026-08-23T10:00:00Z',
        updatedAtUtc: '2026-08-23T10:04:00Z',
      }],
      nodes: [{
        agentId: 'session:task-1', nodeId: 'project:app', evidence: 'Observed',
        isDirect: true, updatedAtUtc: '2026-08-23T10:02:00Z', paths: ['src/App.tsx'],
      }],
      recentEdits: [{
        agentId: 'session:task-1', filePath: 'src/App.tsx', nodeIds: ['project:app'],
        observedAtUtc: '2026-08-23T10:03:00Z',
      }],
      latestInstruction: { id: 'prompt-1', observedAtUtc: '2026-08-23T10:00:00Z' },
      unmappedPaths: [],
      error: null,
    },
    conversation: {
      sharingEnabled: false,
      status: 'Disabled',
      messages: [],
      error: null,
      control: {
        state: 'Unavailable', sessionId: null, turnId: null, canSend: false,
        deliveries: [], error: null,
      },
    },
  },
}

let overviewState: ReturnType<typeof useWorkspaceOverview>
let feedUpdate: ((update: LiveArchitectureSnapshot) => void) | null

function lightSnapshot(workspaceId: string, agents: AgentFlowLightSnapshot['agents'] = [], shared = false): AgentFlowLightSnapshot {
  return { schemaVersion: 1, workspaceId, workspaceName: workspaceId, sourceMode: 'Live',
    generatedAtUtc: '2026-08-23T10:04:00Z', sourceUpdatedAtUtc: '2026-08-23T10:04:00Z', sourceStatus: 'Ready',
    error: null, totalAgentCount: agents.length, agents,
    mainGoal: { status: shared ? 'Ready' : 'Private', goal: null, retrievedAtUtc: null, error: null },
  }
}

const composeState = (label: string | null) => ({ label, startedAtUtc: activeWorkspace.lastActivityAtUtc, active: true, deliveries: [] })

beforeEach(() => {
  window.history.replaceState(null, '', '/activity')
  window.sessionStorage.clear()
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-23T10:06:00Z'))
  const storedValues = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => storedValues.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => storedValues.set(key, value)),
    removeItem: vi.fn((key: string) => storedValues.delete(key)),
    clear: vi.fn(() => storedValues.clear()),
  })
  overviewState = {
    hostName: 'NORWEGIANWOOD',
    workspaces: [],
    diagnostics: [],
    error: null,
    isLoading: false,
    refresh: vi.fn(),
  }
  feedUpdate = null
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: 'Trusted', cliStatus: 'Trusted' }) }))
  vi.mocked(useWorkspaceOverview).mockImplementation(() => overviewState)
  vi.mocked(readAgentFlowLight).mockImplementation(async (workspaceId) => lightSnapshot(workspaceId))
  vi.mocked(connectArchitectureFeed).mockImplementation(async (onUpdate) => {
    feedUpdate = onUpdate
    return () => undefined
  })
  vi.mocked(readCaveInfo).mockResolvedValue({
    viewerProtocolVersion: 1,
    usage: {
      status: 'Ready',
      summary: {
        lifetimeTokens: 1_000,
        peakDailyTokens: 500,
        longestRunningTurnSeconds: 120,
        currentStreakDays: 2,
        longestStreakDays: 4,
      },
      daily: [],
      rateLimits: [{
        limitId: 'codex', limitName: 'Codex', window: 'primary', usedPercent: 30,
        windowDurationMinutes: 10_080, resetsAtUtc: '2026-08-27T00:00:00Z',
      }],
      retrievedAtUtc: '2026-08-23T12:00:00Z',
      error: null,
    },
  })
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('MachineActivityPage', () => {
  it('shows a blocked shared goal once for its project and clears it as the Light feed changes', async () => {
    window.history.replaceState(null, '', '/activity?view=follow')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 2 }] }
    const agents: AgentFlowLightSnapshot['agents'] = ['a', 'b'].map((key) => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId: key.repeat(64), displayName: key,
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
    }))
    const goal = {
      status: 'Blocked' as const, objective: 'Resolve the blocked build. ' + 'Additional detail '.repeat(30),
      isTruncated: false, tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0, createdAt: 0, updatedAt: 0,
    }
    let mainGoal: AgentFlowLightSnapshot['mainGoal'] = { status: 'Ready', goal, retrievedAtUtc: null, error: null }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => ({ ...lightSnapshot(id, agents, true), mainGoal }))
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [] }))
    render(<MachineActivityPage />)

    const attention = await screen.findByRole('region', { name: 'Needs attention' })
    expect(within(attention).getAllByText('Goal blocked')).toHaveLength(1)
    const link = within(attention).getByRole('link', { name: 'View blocked goal for Architecture Engine' })
    expect(link.getAttribute('href')).toBe('/activity/light?workspace=workspace-1')
    expect(within(link).getByText(/Resolve the blocked build.*…$/)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Working now' })).getAllByRole('link')).toHaveLength(2)

    for (const status of ['Private', 'Unbound', 'Unavailable', 'Ready'] as const) {
      mainGoal = { ...mainGoal, status, goal: status === 'Ready' ? null : goal }
      const priorRequests = vi.mocked(readAgentFlowLight).mock.calls.length
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
      expect(readAgentFlowLight).toHaveBeenCalledTimes(priorRequests + 1)
      expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull()
      expect(screen.queryByText(/Resolve the blocked build/)).toBeNull()
    }
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
  })

  it('uses the phone home without loading full viewer controls and keeps quiet projects selectable', async () => {
    window.history.replaceState(null, '', '/')
    const quiet = { ...activeWorkspace, workspaceId: 'quiet', name: 'Quiet project', activeAgentCount: 0,
      knownAgentCount: 0, lastActivityAtUtc: null }
    overviewState = { ...overviewState, workspaces: [quiet] }
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [] }))
    render(<MachineActivityPage phoneHome />)
    expect(window.location.search).toBe('?view=follow')
    expect(await screen.findByText('No recent agent activity')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Follow agents' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Full view' }).getAttribute('href')).toBe('/activity?view=graph')
    expect(screen.queryByRole('button', { name: 'Graph' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open machine settings' })).toBeNull()
    expect(readCaveInfo).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'quiet' } })
    expect(await screen.findByText('No recent agent activity for Quiet project')).toBeTruthy()
  })

  it('offers a single lazy hook check when the only visible Follow evidence is unverified native chats', async () => {
    window.history.replaceState(null, '', '/activity?view=follow')
    const { workspaceId } = activeWorkspace
    const threadId = 'b7c3be27-d22a-4600-9bdd-5430eefb0ea9'
    const taskId = 'a'.repeat(64)
    const other = { route: { workspaceId, taskId: 'b'.repeat(64) }, workspaceName: activeWorkspace.name,
      declaredLabel: 'Verified owner', updatedAtUtc: activeWorkspace.lastActivityAtUtc }
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0, lastActivityAtUtc: null }] }
    let present = true
    let exact = false
    let verified = false
    let readCapture = async () => Response.json({ status: 'ReviewRequired', desktopStatus: 'ReviewRequired', cliStatus: 'Trusted' })
    vi.mocked(fetch).mockImplementation(async (input) => String(input) === '/api/activity/capture'
      ? readCapture()
      : Response.json({ available: true, captured: verified ? [other] : [], chats: present ? [{ threadId, directoryName: 'CAVE',
          declaredLabel: 'DEV', updatedAtUtc: activeWorkspace.lastActivityAtUtc, caveRoute: exact ? { workspaceId, taskId } : null,
        }] : [] }))
    const check = () => screen.queryByText('Check Codex hooks')
    const captureReads = () => vi.mocked(fetch).mock.calls.filter(([input]) => input === '/api/activity/capture').length
    const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
    render(<MachineActivityPage />)
    const section = await screen.findByRole('region', { name: 'Open in Codex' })
    expect(within(section).getByText('Activity unverified')).toBeTruthy()
    expect(within(section).getAllByText('Check Codex hooks')).toHaveLength(1)
    expect(screen.queryByText('No recent agent activity')).toBeNull()
    expect(captureReads()).toBe(0)
    const disclosure = within(section).getByText('Check Codex hooks').closest('details')!
    disclosure.open = true
    fireEvent(disclosure, new Event('toggle'))
    expect(await screen.findByText(/Codex Desktop · Review required/)).toBeTruthy()
    expect(screen.getByText('Codex CLI · Trusted.')).toBeTruthy()
    expect(captureReads()).toBe(1)
    let finishCapture!: (response: Response) => void
    readCapture = () => new Promise((resolve) => { finishCapture = resolve })
    const recheck = screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement
    fireEvent.click(recheck)
    expect(recheck.disabled).toBe(true)
    expect(screen.getByText('Checking Codex hooks…')).toBeTruthy()
    await act(async () => { finishCapture(new Response(null, { status: 503 })) })
    expect(await screen.findByText(/Could not check/)).toBeTruthy()
    expect(recheck.disabled).toBe(false)
    readCapture = async () => Response.json({ status: 'Trusted', desktopStatus: 'Trusted', cliStatus: 'Trusted' })
    fireEvent.click(recheck)
    expect(await screen.findByText('Codex Desktop · Trusted.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
    expect(disclosure.open).toBe(true)
    expect(captureReads()).toBe(3)

    verified = true
    await refresh()
    expect(screen.getByRole('link', { name: /Open Verified owner/ })).toBeTruthy()
    expect(check()).toBeNull()
    verified = false
    exact = true
    await refresh()
    expect(screen.getByRole('link', { name: 'Open DEV chat in Architecture Engine' })).toBeTruthy()
    expect(check()).toBeNull()
    present = false
    await refresh()
    expect(screen.getByText('No recent agent activity')).toBeTruthy()
    expect(check()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Starred' }))
    expect(check()).toBeNull()
    expect(captureReads()).toBe(3)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('offers fresh quiet projects from the healthy catalog without opening their feeds until selected', async () => {
    window.history.replaceState(null, '', '/activity?view=follow')
    const taskId = 'a'.repeat(64)
    const idle = { ...activeWorkspace, activeAgentCount: 0, lastActivityAtUtc: '2026-08-23T10:05:00Z',
      activitySummary: 'Do not show the catalog summary' }
    const represented = { ...idle, workspaceId: 'represented', name: 'Captured project' }
    const unrecent = [
      { ...idle, workspaceId: 'old', name: 'Old project', lastActivityAtUtc: '2026-08-23T09:00:00Z' },
      { ...idle, workspaceId: 'missing', name: 'Unavailable project', isAvailable: false },
      { ...idle, workspaceId: 'empty', name: 'No evidence project', knownAgentCount: 0 },
      { ...idle, workspaceId: 'failed', name: 'Failed project', activityError: 'Cannot read activity' },
    ]
    overviewState = { ...overviewState, workspaces: [activeWorkspace, ...unrecent] }
    const agent = { ...activeUpdate.snapshot.activity.agents[0], agentId: taskId, agentType: 'DEV', displayName: 'Main agent',
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null } as const
    let completed = false
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [completed
      ? { ...agent, state: 'Completed', phase: null, updatedAtUtc: idle.lastActivityAtUtc } : agent], true))
    let captured: unknown[] = []
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured }))
    let page = render(<MachineActivityPage />)
    const linkName = 'View recent activity in Architecture Engine'
    expect(await screen.findByRole('link', { name: 'Open DEV chat in Architecture Engine' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Recent projects' })).toBeNull()

    completed = true
    overviewState = { ...overviewState, workspaces: [idle, ...unrecent] }
    vi.mocked(readAgentFlowLight).mockClear()
    page.rerender(<MachineActivityPage />)
    const shortcut = await screen.findByRole('link', { name: linkName })
    expect(within(screen.getByRole('region', { name: 'Recent projects' })).getAllByRole('link')).toEqual([shortcut])
    expect(shortcut.getAttribute('href')).toBe('/activity?view=follow&workspace=workspace-1')
    expect(shortcut.querySelector('time')?.dateTime).toBe('2026-08-23T10:05:00.000Z')
    expect(screen.queryByText('No recent agent activity')).toBeNull()
    expect(screen.queryByText(idle.activitySummary)).toBeNull()
    expect(readAgentFlowLight).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find chats' }), { target: { value: 'mismatched' } })
    expect(screen.getByText('No chats or projects match your search.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find chats' }), { target: { value: 'architecture' } })
    fireEvent.click(screen.getByRole('link', { name: linkName }))
    const result = within(await screen.findByRole('region', { name: 'Recent' })).getByRole('link', { name: 'Open DEV chat in Architecture Engine' })
    expect(within(result).getByText('Finished')).toBeTruthy()
    expect(vi.mocked(readAgentFlowLight).mock.calls.map(([id]) => id)).toEqual(['workspace-1'])
    expect(screen.queryByRole('region', { name: 'Recent projects' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))

    page.unmount()
    page = render(<MachineActivityPage />)
    await screen.findByRole('region', { name: 'Recent' })
    window.history.back()
    const restored = await screen.findByRole('link', { name: linkName })
    await waitFor(() => expect(document.activeElement).toBe(restored))
    page.unmount()
    window.history.replaceState(null, '', '/activity?view=follow')
    captured = [{ route: { workspaceId: 'represented', taskId: 'b'.repeat(64) }, workspaceName: represented.name,
      declaredLabel: 'Captured owner', updatedAtUtc: idle.lastActivityAtUtc }]
    overviewState = { ...overviewState, workspaces: [idle, represented] }
    vi.mocked(readAgentFlowLight).mockClear()
    const fresh = render(<MachineActivityPage />)
    expect(await screen.findByRole('link', { name: 'Open Captured owner chat in Captured project' })).toBeTruthy()
    expect(screen.getByRole('link', { name: linkName })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'View recent activity in Captured project' })).toBeNull()
    expect(readAgentFlowLight).not.toHaveBeenCalled()
    overviewState = { ...overviewState, error: 'Catalog timed out' }
    fresh.rerender(<MachineActivityPage />)
    expect(screen.queryByRole('region', { name: 'Recent projects' })).toBeNull()
    overviewState = { ...overviewState, error: null }
    fresh.rerender(<MachineActivityPage />)
    expect(screen.getByRole('link', { name: linkName })).toBeTruthy()
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-08-23T10:36:00Z'))
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(screen.queryByRole('region', { name: 'Recent projects' })).toBeNull()
    expect(vi.mocked(fetch).mock.calls.every(([url]) => String(url).includes('/directory'))).toBe(true)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it.each([
    ['in-page Back', false],
    ['in-page Back', true],
    ['browser Back', true],
    ['Full view round trip', false],
  ] as const)('keeps the Follow list exact across projects and restores row focus with %s (reload %s)', async (back, reload) => {
    window.history.replaceState(null, '', '/activity?view=follow')
    const taskId = 'a'.repeat(64)
    const privateProject = { ...activeWorkspace, workspaceId: 'private', name: 'Private worktree' }
    overviewState = { ...overviewState, workspaces: [activeWorkspace, privateProject] }
    const shared = structuredClone(activeUpdate)
    Object.assign(shared.snapshot.activity.agents[0], {
      publicId: taskId, agentType: 'DEV', displayName: 'Same name', lastObservedActivity: 'Read the project files',
    })
    shared.snapshot.conversation.sharingEnabled = true
    vi.mocked(readAgentFlowLight).mockImplementation(async (workspaceId) => lightSnapshot(workspaceId, [{
      ...shared.snapshot.activity.agents[0], agentId: taskId, displayName: 'Same name',
      evidence: 'Observed', summaryEvidence: 'Declared', currentFocus: null, focusEvidence: null,
    }], workspaceId === 'workspace-1'))
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).includes('/directory')) return Response.json({ available: true, chats: [], captured: [], updates: [{
        route: { workspaceId: 'workspace-1', taskId }, role: 'Assistant', text: 'Exact shared report',
        occurredAtUtc: '2026-08-23T10:04:00Z', failedAtUtc: '2026-08-23T10:04:00Z',
      }] })
      return Response.json({ sharing: 'Legacy', status: 'Available', sourceMode: 'Live', replies: { canQueue: true, canSteer: false },
        compose: composeState('DEV'),
        agents: [{ id: taskId, parentId: null, displayName: 'DEV', status: 'Available', messages: [{ id: 'update', role: 'Assistant',
          kind: 'Final', occurredAtUtc: '2026-08-23T10:04:00Z', text: 'Exact shared report', isTruncated: false, artifacts: [] }] }],
      })
    })
    const view = render(<MachineActivityPage />)
    expect(await screen.findByText(/observed in more than one project/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open DEV chat/ })).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    const ambiguitySearch = screen.getByRole('searchbox', { name: 'Find chats' })
    ambiguitySearch.focus()
    fireEvent.keyDown(ambiguitySearch, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Open Chat aaaaaaaa in Architecture Engine' }))
    expect(window.location.search).toBe('?view=follow')

    const picker = screen.getByRole('combobox', { name: 'Project' })
    fireEvent.change(picker, { target: { value: 'private' } })
    expect(await screen.findByRole('link', { name: 'Open DEV chat in Private worktree' })).toBeTruthy()
    expect(screen.queryByText('Exact shared report')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull()

    fireEvent.change(picker, { target: { value: 'workspace-1' } })
    expect(await screen.findByText(/Exact shared report/)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Needs attention' })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
    fireEvent.click(screen.getByRole('link', { name: 'Open DEV chat in Architecture Engine' }))
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1&task=' + taskId)
    const heading = await screen.findByRole('heading', { name: /^DEV$/ })
    expect(document.activeElement).toBe(heading)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(await screen.findByRole('textbox', { name: 'Reply to DEV' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Queue reply to DEV' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Steer/ })).toBeNull()
    if (back === 'Full view round trip') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Reply to DEV' }), { target: { value: 'Unsent draft' } })
      fireEvent.click(screen.getByRole('link', { name: 'Full view' }))
      expect(window.location.search).toBe('?view=chats&workspace=workspace-1&task=' + taskId)
      expect((await screen.findByRole('textbox', { name: 'Reply to DEV' }) as HTMLTextAreaElement).value).toBe('Unsent draft')
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'DEV' }))
      window.history.back()
      await screen.findByRole('button', { name: 'Back to agents' })
      expect(window.location.search).toBe('?view=follow&workspace=workspace-1&task=' + taskId)
      expect((await screen.findByRole('textbox', { name: 'Reply to DEV' }) as HTMLTextAreaElement).value).toBe('Unsent draft')
      fireEvent.change(screen.getByRole('textbox', { name: 'Reply to DEV' }), { target: { value: '' } })
    }
    if (reload) {
      view.unmount()
      render(<MachineActivityPage />)
      expect(screen.getByRole('button', { name: 'Back to agents' })).toBeTruthy()
    }
    if (back === 'browser Back') window.history.back()
    else fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    const restored = await screen.findByRole('link', { name: 'Open DEV chat in Architecture Engine' })
    expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).value).toBe('workspace-1')
    await waitFor(() => expect(document.activeElement).toBe(restored))
  })

  it.each([
    ['?view=follow&workspace=workspace-1&task=main&starred=1&other=discard', 'Full view', '/activity?view=chats&workspace=workspace-1&task=main'],
    ['?view=chats&workspace=workspace-1&task=main&other=discard', 'Follow agents', '/activity?view=follow&workspace=workspace-1&task=main'],
    ['?view=follow&workspace=workspace-1&starred=1', 'Full view', '/activity?view=graph&workspace=workspace-1'],
    ['?view=chats&workspace=workspace-1', 'Follow agents', '/activity?view=follow&workspace=workspace-1'],
    ['?view=wall&workspace=workspace-1&task=main&subagent=child', 'Follow agents', '/activity?view=follow&workspace=workspace-1&task=main'],
    ['?view=wall&workspace=workspace-1', 'Follow agents', '/activity?view=follow&workspace=workspace-1'],
    ['?view=graph&workspace=workspace-1&agent=child&task=unrelated', 'Follow agents', '/activity?view=follow&workspace=workspace-1'],
    ['?view=follow&task=unscoped', 'Full view', '/activity?view=graph'],
    ['?view=chats', 'Follow agents', '/activity?view=follow'],
  ])('switches in the current document using only compatible activity routes from %s', (search, label, expected) => {
    window.history.replaceState(null, '', '/activity' + search)
    render(<MachineActivityPage />)
    const link = screen.getByRole('link', { name: label })
    expect(link.getAttribute('href')).toBe(expected)
    let nativeActivation = false
    document.addEventListener('click', (event) => {
      nativeActivation = !event.defaultPrevented
      event.preventDefault()
    }, { once: true })
    fireEvent.click(link, { ctrlKey: true })
    expect(nativeActivation).toBe(true)
    expect(window.location.search).toBe(search)
    expect(fireEvent.click(link)).toBe(false)
    expect(window.location.pathname + window.location.search).toBe(expected)
  })

  it.each(['idle', 'typing', 'edited and blurred', 'known route'] as const)(
    'returns to the exact Follow origin through a delayed unrelated project (%s)', async (interaction) => {
      window.history.replaceState(null, '', '/activity?view=follow')
      const taskId = 'a'.repeat(64)
      const slow = { ...activeWorkspace, workspaceId: 'slow', name: 'Slow project' }
      const otherTaskId = 'b'.repeat(64)
      const agent = { ...activeUpdate.snapshot.activity.agents[0], evidence: 'Observed' as const,
        currentFocus: null, focusEvidence: null, summaryEvidence: 'Observed' as const }
      const harbor = lightSnapshot(activeWorkspace.workspaceId, [{ ...agent, agentId: taskId, agentType: 'Harbor lead', displayName: 'Harbor lead' }])
      const mountain = lightSnapshot(slow.workspaceId, [{ ...agent, agentId: otherTaskId, agentType: 'Mountain lead', displayName: 'Mountain lead' }])
      const fastRoute = { workspaceId: activeWorkspace.workspaceId, taskId }
      let slowReads = 0
      let finishSlow!: (value: typeof mountain) => void
      overviewState = { ...overviewState, workspaces: [activeWorkspace, slow] }
      vi.mocked(readAgentFlowLight).mockImplementation(async (id) => id !== slow.workspaceId ? harbor
        : ++slowReads === 1 ? mountain : new Promise((resolve) => { finishSlow = resolve }))
      vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/directory')
        ? Response.json({ available: true, captured: [], updates: [], chats: interaction === 'known route' ? [{
          threadId: 'b36b51fc-0afe-4688-8909-468dfe98e4ac', directoryName: 'Harbor', declaredLabel: 'Harbor lead',
          updatedAtUtc: activeWorkspace.lastActivityAtUtc, caveRoute: fastRoute,
        }] : [] })
        : Response.json({ sharing: 'Shared', status: 'Available', agents: [], compose: composeState('Harbor lead') }))
      render(<MachineActivityPage />)
      const harborLink = () => screen.findByRole('link', { name: 'Open Harbor lead chat in Architecture Engine' })
      await screen.findByRole('link', { name: 'Open Mountain lead chat in Slow project' })
      fireEvent.click(await harborLink())
      await screen.findByRole('heading', { name: 'Harbor lead' })
      fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
      const origin = await harborLink()
      const search = screen.getByRole('searchbox', { name: 'Find chats' })
      if (interaction === 'known route') await waitFor(() => expect(document.activeElement).toBe(origin))
      else expect(document.activeElement).toBe(document.body)
      if (interaction === 'typing' || interaction === 'edited and blurred') {
        search.focus()
        fireEvent.change(search, { target: { value: 'Har' } })
        if (interaction === 'edited and blurred') search.blur()
      }
      await act(async () => finishSlow(mountain))
      expect(document.activeElement).toBe(interaction === 'typing' ? search
        : interaction === 'edited and blurred' ? document.body : origin)
      if (interaction === 'typing') expect((search as HTMLInputElement).value).toBe('Har')
    },
  )

  it('closes a Follow detail reached from Full to the scoped Follow list', () => {
    window.history.replaceState({ caveDetailOrigin: '?view=chats' }, '', '/activity?view=chats&workspace=workspace-1&task=main')
    render(<MachineActivityPage />)
    fireEvent.click(screen.getByRole('link', { name: 'Follow agents' }))
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1&task=main')
    fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1')
    expect(screen.getByRole('heading', { name: 'Follow agents' })).toBeTruthy()
  })

  it.each([false, true])('focuses the arriving Follow chat once and respects focus moved during its read (%s)', async (moved) => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=chats&workspace=workspace-1&task=${taskId}`)
    let finish!: (value: Response) => void
    const reply = () => Response.json({ sharing: 'Shared', status: 'Available', agents: [], compose: composeState('DEV') })
    vi.mocked(fetch).mockImplementationOnce(async () => reply())
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockImplementation(async () => reply())
    render(<MachineActivityPage />)
    await screen.findByRole('heading', { name: 'DEV' })
    fireEvent.click(screen.getByRole('link', { name: 'Follow agents' }))
    const back = screen.getByRole('button', { name: 'Back to agents' })
    if (moved) back.focus()
    await act(async () => finish(reply()))
    const heading = await screen.findByRole('heading', { name: 'DEV' })
    expect(document.activeElement).toBe(moved ? back : heading)
    back.focus()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(document.activeElement).toBe(back)
  })

  it.each(['follow', 'chats'])('keeps the exact name for the %s heading and reply when the visible prompt changes', async (view) => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=${view}&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const publication = { id: 'other-prompt', role: 'User', kind: 'Prompt', text: 'Newer prompt text',
      occurredAtUtc: activeWorkspace.lastActivityAtUtc, artifacts: [], isTruncated: false }
    const reply = (label: string | null) => Response.json({ sharing: 'Shared', status: 'Available', compose: composeState(label),
      replies: { canQueue: true, canSteer: false }, sharedPromptTitle: 'First shared title',
      agents: [{ id: taskId, parentId: null, displayName: 'Main agent', status: 'Available', messages: [publication] }],
    })
    vi.mocked(fetch).mockImplementationOnce(async () => reply('Release lead')).mockImplementationOnce(async () => reply(null))
    render(<MachineActivityPage />)
    expect(await screen.findByRole('heading', { name: 'Release lead' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Reply to Release lead' })).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByRole('heading', { name: 'First shared title' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Reply to First shared title' })).toBeTruthy()
  })

  it('ranks and dates each Follow row by the same eligible source of activity', async () => {
    const { workspaceId } = activeWorkspace
    const privateProject = { ...activeWorkspace, workspaceId: 'private', name: 'Private worktree' }
    overviewState = { ...overviewState, workspaces: [activeWorkspace, privateProject] }
    window.history.replaceState(null, '', '/activity?view=follow')
    const [older, newer, hidden] = ['a', 'b', 'c'].map((letter) => letter.repeat(64))
    const time = (minute: string) => `2026-08-23T10:${minute}:00.000Z`
    const agent = (taskId: string, label: string, updatedAtUtc: string): AgentFlowLightSnapshot['agents'][number] => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId: taskId, agentType: label, displayName: 'Main agent', updatedAtUtc,
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
      lastObservedActivity: 'Read project files',
    })
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => id === workspaceId ? lightSnapshot(id, [
      agent(older, 'DEV', time('04')), agent(newer, 'main', time('02')),
    ], true) : lightSnapshot(id, [agent(hidden, 'Private task', time('03'))]))
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [], updates: [
      { route: { workspaceId, taskId: older }, role: 'Assistant', text: 'Stale public message', occurredAtUtc: time('01') },
      { route: { workspaceId, taskId: newer }, role: 'Assistant', text: 'New public update', occurredAtUtc: time('05'),
        sharedPromptTitle: 'First shared title' },
      { route: { workspaceId: 'private', taskId: hidden }, role: 'Assistant', text: 'Ineligible private text', occurredAtUtc: time('06') },
    ] }))
    render(<MachineActivityPage />)
    await screen.findByText('New public update')
    const rows = within(screen.getByRole('region', { name: 'Working now' })).getAllByRole('link')
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Open First shared title chat in Architecture Engine', 'Open DEV chat in Architecture Engine', 'Open Private task chat in Private worktree',
    ])
    expect(rows.map((row) => row.querySelector('time')?.dateTime)).toEqual([time('05'), time('04'), time('03')])
    expect(rows[0].querySelector('time')?.textContent).toContain('Shared update')
    expect(rows[1].querySelector('time')?.textContent).toContain('Activity')
    expect(within(rows[1]).getByText('Last observed action')).toBeTruthy()
    expect(screen.queryByText('Stale public message')).toBeNull()
    expect(screen.queryByText('Ineligible private text')).toBeNull()
  })

  it('projects observed active descendants to their exact root without creating child chat rows', async () => {
    const { workspaceId } = activeWorkspace
    const [leadId, otherId, reviewerId, workerId, parallelId] = ['a', 'b', 'c', 'd', 'e'].map((id) => id.repeat(64))
    const time = (minute: string) => `2026-08-23T10:${minute}:00.000Z`
    const agent = (agentId: string, displayName: string, parentAgentId?: string): AgentFlowLightSnapshot['agents'][number] => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId, parentAgentId, displayName, agentType: displayName,
      isSubagent: parentAgentId !== undefined, state: 'Idle', phase: null, updatedAtUtc: time('00'),
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null, lastObservedActivity: `${displayName} action`,
    })
    const lead = { ...agent(leadId, 'Release lead'), updatedAtUtc: '2026-08-23T08:58:00.000Z' }
    const other = { ...agent(otherId, 'Other lead'), state: 'Active' as const, updatedAtUtc: time('02') }
    const reviewer = agent(reviewerId, 'Reviewer', leadId)
    const worker = { ...agent(workerId, 'Nested tester', reviewerId), state: 'Active' as const, updatedAtUtc: time('04') }
    const parallel = { ...agent(parallelId, 'Parallel reviewer', leadId), state: 'Active' as const, updatedAtUtc: time('05') }
    const ignored = [
      { ...agent('declared', 'Declared child', leadId), evidence: 'Declared' as const },
      agent('unbound', 'Unbound child', 'missing'),
      agent('cycle-a', 'Cycle A', 'cycle-b'), agent('cycle-b', 'Cycle B', 'cycle-a'),
      agent('behind-declared', 'Unverified path', 'declared'),
    ].map((child) => ({ ...child, state: 'Active' as const, updatedAtUtc: time('06') }))
    let current = [lead, other, reviewer, worker, ...ignored]
    let limited = false
    window.history.replaceState(null, '', '/activity?view=follow&workspace=' + workspaceId)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => ({ ...lightSnapshot(id, current), activeAncestryLimited: limited }))
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [], updates: [{
      route: { workspaceId, taskId: leadId }, role: 'Assistant', text: 'Private conversation excerpt', occurredAtUtc: time('06'),
    }] }))
    render(<MachineActivityPage />)

    const rootLink = { name: 'Open Release lead chat in Architecture Engine' }
    const fresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
    const working = await screen.findByRole('region', { name: 'Working now' })
    const root = within(working).getByRole('link', rootLink)
    expect(within(working).getAllByRole('link')).toHaveLength(2)
    expect(within(root).getByText('Nested tester working')).toBeTruthy()
    expect(within(root).getByText('Nested tester action')).toBeTruthy()
    expect(root.querySelector('time')?.dateTime).toBe(time('04'))
    expect(new URL(root.getAttribute('href')!, window.location.origin).searchParams.get('task')).toBe(leadId)
    expect(within(working).getAllByRole('link')[0]).toBe(root)
    expect(screen.queryByText(/Declared child action|Unbound child action|Cycle A action|Unverified path action/)).toBeNull()
    expect(screen.queryByText('Private conversation excerpt')).toBeNull()
    expect(vi.mocked(readAgentFlowLight)).toHaveBeenCalledWith(workspaceId, expect.any(AbortSignal), true)
    current = [...current, parallel]
    await fresh()
    expect(within(root).getByText('2 subagents working')).toBeTruthy()
    expect(within(root).getByText('Parallel reviewer action')).toBeTruthy()
    expect(root.querySelector('time')?.dateTime).toBe(time('05'))
    current = [lead, other, reviewer, { ...worker, state: 'Completed' },
      { ...parallel, state: 'Completed', updatedAtUtc: time('06'), lastObservedActivity: 'Finished the smoke tests' }, ...ignored]
    await fresh()
    const recent = await screen.findByRole('region', { name: 'Recent' })
    const finished = within(recent).getByRole('link', rootLink)
    expect(within(finished).getByText('Idle')).toBeTruthy()
    expect(within(finished).getByText('Finished the smoke tests')).toBeTruthy()
    expect(finished.querySelector('time')?.dateTime).toBe(time('06'))
    expect(screen.queryByText('2 subagents working')).toBeNull()
    current = [{ ...lead, state: 'Active', phase: 'Editing' }, ...current.slice(1)]
    await fresh()
    const activeParent = within(screen.getByRole('region', { name: 'Working now' })).getByRole('link', rootLink)
    expect(within(activeParent).getByText('Editing')).toBeTruthy()
    expect(within(activeParent).getByText('Finished the smoke tests')).toBeTruthy()
    current = [lead, ...current.slice(1)]
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-08-23T10:36:01Z'))
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(screen.queryByRole('link', rootLink)).toBeNull()
    current = []
    limited = true
    await fresh()
    const notice = 'Some active work in Architecture Engine is outside this view.'
    expect(screen.getAllByText(notice)).toHaveLength(1)
    expect(screen.queryByText('No recent agent activity for Architecture Engine')).toBeNull()
    limited = false
    await fresh()
    expect(screen.queryByText(notice)).toBeNull()
    expect(screen.getByText('No recent agent activity for Architecture Engine')).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('opens each crowded project’s existing Flow from All and restores its link on Back', async () => {
    const [first, second] = [activeWorkspace, { ...activeWorkspace, workspaceId: 'other-project', name: 'Second project' }]
    overviewState = { ...overviewState, workspaces: [first, second] }
    window.history.replaceState(null, '', '/activity?view=follow')
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => ({ ...lightSnapshot(id), activeAncestryLimited: true }))
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [] }))
    render(<MachineActivityPage />)
    const shortcut = (name: string) => screen.findByRole('link', { name: `Open full Flow for ${name}` })
    await shortcut(first.name)
    await shortcut(second.name)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()

    for (const target of [first, second]) {
      const link = await shortcut(target.name)
      const destination = `/activity?view=graph&workspace=${target.workspaceId}`
      expect(link.getAttribute('href')).toBe(destination)
      expect(link.closest('[role="status"]')?.textContent?.replace(/\s+/g, ' ').trim())
        .toBe(`Some active work in ${target.name} is outside this view.`)
      document.addEventListener('click', (event) => event.preventDefault(), { once: true })
      fireEvent.click(link, { ctrlKey: true })
      expect(window.location.search).toBe('?view=follow')
      vi.mocked(connectArchitectureFeed).mockClear()
      fireEvent.click(link)
      expect(window.location.pathname + window.location.search).toBe(destination)
      expect(vi.mocked(connectArchitectureFeed).mock.calls.map(([, , , id]) => id)).toEqual([target.workspaceId])
      act(() => window.history.back())
      const restored = await shortcut(target.name)
      await waitFor(() => expect(document.activeElement).toBe(restored))
      expect(window.location.search).toBe('?view=follow')
    }

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: first.workspaceId } })
    expect(await screen.findByText(`Some active work in ${first.name} is outside this view.`)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open full Flow for/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Full view' }).getAttribute('href')).toBe(`/activity?view=graph&workspace=${first.workspaceId}`)
  })

  it('names generic Follow chats from their exact shared prompts in the list and after a direct reload', async () => {
    const workspaceId = activeWorkspace.workspaceId
    const tasks = ['a', 'b', 'c', 'd'].map((key) => key.repeat(64))
    const [first, second, named, untitled] = tasks
    const titles = ['Trace the release pipeline', 'Check the documentation links']
    window.history.replaceState(null, '', '/activity?view=follow&workspace=' + workspaceId)
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: tasks.length }] }
    const shared = structuredClone(activeUpdate)
    shared.snapshot.activity.agents = tasks.map((taskId, index) => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId: `session:task-${index}`, publicId: taskId,
      agentType: taskId === named ? 'DEV' : 'main', displayName: 'Main agent',
    }))
    shared.snapshot.conversation.sharingEnabled = true
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, shared.snapshot.activity.agents.map((agent) => ({
      ...agent, agentId: agent.publicId!, displayName: agent.displayName!,
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
    })), true))
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).includes('/directory')) return Response.json({ available: true, chats: [],
        captured: [{ route: { workspaceId, taskId: first }, workspaceName: 'Architecture Engine',
          declaredLabel: null, updatedAtUtc: activeWorkspace.lastActivityAtUtc, sharedPromptTitle: titles[0] }],
        updates: [
          { route: { workspaceId, taskId: second }, sharedPromptTitle: titles[1] },
          { route: { workspaceId, taskId: named }, sharedPromptTitle: 'A shared prompt must never replace DEV' },
          { route: { workspaceId: 'sibling', taskId: untitled }, sharedPromptTitle: 'A title from another workspace' },
        ],
      })
      const taskId = new URL(String(input), window.location.origin).searchParams.get('task')!
      return Response.json({ sharing: 'Shared', status: 'Available', sourceMode: 'Live',
        sharedPromptTitle: titles[tasks.indexOf(taskId)] ?? null, replies: { canQueue: true, canSteer: false },
        agents: [{ id: taskId, parentId: null, displayName: 'Main agent', status: 'Available', messages: [] }],
      })
    })
    const list = render(<MachineActivityPage />)
    for (const [index, title] of titles.entries()) {
      const link = await screen.findByRole('link', { name: `Open ${title} chat in Architecture Engine` })
      expect(link.getAttribute('href')).toContain('task=' + tasks[index])
    }
    expect(screen.getByRole('link', { name: 'Open DEV chat in Architecture Engine' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Chat dddddddd chat in Architecture Engine' })).toBeTruthy()
    expect(screen.queryByText(/another workspace/)).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      '/api/agent-chat/directory?workspace=workspace-1&includeUpdates=true',
    ])

    list.unmount()
    vi.mocked(fetch).mockClear()
    window.history.replaceState(null, '', `/activity?view=follow&workspace=${workspaceId}&task=${second}`)
    render(<MachineActivityPage />)
    expect(await screen.findByRole('heading', { name: titles[1] })).toBeTruthy()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Reply to ' + titles[1] })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Queue reply to ' + titles[1] })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      `/api/agent-chat?workspace=${workspaceId}&task=${second}&compose=true`,
    ])
  })

  it('stars two exact copies of a task independently and reads only the saved projects in Starred', async () => {
    const taskId = 'a'.repeat(64)
    const sibling = { ...activeWorkspace, workspaceId: 'other', name: 'Other worktree', activeAgentCount: 0 }
    const quiet = { ...sibling, workspaceId: 'quiet', name: 'Quiet worktree' }
    overviewState = { ...overviewState, workspaces: [activeWorkspace, sibling, quiet] }
    window.history.replaceState(null, '', '/activity?view=follow&workspace=workspace-1')
    const shared = structuredClone(activeUpdate)
    Object.assign(shared.snapshot.activity.agents[0], { publicId: taskId, agentType: 'DEV' })
    shared.snapshot.conversation.sharingEnabled = true
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [{
      ...shared.snapshot.activity.agents[0], agentId: taskId, displayName: 'Main agent',
      agentType: id === sibling.workspaceId ? 'Review' : 'DEV', evidence: 'Observed', summaryEvidence: 'Observed',
      currentFocus: null, focusEvidence: null,
    }], true))
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/directory')
      ? Response.json({ available: true, chats: [], captured: [] })
      : Response.json({ sharing: 'Shared', status: 'Available', compose: composeState('DEV'), agents: [] }))
    const view = render(<MachineActivityPage />)
    const selectProject = (id: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: id } })
    const star = await screen.findByRole('button', { name: 'Star DEV in Architecture Engine' })
    fireEvent.click(star)
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1')
    selectProject(sibling.workspaceId)
    const siblingStar = await screen.findByRole('button', { name: 'Star Review in Other worktree' })
    expect(siblingStar.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(siblingStar)
    expect(JSON.parse(window.localStorage.getItem(followStarsStorageKey)!)).toEqual([
      { workspaceId: activeWorkspace.workspaceId, taskId }, { workspaceId: sibling.workspaceId, taskId },
    ])

    selectProject('')
    vi.mocked(readAgentFlowLight).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Starred' }))
    const dev = await screen.findByRole('link', { name: 'Open DEV chat in Architecture Engine' })
    const review = screen.getByRole('link', { name: 'Open Review chat in Other worktree' })
    expect(dev.getAttribute('href')).toBe(`/activity?view=follow&workspace=workspace-1&starred=1&task=${taskId}`)
    expect(review.getAttribute('href')).toBe(`/activity?view=follow&workspace=other&starred=1&task=${taskId}`)
    expect(vi.mocked(readAgentFlowLight).mock.calls.map(([id]) => id)).toEqual(['workspace-1', 'other'])
    expect(connectArchitectureFeed).not.toHaveBeenCalled()

    selectProject('quiet')
    expect(screen.getByText('No starred chats in Quiet worktree.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open DEV/ })).toBeNull()
    expect(vi.mocked(readAgentFlowLight).mock.calls.some(([id]) => id === 'quiet')).toBe(false)
    selectProject('workspace-1')
    fireEvent.click(await screen.findByRole('link', { name: 'Open DEV chat in Architecture Engine' }))
    expect(await screen.findByRole('heading', { name: 'DEV' })).toBeTruthy()
    view.unmount()
    render(<MachineActivityPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    const restored = await screen.findByRole('link', { name: 'Open DEV chat in Architecture Engine' })
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1&starred=1')
    expect(screen.getByRole('button', { name: 'Starred' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(restored))
  })

  it('lets a private star be removed using only the saved reference', async () => {
    const route = { workspaceId: activeWorkspace.workspaceId, taskId: 'b'.repeat(64) }
    const inactive = { ...activeWorkspace, activeAgentCount: 0 }
    overviewState = { ...overviewState, workspaces: [inactive] }
    window.history.replaceState(null, '', '/activity?view=follow&starred=1')
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify([route]))
    vi.mocked(fetch).mockResolvedValue(Response.json({ available: true, chats: [], captured: [] }))
    const view = render(<MachineActivityPage />)
    expect(await screen.findByText('Sharing off')).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      '/api/agent-chat/directory?workspace=workspace-1&includeUpdates=true',
    ])
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: /Open Chat bbbbbbbb/ })).toBeNull()
    const remove = screen.getByRole('button', { name: 'Remove star for Chat bbbbbbbb in Architecture Engine' })
    await act(async () => remove.focus())
    fireEvent.click(remove)
    expect(screen.getByText('No starred chats yet.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Starred' }))
    view.unmount()
    render(<MachineActivityPage />)
    expect(screen.getByText('No starred chats yet.')).toBeTruthy()
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce()
  })

  it('opens aged saved references on demand and keeps a missing reference removable after Back', async () => {
    const workspaceId = activeWorkspace.workspaceId
    const [retained, missing, privateTask, unavailableTask] = ['a', 'b', 'c', 'd'].map((id) => id.repeat(64))
    const idle = { ...activeWorkspace, activeAgentCount: 0 }
    overviewState = { ...overviewState, workspaces: [idle, { ...idle, workspaceId: 'private', name: 'Private project' },
      { ...idle, workspaceId: 'unavailable', name: 'Unavailable project', isAvailable: false },
    ] }
    window.history.replaceState(null, '', '/activity?view=follow&starred=1')
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify([{ workspaceId, taskId: retained }, { workspaceId, taskId: missing },
      { workspaceId: 'private', taskId: privateTask }, { workspaceId: 'unavailable', taskId: unavailableTask },
    ]))
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [], id === workspaceId))
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(String(input), window.location.origin)
      if (url.pathname.endsWith('/directory')) return Response.json({ available: true, chats: [], captured: [] })
      if (url.searchParams.get('task') !== retained) return new Response(null, { status: 404 })
      return Response.json({ sharing: 'Shared', status: 'Available', replies: { canQueue: false, canSteer: false },
        agents: [{ id: retained, parentId: null, status: 'Available', displayName: 'Main agent', messages: [{
          id: 'aged-final', kind: 'Final', role: 'Assistant', text: 'Retained exact reply',
          occurredAtUtc: '2026-08-23T07:20:00Z', artifacts: [], isTruncated: false,
        }] }],
      })
    })
    render(<MachineActivityPage />)
    const savedLink = (id: string) => ({ name: `Open Chat ${id.slice(0, 8)} in Architecture Engine` })
    const first = await screen.findByRole('link', savedLink(retained))
    expect(within(first).getByText('No recent activity')).toBeTruthy()
    expect(screen.getByText('Sharing off')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open Chat (cccccccc|dddddddd)/ })).toBeNull()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
    fireEvent.click(first)
    expect(await screen.findByText('Retained exact reply')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    const back = () => fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    back()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', savedLink(retained))))
    fireEvent.click(screen.getByRole('link', savedLink(missing)))
    expect(await screen.findByText('This chat is no longer available in CAVE.')).toBeTruthy()
    back()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', savedLink(missing))))
    fireEvent.click(screen.getByRole('button', { name: 'Remove star for Chat bbbbbbbb in Architecture Engine' }))
    expect(screen.queryByRole('link', savedLink(missing))).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it.each(['new', 'pre-upgrade'])('marks an exact %s star seen only after its shared message enters the viewport', async (starAge) => {
    const { workspaceId } = activeWorkspace
    const taskId = 'a'.repeat(64)
    const initial = { publicationId: '1'.repeat(64), occurredAtUtc: '2026-08-23T10:03:00Z' }
    const later = { publicationId: '2'.repeat(64), occurredAtUtc: '2026-08-23T10:05:00Z' }
    let directoryPublication = initial
    let detail: 'Error' | 'Private' | 'Shared' = 'Error'
    const cursorKey = `cave:follow:seen:v1:${workspaceId}:${taskId}`
    let observer: { element: Element; callback: IntersectionObserverCallback } | null = null
    vi.stubGlobal('IntersectionObserver', class {
      readonly callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) { this.callback = callback }
      observe(element: Element) { observer = { element, callback: this.callback } }
      disconnect() { if (observer?.callback === this.callback) observer = null }
    })
    const viewEntry = (intersects: boolean) => {
      const entry = { isIntersecting: intersects, intersectionRect: { width: intersects ? 100 : 0, height: intersects ? 30 : 0 } }
      observer?.callback([entry as IntersectionObserverEntry], {} as IntersectionObserver)
    }
    window.history.replaceState(null, '', '/activity?view=follow&workspace=workspace-1')
    if (starAge === 'pre-upgrade') window.localStorage.setItem(followStarsStorageKey, JSON.stringify([{ workspaceId, taskId }]))
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [{
      ...activeUpdate.snapshot.activity.agents[0], agentId: taskId, agentType: 'DEV', displayName: 'Main agent',
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
    }], true))
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).includes('/directory')) return Response.json({ available: true, chats: [], captured: [], updates: [{
        route: { workspaceId, taskId }, role: 'Assistant', text: 'Bounded excerpt', ...directoryPublication,
      }] })
      if (detail === 'Error') return new Response(null, { status: 503 })
      return Response.json({ sharing: detail, status: 'Available', compose: composeState('DEV'),
        latestPublication: { ...later, messageId: 'visible-final' },
        agents: [{ id: taskId, parentId: null, displayName: 'Main agent', status: 'Available', messages: [{
          id: 'visible-final', text: 'Exact final in the chat', kind: 'Final', role: 'Assistant',
          occurredAtUtc: later.occurredAtUtc, artifacts: [], isTruncated: false,
        }] }],
      })
    })
    render(<MachineActivityPage />)
    const target = { name: 'Open DEV chat in Architecture Engine' }
    await screen.findByRole('link', target)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledOnce())
    if (starAge === 'new') fireEvent.click(screen.getByRole('button', { name: 'Star DEV in Architecture Engine' }))
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(cursorKey) ?? 'null')).toEqual(initial))
    expect(screen.queryByText('New update')).toBeNull()

    directoryPublication = later
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(await screen.findByText('New update')).toBeTruthy()
    expect(JSON.parse(window.localStorage.getItem(cursorKey)!)).toEqual(initial)

    const open = () => fireEvent.click(screen.getByRole('link', target))
    const back = () => fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    open()
    expect(await screen.findByText('Reconnecting to the conversation feed…')).toBeTruthy()
    back()
    await screen.findByText('New update')
    detail = 'Private'
    open()
    expect(await screen.findByText('Conversation sharing is off.')).toBeTruthy()
    expect(observer).toBeNull()
    back()
    await screen.findByText('New update')
    detail = 'Shared'
    open()
    expect(await screen.findByText('Exact final in the chat')).toBeTruthy()
    await waitFor(() => expect(observer).toMatchObject({ element: expect.any(HTMLElement) }))
    viewEntry(false)
    expect(JSON.parse(window.localStorage.getItem(cursorKey)!)).toEqual(initial)
    viewEntry(true)
    expect(JSON.parse(window.localStorage.getItem(cursorKey)!)).toEqual(later)
    back()
    await screen.findByText('Bounded excerpt')
    expect(screen.queryByText('New update')).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('surfaces a new starred update before paginated work and returns to that row after reading', async () => {
    const workspaceId = 'workspace-1'
    const tasks = Array.from({ length: 12 }, (_, index) => index.toString(16).repeat(64))
    const route = { workspaceId, taskId: tasks[10] }
    const initial = { publicationId: 'c'.repeat(64), occurredAtUtc: '2026-08-23T10:00:00Z' }
    const later = { publicationId: 'd'.repeat(64), occurredAtUtc: '2026-08-23T10:04:00Z' }
    window.history.replaceState(null, '', `/activity?view=follow&workspace=${workspaceId}&starred=1`)
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify(tasks.map((taskId) => ({ workspaceId, taskId }))))
    window.localStorage.setItem(`cave:follow:seen:v1:${workspaceId}:${route.taskId}`, JSON.stringify(initial))
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, tasks.map((agentId, index) => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId, agentType: index === 10 ? 'Last finished' : `Working agent ${index}`,
      displayName: 'Main agent', evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
      state: index === 10 ? 'Completed' : 'Active',
    })), true))
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/directory')
      ? Response.json({ available: true, chats: [], captured: [], updates: [{ route, ...later,
        role: 'Assistant', text: 'New shared reply from the finished chat',
      }] }) : Response.json({ sharing: 'Shared', status: 'Available', compose: composeState('Last finished'), agents: [] }))
    render(<MachineActivityPage />)
    const name = 'Open Last finished chat in Architecture Engine'
    const updates = await screen.findByRole('region', { name: 'New updates' })
    const link = within(updates).getByRole('link', { name })
    expect(within(updates).getByText('Finished')).toBeTruthy()
    expect(screen.getAllByRole('link', { name })).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: 'Working now' })).getAllByRole('link')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Show more agents' })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'Working agent 9' } })
    expect(await screen.findByRole('link', { name: 'Open Working agent 9 chat in Architecture Engine' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'New updates' })).toBeNull()
    fireEvent.keyDown(search, { key: 'Escape' })
    fireEvent.click(screen.getByRole('link', { name: link.getAttribute('aria-label')! }))
    await screen.findByRole('heading', { name: 'Last finished' })
    acknowledgeFollowPublication(route, later)
    fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    const recent = await screen.findByRole('region', { name: 'Recent' })
    expect(screen.queryByRole('region', { name: 'New updates' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(within(recent).getByRole('link', { name })))
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('shows a directory outage without acknowledging starred updates or hiding safe live rows', async () => {
    const workspaceId = 'workspace-1'
    const taskId = 'a'.repeat(64)
    const capturedId = 'b'.repeat(64)
    const baseline = { publicationId: 'c'.repeat(64), occurredAtUtc: '2026-08-23T10:00:00Z' }
    const cursor = `cave:follow:seen:v1:${workspaceId}:${taskId}`
    window.history.replaceState(null, '', `/activity?view=follow&workspace=${workspaceId}&starred=1`)
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify([taskId, capturedId].map((id) => ({ workspaceId, taskId: id }))))
    window.localStorage.setItem(cursor, JSON.stringify(baseline))
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [{
      ...activeUpdate.snapshot.activity.agents[0], agentId: taskId, agentType: 'DEV', displayName: 'Main agent',
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
    }], true))
    let offline = false
    vi.mocked(fetch).mockImplementation(async () => offline ? new Response(null, { status: 503 }) : Response.json({
      available: false, chats: [], captured: [{ route: { workspaceId, taskId: capturedId }, workspaceName: 'Architecture Engine',
        declaredLabel: 'Captured task', updatedAtUtc: activeWorkspace.lastActivityAtUtc,
      }], updates: [{ route: { workspaceId, taskId }, role: 'Assistant', text: 'A public update',
        occurredAtUtc: activeWorkspace.lastActivityAtUtc, publicationId: 'd'.repeat(64),
      }],
    }))
    render(<MachineActivityPage />)
    const warning = 'Shared chat updates are temporarily unavailable.'
    const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
    await screen.findByText('New update')
    expect(screen.getByRole('link', { name: 'Open Captured task chat in Architecture Engine' })).toBeTruthy()
    expect(screen.queryByText(warning)).toBeNull()
    offline = true
    await refresh()
    expect((await screen.findByText(warning)).getAttribute('role')).toBe('status')
    expect(screen.getByRole('link', { name: 'Open DEV chat in Architecture Engine' })).toBeTruthy()
    expect(screen.queryByText('New update')).toBeNull()
    expect(screen.queryByText('A public update')).toBeNull()
    expect(window.localStorage.getItem(cursor)).toBe(JSON.stringify(baseline))
    offline = false
    await refresh()
    expect(await screen.findByText('New update')).toBeTruthy()
    expect(screen.queryByText(warning)).toBeNull()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
  })

  it('shows pending reply states only on the exact starred context without marking a publication', async () => {
    const taskId = 'a'.repeat(64)
    const north = { ...activeWorkspace, workspaceId: 'north', name: 'North' }
    const south = { ...activeWorkspace, workspaceId: 'south', name: 'South' }
    const baseline = { publicationId: 'c'.repeat(64), occurredAtUtc: '2026-08-23T10:00:00Z' }
    const cursor = `cave:follow:seen:v1:north:${taskId}`
    window.history.replaceState(null, '', '/activity?view=follow&starred=1')
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify([north, south].map(({ workspaceId }) => ({ workspaceId, taskId }))))
    window.localStorage.setItem(cursor, JSON.stringify(baseline))
    overviewState = { ...overviewState, workspaces: [north, south] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [{
      ...activeUpdate.snapshot.activity.agents[0], agentId: taskId, agentType: 'DEV', displayName: 'Main agent',
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
    }], true))
    let state: 'Queued' | 'Running' | null = 'Queued'
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, chats: [], captured: [], updates: state ? [{
      route: { workspaceId: 'north', taskId }, role: null, text: null, occurredAtUtc: null, publicationId: null, pendingReplyState: state,
    }] : [] }))
    render(<MachineActivityPage />)
    const northLink = await screen.findByRole('link', { name: 'Open DEV chat in North' })
    expect(within(northLink).getByText('Reply queued')).toBeTruthy()
    expect(within(northLink).getByText('Editing')).toBeTruthy()
    expect(within(screen.getByRole('link', { name: 'Open DEV chat in South' })).queryByText(/Reply queued|Reply delivering/)).toBeNull()
    const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
    state = 'Running'
    await refresh()
    expect(within(northLink).getByText('Reply delivering')).toBeTruthy()
    state = null
    await refresh()
    expect(screen.queryByText(/Reply queued|Reply delivering|New update/)).toBeNull()
    expect(window.localStorage.getItem(cursor)).toBe(JSON.stringify(baseline))
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
  })

  it('keeps keyboard focus on the exact chat link or star when activity changes groups', async () => {
    window.history.replaceState(null, '', '/activity?view=follow')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    let state: 'Active' | 'Idle' = 'Active'
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [{
      ...activeUpdate.snapshot.activity.agents[0], agentId: 'a'.repeat(64), agentType: 'DEV', displayName: 'Main agent',
      evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null, state,
    }], true))
    vi.mocked(fetch).mockResolvedValue(Response.json({ available: true, chats: [], captured: [] }))
    render(<MachineActivityPage />)
    const open = { name: 'Open DEV chat in Architecture Engine' }
    const star = { name: 'Star DEV in Architecture Engine' }
    const switchState = async (next: typeof state) => {
      state = next
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    }
    const working = await screen.findByRole('region', { name: 'Working now' })
    await act(async () => within(working).getByRole('link', open).focus())
    await switchState('Idle')
    const recent = await screen.findByRole('region', { name: 'Recent' })
    expect(document.activeElement).toBe(within(recent).getByRole('link', open))
    await act(async () => within(recent).getByRole('button', star).focus())
    await switchState('Active')
    expect(document.activeElement).toBe(within(screen.getByRole('region', { name: 'Working now' })).getByRole('button', star))
    const project = screen.getByRole('combobox', { name: 'Project' })
    await act(async () => project.focus())
    await switchState('Idle')
    expect(document.activeElement).toBe(project)
  })

  it.each([0, 1])('reveals pages without opening a chat and moves focus only for keyboard activation (%d)', async (detail) => {
    const project = activeWorkspace.workspaceId
    window.history.replaceState(null, '', `/activity?view=follow&workspace=${project}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id,
      Array.from({ length: 32 }, (_, index) => ({
        ...activeUpdate.snapshot.activity.agents[0], agentId: index.toString(16).padStart(64, '0'),
        agentType: `Paging ${index + 1}`, displayName: 'Main agent', evidence: 'Observed',
        summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
      })), true))
    vi.mocked(fetch).mockResolvedValue(Response.json({ available: true, chats: [], captured: [] }))
    render(<MachineActivityPage />)
    const more = await screen.findByRole('button', { name: 'Show more agents' })
    const group = within(screen.getByRole('region', { name: 'Working now' }))
    expect(group.getAllByRole('link')).toHaveLength(8)
    for (const first of [9, 17, 25]) {
      more.focus()
      fireEvent.click(more, { detail })
      const row = group.getByRole('link', { name: `Open Paging ${first} chat in Architecture Engine` })
      expect(group.getAllByRole('link')).toHaveLength(first + 7)
      if (detail === 0) expect(document.activeElement).toBe(row)
      else if (first < 25) expect(document.activeElement).toBe(more)
      else expect(document.activeElement).not.toBe(row)
      expect(window.location.search).toBe(`?view=follow&workspace=${project}`)
    }
    expect(screen.queryByRole('button', { name: 'Show more agents' })).toBeNull()
    expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input).includes('/directory'))).toBe(true)
  })

  it('finds chats before paging and keeps the query inside exact project and Starred navigation', async () => {
    const project = activeWorkspace.workspaceId
    const quiet = { ...activeWorkspace, workspaceId: 'quiet', name: 'Quiet worktree', activeAgentCount: 0 }
    overviewState = { ...overviewState, workspaces: [activeWorkspace, quiet] }
    window.history.replaceState(null, '', '/activity?view=follow&workspace=' + project)
    const target = 'deadbeef' + '0'.repeat(56)
    const shared = structuredClone(activeUpdate)
    Object.assign(shared.snapshot.activity.agents[0], { publicId: target, agentType: 'Night audit' })
    shared.snapshot.conversation.sharingEnabled = true
    const template = shared.snapshot.activity.agents[0]
    const title = 'Open Night audit chat in Architecture Engine'
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, id === 'quiet' ? [] :
      Array.from({ length: 18 }, (_, index) => ({ ...template, displayName: 'Main agent',
        agentId: index === 17 ? target : index.toString(16).padStart(64, '0'), agentType: index === 17 ? 'Night audit' : `Batch ${index + 1}`,
        evidence: 'Observed', summaryEvidence: 'Observed', currentFocus: null, focusEvidence: null,
        lastObservedActivity: 'Activity-only text',
      })), true))
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/directory')
      ? Response.json({ available: true, chats: [], captured: [] })
      : Response.json({ sharing: 'Shared', status: 'Available', compose: composeState('Night audit'), agents: [] }))
    const view = render(<MachineActivityPage />)
    await screen.findByRole('button', { name: 'Show more agents' })
    expect(screen.queryByRole('link', { name: title })).toBeNull()
    const search = screen.getByRole('searchbox', { name: 'Find chats' }) as HTMLInputElement
    expect(search.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+F Meta+Shift+F')
    const projectPicker = screen.getByRole('combobox', { name: 'Project' })
    projectPicker.focus()
    expect(fireEvent.keyDown(projectPicker, { key: 'f', ctrlKey: true })).toBe(true)
    expect(document.activeElement).toBe(projectPicker)
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.append(dialog)
    try {
      expect(fireEvent.keyDown(projectPicker, { key: 'F', ctrlKey: true, shiftKey: true })).toBe(true)
      expect(document.activeElement).toBe(projectPicker)
    } finally { dialog.remove() }
    expect(fireEvent.keyDown(projectPicker, { key: 'F', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'ENGINE niGht' } })
    const match = await screen.findByRole('link', { name: title })
    expect(fireEvent.keyDown(search, { key: 'ArrowDown', shiftKey: true })).toBe(true)
    expect(document.activeElement).toBe(search)
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(match)
    expect(screen.queryByRole('button', { name: 'Show more agents' })).toBeNull()
    expect(window.location.search).toBe('?view=follow&workspace=workspace-1')
    expect(window.localStorage.getItem('cave:chat-search:follow')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      '/api/agent-chat/directory?workspace=workspace-1&includeUpdates=true',
    ])
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    fireEvent.click(match)
    await screen.findByRole('heading', { name: 'Night audit' })
    view.unmount()
    render(<MachineActivityPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    const restored = await screen.findByRole('link', { name: title })
    const restoredInput = screen.getByRole('searchbox', { name: 'Find chats' }) as HTMLInputElement
    expect(restoredInput.value).toBe('ENGINE niGht')
    await waitFor(() => expect(document.activeElement).toBe(restored))
    fireEvent.click(screen.getByRole('button', { name: 'Star Night audit in Architecture Engine' }))
    fireEvent.click(screen.getByRole('button', { name: 'Starred' }))
    await screen.findByRole('link', { name: title })
    fireEvent.change(restoredInput, { target: { value: 'activity-only' } })
    expect(await screen.findByText('No chats match your search.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(restoredInput.value).toBe('')
    expect(document.activeElement).toBe(restoredInput)
    fireEvent.click(screen.getByRole('button', { name: 'Starred' }))
    fireEvent.change(restoredInput, { target: { value: 'Night audit' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'quiet' } })
    expect(await screen.findByText('No recent agent activity for Quiet worktree')).toBeTruthy()
    expect(screen.queryByText('No chats match your search.')).toBeNull()
  })

  it('searches desktop titles and directory IDs without remounting tiles or changing their drafts or receipts', async () => {
    window.history.replaceState(null, '', '/activity?view=chats&workspace=workspace-1')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 2 }] }
    const first = 'a'.repeat(64)
    const second = 'b'.repeat(64)
    const shared = structuredClone(activeUpdate)
    shared.snapshot.conversation.sharingEnabled = true
    shared.snapshot.activity.agents[0].publicId = first
    shared.snapshot.activity.agents.push({ ...shared.snapshot.activity.agents[0], agentId: 'session:task-2', publicId: second })
    const uuid = '87654321-0123-4567-8999-000000000001'
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/directory')) return Response.json({ available: true, chats: [{
        threadId: uuid, directoryName: 'Current worktree', declaredLabel: 'Release review', updatedAtUtc: activeWorkspace.lastActivityAtUtc,
      }, {
        threadId: '01000000-0123-4567-8999-000000000001', directoryName: 'Current worktree',
        declaredLabel: 'CAVE Test', updatedAtUtc: activeWorkspace.lastActivityAtUtc,
        caveRoute: { workspaceId: 'workspace-1', taskId: first },
      }, {
        threadId: '02000000-0123-4567-8999-000000000001', directoryName: 'Another worktree',
        declaredLabel: 'Wrong workspace', updatedAtUtc: activeWorkspace.lastActivityAtUtc,
        caveRoute: { workspaceId: 'workspace-2', taskId: second },
      }], captured: [] })
      if (init?.method === 'POST') return Response.json({ messageId: 'delivery', state: 'Queued' })
      const id = new URL(String(input), window.location.origin).searchParams.get('task')!
      return Response.json({ sharing: 'Shared', status: 'Available', replies: { canQueue: true, canSteer: false },
        agents: [{ id, parentId: null, displayName: 'Main agent', status: 'Available', messages: [{
          id: 'prompt', kind: 'Prompt', role: 'User', text: id === first ? 'Check release' : 'Review notes',
          occurredAtUtc: activeWorkspace.lastActivityAtUtc, artifacts: [], isTruncated: false,
        }, { id: 'reply', kind: 'Final', role: 'Assistant', text: 'Message body only',
          occurredAtUtc: activeWorkspace.lastActivityAtUtc, artifacts: [], isTruncated: false }] }],
      })
    })
    render(<MachineActivityPage />)
    await act(async () => feedUpdate?.(shared))
    const firstPane = await screen.findByRole('article', { name: 'CAVE Test' })
    const secondPane = await screen.findByRole('article', { name: 'Review notes' })
    const firstDraft = within(firstPane).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(firstDraft, { target: { value: 'Keep this draft' } })
    fireEvent.change(within(secondPane).getByRole('textbox'), { target: { value: 'Send this fixture' } })
    fireEvent.click(within(secondPane).getByRole('button', { name: 'Queue reply to Review notes' }))
    await within(secondPane).findByText('Waiting for Codex to pick up your reply.')
    const requested = vi.mocked(fetch).mock.calls.length
    const search = screen.getByRole('searchbox', { name: 'Find chats' })
    await act(async () => { firstDraft.focus(); firstDraft.setSelectionRange(2, 7) })
    expect(fireEvent.keyDown(firstDraft, { key: 'F', metaKey: true, shiftKey: true })).toBe(true)
    expect(document.activeElement).toBe(firstDraft)
    expect([firstDraft.selectionStart, firstDraft.selectionEnd]).toEqual([2, 7])
    await act(async () => firstDraft.blur())
    expect(fireEvent.keyDown(document.body, { key: 'F', metaKey: true, shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'ENGINE review notes' } })
    expect(screen.getByRole('article', { name: 'Review notes' })).toBe(secondPane)
    expect(firstPane.hidden).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(within(secondPane).getByRole('button', { name: 'Expand Review notes' }))
    fireEvent.change(search, { target: { value: '87654321' } })
    const native = screen.getByRole('link', { name: 'Open Release review in Codex' })
    search.focus()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(native)
    expect(native.getAttribute('href')).toBe('codex://threads/' + uuid)
    expect(window.location.search).toBe('?view=chats&workspace=workspace-1')
    expect(firstPane.hidden).toBe(true)
    fireEvent.change(search, { target: { value: 'Message body only' } })
    expect(await screen.findByText('No chats match your search.')).toBeTruthy()
    search.focus()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(true)
    expect(document.activeElement).toBe(search)
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requested)
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.getByRole('article', { name: 'Review notes' })).toBe(secondPane)
    expect(firstDraft.value).toBe('Keep this draft')
    expect(within(secondPane).getByText('Waiting for Codex to pick up your reply.')).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requested + 1)
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toContain(`task=${first}`)
    fireEvent.change(search, { target: { value: 'CAVE Test Check release' } })
    expect(screen.getByRole('article', { name: 'CAVE Test' })).toBe(firstPane)
    expect(secondPane.hidden).toBe(true)
    fireEvent.click(within(firstPane).getByRole('button', { name: 'Expand CAVE Test' }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    fireEvent.click(within(firstPane).getByRole('button', { name: 'Restore chat grid' }))
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('CAVE Test Check release')
  })

  it('wakes the Follow directory and Light reads on online without marking a failed read available', async () => {
    window.history.replaceState(null, '', '/activity?view=follow&workspace=workspace-1&starred=1')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0 }] }
    const taskId = 'b'.repeat(64)
    const workspaceId = 'workspace-1'
    window.localStorage.setItem(followStarsStorageKey, JSON.stringify([{ workspaceId, taskId }]))
    let lightReady!: (value: AgentFlowLightSnapshot) => void
    let directoryReady!: (value: Response) => void
    vi.mocked(readAgentFlowLight).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise((resolve) => { lightReady = resolve }))
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise((resolve) => { directoryReady = resolve }))
    const view = render(<MachineActivityPage />)
    await screen.findByText('Unavailable')
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))
    })
    expect(vi.mocked(readAgentFlowLight)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Unavailable')).toBeTruthy()
    await act(async () => {
      lightReady(lightSnapshot(workspaceId, [], true))
      directoryReady(Response.json({ available: true, chats: [], captured: [{
        route: { workspaceId, taskId }, declaredLabel: 'Restored chat', workspaceName: 'Architecture Engine',
        updatedAtUtc: activeWorkspace.lastActivityAtUtc,
      }] }))
    })
    expect(await screen.findByRole('link', { name: 'Open Restored chat chat in Architecture Engine' })).toBeTruthy()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    view.unmount()
    window.dispatchEvent(new Event('online'))
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(readAgentFlowLight)).toHaveBeenCalledTimes(2)
  })

  it('keeps an uncertain exact reply through reload and recovers a confirmed receipt by ID', async () => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=follow&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    let outcome: 'lost' | 'rejected' | 'confirmed' = 'lost'
    let delivery: { messageId: string; state: 'Queued' | 'Completed'; error: null } | null = null
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      if (init?.method === 'POST') {
        if (outcome === 'lost') {
          delivery = { messageId: 'possibly-this-one', state: 'Queued', error: null }
          throw new TypeError('Failed to fetch')
        }
        if (outcome === 'rejected') return Response.json({ detail: 'The current task rejected that reply.' }, { status: 409 })
        delivery = { messageId: 'confirmed-this-one', state: 'Completed', error: null }
        return Response.json({ messageId: delivery.messageId, state: 'Queued' }, { status: 202 })
      }
      return Response.json({ sharing: 'Shared', status: 'Available', agents: [],
        replies: { canQueue: true, canSteer: false }, compose: { ...composeState('DEV'), deliveries: delivery ? [delivery] : [] },
      })
    })
    const form = () => screen.getByRole('textbox', { name: 'Reply to DEV' }) as HTMLTextAreaElement
    const queue = () => screen.getByRole('button', { name: 'Queue reply to DEV' }) as HTMLButtonElement
    const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
    const initial = render(<MachineActivityPage />)
    await screen.findByRole('textbox', { name: 'Reply to DEV' })
    const draft = 'A reply with an uncertain outcome.'
    fireEvent.change(form(), { target: { value: draft } })
    fireEvent.click(queue())
    expect(await screen.findByText(/couldn’t confirm this submission/)).toBeTruthy()
    expect(await screen.findByText(/A reply is queued for this chat/)).toBeTruthy()
    expect(screen.queryByText('Failed to fetch')).toBeNull()
    expect(writes()).toHaveLength(1)
    delivery = { messageId: 'possibly-this-one', state: 'Completed', error: null }
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByText('Last chat reply delivered.')).toBeTruthy()
    expect(queue().disabled).toBe(true)
    expect(form().value).toBe(draft)
    initial.unmount()
    const reloaded = render(<MachineActivityPage />)
    expect(await screen.findByText(/couldn’t confirm this submission/)).toBeTruthy()
    expect(screen.getByText('Last chat reply delivered.')).toBeTruthy()
    expect(screen.queryByText('Reply delivered.')).toBeNull()
    expect(form().value).toBe(draft)
    fireEvent.click(screen.getByRole('button', { name: 'Enable retry' }))
    expect(writes()).toHaveLength(1)
    expect(document.activeElement).toBe(form())
    outcome = 'rejected'
    fireEvent.click(queue())
    expect(await screen.findByText('The current task rejected that reply.')).toBeTruthy()
    expect(screen.queryByText(/couldn’t confirm this submission/)).toBeNull()
    expect(form().value).toBe(draft)
    outcome = 'confirmed'
    fireEvent.click(queue())
    expect(await screen.findByText('Reply delivered.')).toBeTruthy()
    expect(form().value).toBe('')
    expect(writes()).toHaveLength(3)
    reloaded.unmount()
    render(<MachineActivityPage />)
    expect(await screen.findByText('Reply delivered.')).toBeTruthy()
    expect(writes()).toHaveLength(3)
  })

  it.each(['follow', 'chats'] as const)('shows the durable unconfirmed receipt in the exact %s pane after remount', async (view) => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=${view}&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const delivery = { messageId: 'uncertain', state: 'Failed', outcomeUnconfirmed: true,
      error: 'Check the exact chat in Codex before sending this reply again.' }
    vi.mocked(fetch).mockImplementation(async () => Response.json({ sharing: 'Shared', status: 'Available', agents: [],
      replies: { canQueue: true, canSteer: false }, compose: { ...composeState('DEV'), deliveries: [delivery] },
    }))
    const first = render(<MachineActivityPage />)
    const label = 'Delivery unconfirmed. Check the exact chat in Codex before sending this reply again.'
    expect(await screen.findByText(label)).toBeTruthy()
    first.unmount()
    const reloaded = render(<MachineActivityPage />)
    expect(await screen.findByText(label)).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    reloaded.unmount()
  })

  it('offers a reply only on explicit active pickup and distinguishes claim from confirmation', async () => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=follow&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    let state: 'Queued' | 'Running' | 'Completed' | null = null
    let supportsPickup = true
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      if (init?.method === 'POST') {
        state = 'Queued'
        return Response.json({ messageId: 'offered', state: 'Queued' }, { status: 202 })
      }
      return Response.json({ sharing: 'Shared', status: 'Available', agents: [],
        replies: { canQueue: true, canSteer: false, canPickUpWhileWorking: supportsPickup },
        compose: { ...composeState('DEV'), deliveries: state ? [{
          messageId: 'offered', state, activePickup: state !== 'Queued', activePickupRequested: state === 'Queued',
        }] : [] },
      })
    })
    render(<MachineActivityPage />)
    const draft = await screen.findByRole('textbox', { name: 'Reply to DEV' })
    fireEvent.change(draft, { target: { value: 'Please read this during the current turn.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Offer reply to DEV during this turn' }))
    const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(writes()).toHaveLength(1)
    expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({
      text: 'Please read this during the current turn.', pickupWhileWorking: true,
    })
    expect(await screen.findByText('Codex may ask you to approve CAVE’s pickup tools. The reply stays queued if pickup is unavailable.')).toBeTruthy()
    state = 'Running'
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByRole('button', { name: 'Claimed · Reply details for DEV' })).toBeTruthy()
    state = 'Completed'
    supportsPickup = false
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByRole('button', { name: 'Received · Reply details for DEV' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Offer reply to DEV during this turn' })).toBeNull()
    expect(writes()).toHaveLength(1)
  })

  it('parks the machine catalog in exact desktop Chats and resumes on the grid', async () => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=chats&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(fetch).mockImplementation(async () => Response.json({ sharing: 'Shared', status: 'Available', agents: [],
      compose: composeState('DEV'),
    }))
    render(<MachineActivityPage />)
    expect(await screen.findByRole('heading', { name: 'DEV' })).toBeTruthy()
    expect(vi.mocked(useWorkspaceOverview)).toHaveBeenLastCalledWith({ pauseRecurring: true })
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat grid' }))
    expect(vi.mocked(useWorkspaceOverview)).toHaveBeenLastCalledWith({ pauseRecurring: false })
  })

  it('lets plain Return make a new line in the touch Follow composer and queues by button', async () => {
    const taskId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=follow&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(matchMedia).mockImplementation((query) => ({
      matches: query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList)
    vi.mocked(fetch).mockImplementation(async (_input, init) => init?.method === 'POST'
      ? Response.json({ messageId: 'queued', state: 'Queued' }, { status: 202 })
      : Response.json({ sharing: 'Shared', status: 'Available', agents: [],
        replies: { canQueue: true, canSteer: false }, compose: composeState('DEV') }))
    render(<MachineActivityPage />)
    const draft = await screen.findByRole('textbox', { name: 'Reply to DEV' })
    fireEvent.change(draft, { target: { value: 'First line' } })
    expect(fireEvent.keyDown(draft, { key: 'Enter' })).toBe(true)
    const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(writes()).toHaveLength(0)
    fireEvent.change(draft, { target: { value: 'First line\nSecond line' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue reply to DEV' }))
    await screen.findByText('Waiting for Codex to pick up your reply.')
    expect(writes()).toHaveLength(1)
    expect(writes()[0][1]?.body).toBe(JSON.stringify({ text: 'First line\nSecond line' }))
  })

  it('offers exact named choices for a duplicated Follow task from two quiet projects', async () => {
    const taskId = 'a'.repeat(64)
    const atlas = { ...activeWorkspace, workspaceId: 'atlas', name: 'Atlas', activeAgentCount: 0 }
    const boreal = { ...atlas, workspaceId: 'boreal', name: 'Boreal' }
    overviewState = { ...overviewState, workspaces: [boreal, atlas] }
    window.history.replaceState(null, '', '/activity?view=follow')
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(String(input), window.location.origin)
      if (url.pathname.endsWith('/directory')) return Response.json({ available: true, chats: [], captured: [], updates: [atlas, boreal].map((project) => ({
        route: { workspaceId: project.workspaceId, taskId }, role: 'Assistant', text: project.name + ' content', occurredAtUtc: activeWorkspace.lastActivityAtUtc,
      })) })
      return Response.json({ sharing: 'Shared', status: 'Available', agents: [], compose: composeState('Boreal owner') })
    })
    const view = render(<MachineActivityPage />)
    const choices = await screen.findByRole('region', { name: 'Choose a project for a chat' })
    const names = within(choices).getAllByRole('link').map((link) => link.textContent)
    expect(names).toEqual(['Atlas', 'Boreal'])
    expect(screen.queryByText('Atlas content')).toBeNull()
    expect(screen.queryByText('Boreal content')).toBeNull()
    expect(readAgentFlowLight).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual(['/api/agent-chat/directory?includeUpdates=true'])
    fireEvent.click(within(choices).getByRole('link', { name: 'Open Chat aaaaaaaa in Boreal' }))
    await screen.findByRole('heading', { name: 'Boreal owner' })
    expect(window.location.search).toBe(`?view=follow&workspace=boreal&task=${taskId}`)
    view.unmount()
    render(<MachineActivityPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Back to agents' }))
    const restored = await screen.findByRole('link', { name: 'Open Chat aaaaaaaa in Boreal' })
    await waitFor(() => expect(document.activeElement).toBe(restored))
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('keeps each desktop tile bound to its own project and honors the proven native owner', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const atlas = { ...activeWorkspace, workspaceId: 'atlas', name: 'Atlas' }
    const boreal = { ...activeWorkspace, workspaceId: 'boreal', name: 'Boreal' }
    overviewState = { ...overviewState, workspaces: [atlas, boreal] }
    const taskId = 'a'.repeat(64)
    const unrelated = 'b'.repeat(64)
    const callbacks = new Map<string, (update: LiveArchitectureSnapshot) => void>()
    const errors = new Map<string, (error: Error) => void>()
    vi.mocked(connectArchitectureFeed).mockImplementation(async (update, onError, _onConnection, workspaceId) => {
      callbacks.set(workspaceId!, update)
      errors.set(workspaceId!, onError)
      return () => undefined
    })
    const atlasSnapshot = structuredClone(activeUpdate)
    atlasSnapshot.snapshot.activity.agents[0].publicId = taskId
    atlasSnapshot.snapshot.conversation.sharingEnabled = true
    const borealSnapshot = structuredClone(activeUpdate)
    const borealTask = borealSnapshot.snapshot.activity.agents[0]
    Object.assign(borealTask, { publicId: taskId, state: 'Completed', phase: null })
    borealSnapshot.snapshot.activity.agents.push({ ...borealTask, publicId: unrelated,
      agentId: 'session:unrelated', displayName: 'Unrelated', state: 'Active', phase: 'Editing',
    })
    borealSnapshot.snapshot.conversation.sharingEnabled = true
    let nativeOwner = false
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).includes('/directory')) return Response.json({ available: true, captured: [], chats: nativeOwner ? [{
        threadId: '87654321-0123-4567-8999-000000000001', directoryName: 'Boreal', declaredLabel: 'Boreal owner',
        updatedAtUtc: activeWorkspace.lastActivityAtUtc, caveRoute: { workspaceId: 'boreal', taskId },
      }] : [] })
      return Response.json({ sharing: 'Shared', status: 'Available', agents: [], compose: composeState(null) })
    })
    const view = render(<MachineActivityPage />)
    await act(async () => { callbacks.get('atlas')?.(atlasSnapshot) })
    expect(await screen.findByText('Checking chat ownership across projects.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Chat aaaaaaaa in Atlas' })).toBeTruthy()
    expect(screen.queryByRole('article')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`task=${taskId}`))).toBe(false)
    await act(async () => { errors.get('boreal')?.(new Error('Offline')) })
    expect(await screen.findByText('Some project activity is unavailable.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Chat aaaaaaaa in Atlas' })).toBeTruthy()
    await act(async () => {
      atlasSnapshot.snapshot.conversation.sharingEnabled = false
      callbacks.get('atlas')?.({ ...atlasSnapshot })
      callbacks.get('boreal')?.(borealSnapshot)
    })
    const choices = await screen.findByRole('region', { name: 'Choose a project for a chat' })
    expect(within(choices).getAllByRole('link').map((link) => link.textContent)).toEqual(['Atlas', 'Boreal'])
    expect(await screen.findByRole('article', { name: 'Chat bbbbbbbb' })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`task=${taskId}`))).toBe(false)
    overviewState = { ...overviewState, workspaces: [boreal, atlas] }
    view.rerender(<MachineActivityPage />)
    expect(within(choices).getAllByRole('link').map((link) => link.textContent)).toEqual(['Atlas', 'Boreal'])

    nativeOwner = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByRole('button', { name: 'Open Boreal owner in CAVE' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Choose a project for a chat' })).toBeNull()
    expect(screen.queryByRole('article', { name: 'Boreal' })).toBeNull()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`task=${taskId}`))).toBe(false)
    borealTask.state = 'Active'
    await act(async () => { callbacks.get('boreal')?.({ ...borealSnapshot }) })
    expect(await screen.findByRole('article', { name: 'Boreal owner' })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`workspace=boreal&task=${taskId}`))).toBe(true)
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`workspace=atlas&task=${taskId}`))).toBe(false)
    expect(screen.getByRole('article', { name: 'Chat bbbbbbbb' })).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'atlas' } })
    const atlasTile = await screen.findByRole('article', { name: 'Chat aaaaaaaa' })
    expect(within(atlasTile).getByText(/Atlas/)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes(`workspace=atlas&task=${taskId}`))).toBe(false)
  })

  it('keeps replies and drafts scoped to each active chat in the same project', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const first = 'a'.repeat(64)
    const second = 'b'.repeat(64)
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 2 }] }
    const conversation = structuredClone(activeUpdate)
    conversation.snapshot.conversation.sharingEnabled = true
    conversation.snapshot.activity.agents[0].publicId = first
    conversation.snapshot.activity.agents.push({
      ...conversation.snapshot.activity.agents[0], agentId: 'session:task-2', publicId: second,
    })
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/steer')) return new Response(null, { status: 204 })
      if (init?.method === 'POST') {
        return Response.json({ messageId: 'reply-id', state: 'Queued' }, { status: 202 })
      }
      const id = url.searchParams.get('task')
      const label = id === first ? 'Review the API' : 'Tidy the layout'
      return Response.json({
        sharing: 'Shared', periodId: 'period', status: 'Available', sourceMode: 'Live',
        replies: { canQueue: true, canSteer: true },
        agents: [{ id, parentId: null, displayName: 'Main agent', status: 'Available',
          messages: [{
            id: 'prompt', text: label, kind: 'Prompt', role: 'User',
            occurredAtUtc: '2026-08-23T10:00:00Z', isTruncated: false, artifacts: [],
          }] }],
      })
    })
    render(<MachineActivityPage />)
    expect(screen.getByRole('button', { name: 'Chats' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(conversation))
    const api = await screen.findByRole('textbox', { name: 'Reply to Review the API' }) as HTMLTextAreaElement
    const layout = await screen.findByRole('textbox', { name: 'Reply to Tidy the layout' }) as HTMLTextAreaElement
    fireEvent.change(api, { target: { value: 'Keep the endpoint typed.' } })
    fireEvent.change(layout, { target: { value: 'Increase the chart width.' } })
    fireEvent.keyDown(layout, { key: 'Enter' })
    expect(await screen.findByText('Waiting for Codex to pick up your reply.')).toBeTruthy()
    expect(fetch).toHaveBeenCalledWith('/api/agent-chat/messages?workspace=workspace-1&task=' + second,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: 'Increase the chart width.' }) }))
    expect(api.value).toBe('Keep the endpoint typed.')
    expect(layout.value).toBe('')

    const wait = 'Waiting for the desktop-owned Codex turn to finish.'
    conversation.snapshot.conversation.control = {
      ...conversation.snapshot.conversation.control, state: 'Queued', sessionId: 'task-1', error: 'Different chat status',
      deliveries: [{ messageId: 'reply-id', sessionId: 'task-2', state: 'Queued', turnId: null,
        queuedAtUtc: '2026-08-23T10:04:00Z', updatedAtUtc: '2026-08-23T10:04:00Z', error: wait }],
    }
    await act(async () => feedUpdate?.({ ...conversation }))
    expect(within(screen.getByRole('article', { name: 'Tidy the layout' })).getByText(wait)).toBeTruthy()
    expect(within(screen.getByRole('article', { name: 'Review the API' })).queryByText(wait)).toBeNull()
    expect(screen.queryByText('Different chat status')).toBeNull()

    fireEvent.keyDown(api, { key: 'Enter', ctrlKey: true })
    await screen.findByText('Steered the current turn.')
    expect(fetch).toHaveBeenCalledWith('/api/agent-chat/steer?workspace=workspace-1&task=' + first,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: 'Keep the endpoint typed.' }) }))
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }))
    await waitFor(() => expect(screen.getAllByText('Steered the current turn.')).toHaveLength(2))
    expect(fetch).toHaveBeenCalledWith('/api/agent-chat/steer?workspace=workspace-1&task=' + second,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ messageId: 'reply-id' }) }))

    fireEvent.click(screen.getByRole('button', { name: 'Expand Tidy the layout' }))
    expect(window.location.search).toBe('?view=chats&workspace=workspace-1&task=' + second)
    expect(screen.queryByRole('textbox', { name: 'Reply to Review the API' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat grid' }))
    expect(window.location.search).toBe('?view=chats')
    expect(await screen.findByRole('textbox', { name: 'Reply to Review the API' })).toBeTruthy()
  })

  it('restores workspace-qualified pane slots after reload while a previously seen project is still loading', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const atlas = { ...activeWorkspace, workspaceId: 'atlas', name: 'Atlas' }
    const boreal = { ...activeWorkspace, workspaceId: 'boreal', name: 'Boreal' }
    overviewState = { ...overviewState, workspaces: [atlas, boreal] }
    const first = '12345678' + 'a'.repeat(56)
    const second = '12345678' + 'b'.repeat(56)
    const newcomer = 'c'.repeat(64)
    const callbacks = new Map<string, (update: LiveArchitectureSnapshot) => void>()
    vi.mocked(connectArchitectureFeed).mockImplementation(async (update, _onError, _onConnection, id) => {
      callbacks.set(id!, update)
      return () => undefined
    })
    const snapshot = (taskId: string) => {
      const update = structuredClone(activeUpdate)
      update.snapshot.activity.agents[0].publicId = taskId
      update.snapshot.conversation.sharingEnabled = true
      return update
    }
    const atlasUpdate = snapshot(first)
    const borealUpdate = snapshot(second)
    vi.mocked(fetch).mockImplementation(async (request) => {
      if (String(request).includes('/directory')) return Response.json({ available: true, captured: [],
        chats: ([[atlas, first], [boreal, second]] as const).map(([workspace, taskId], index) => ({
          threadId: (index + 1).toString().padStart(8, '0') + '-0123-4567-8999-000000000001',
          directoryName: workspace.name, declaredLabel: null,
          updatedAtUtc: activeWorkspace.lastActivityAtUtc, caveRoute: { workspaceId: workspace.workspaceId, taskId },
        })) })
      return Response.json({ sharing: 'Shared', status: 'Available', periodId: 'period', agents: [],
        replies: { canQueue: true, canSteer: false }, compose: composeState(null) })
    })
    const panes = () => [...screen.getByRole('region', { name: 'Captured Codex chats' }).children]
      .map((element) => (element as HTMLElement).dataset.chatRoute ?? 'reserved')
    const initial = render(<MachineActivityPage />)
    await act(async () => { callbacks.get('atlas')?.(atlasUpdate) })
    await act(async () => { callbacks.get('boreal')?.(borealUpdate) })
    const original = [`atlas:${first}`, `boreal:${second}`]
    expect(panes()).toEqual(original)
    expect(screen.getByRole('article', { name: 'Chat 12345678…aaaa' })).toBeTruthy()
    const draft = await screen.findByRole('textbox', { name: 'Reply to Chat 12345678…bbbb' })
    fireEvent.change(draft, { target: { value: 'Keep the Boreal draft' } })
    initial.unmount()

    callbacks.clear()
    overviewState = { ...overviewState, workspaces: [boreal, atlas] }
    render(<MachineActivityPage />)
    await act(async () => { callbacks.get('boreal')?.(borealUpdate) })
    const restored = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Reply to Chat 12345678…bbbb' })
    expect(panes()).toEqual(['reserved', `boreal:${second}`])
    restored.focus()
    expect(restored.value).toBe('Keep the Boreal draft')
    await act(async () => { callbacks.get('atlas')?.(atlasUpdate) })
    expect(panes()).toEqual(original)
    expect(document.activeElement).toBe(restored)

    const refresh = structuredClone(borealUpdate)
    refresh.snapshot.activity.agents[0].state = 'Completed'
    refresh.snapshot.activity.agents.push({ ...refresh.snapshot.activity.agents[0],
      agentId: 'session:new-boreal-chat', publicId: newcomer, state: 'Active' })
    await act(async () => { callbacks.get('boreal')?.(refresh) })
    expect(panes()).toEqual([...original, `boreal:${newcomer}`])
    expect(document.activeElement).toBe(restored)
    expect(restored.value).toBe('Keep the Boreal draft')
  })

  it('qualifies colliding chat titles without changing prompt search, drafts, or exact routes', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const atlas = { ...activeWorkspace, workspaceId: 'atlas', name: 'Atlas' }
    const boreal = { ...activeWorkspace, workspaceId: 'boreal', name: 'Boreal' }
    overviewState = { ...overviewState, workspaces: [atlas, boreal] }
    const first = '12345678' + 'a'.repeat(56)
    const second = '12345678' + 'b'.repeat(56)
    const third = 'c'.repeat(64)
    const unique = 'd'.repeat(64)
    const prompt = 'Review the second task'
    const callbacks = new Map<string, (update: LiveArchitectureSnapshot) => void>()
    vi.mocked(connectArchitectureFeed).mockImplementation(async (update, _onError, _onConnection, id) => {
      callbacks.set(id!, update)
      return () => undefined
    })
    const snapshot = (ids: string[]) => {
      const update = structuredClone(activeUpdate)
      update.snapshot.activity.agents = ids.map((publicId) => ({
        ...update.snapshot.activity.agents[0], publicId, agentId: 'session:' + publicId,
      }))
      update.snapshot.conversation.sharingEnabled = true
      return update
    }
    const reply = (id: string) => Response.json({
      sharing: 'Shared', status: 'Available', periodId: 'period', compose: composeState(null),
      replies: { canQueue: true, canSteer: false },
      agents: [{ id, parentId: null, displayName: 'Main agent', status: 'Available', messages: [{
        id: 'prompt', kind: 'Prompt', role: 'User', text: id === unique ? 'Check the release notes' : prompt,
        occurredAtUtc: activeWorkspace.lastActivityAtUtc, artifacts: [], isTruncated: false,
      }] }],
    })
    let finishSecond!: () => void
    const secondReady = new Promise<void>((resolve) => { finishSecond = resolve })
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(String(input), window.location.origin)
      if (url.pathname.endsWith('/directory')) return Response.json({ available: true, captured: [], chats: [] })
      const id = url.searchParams.get('task')!
      if (id === second) await secondReady
      return reply(id)
    })
    render(<MachineActivityPage />)
    await act(async () => { callbacks.get('atlas')?.(snapshot([first, second, unique])); callbacks.get('boreal')?.(snapshot([third])) })
    const children = () => [...screen.getByRole('region', { name: 'Captured Codex chats' }).children]
    const firstPane = await screen.findByRole('article', { name: prompt + ' · Atlas' })
    const startingOrder = children()
    const draft = await within(firstPane).findByRole<HTMLInputElement>('textbox')
    fireEvent.change(draft, { target: { value: 'Keep the Atlas draft' } })
    draft.focus()
    await act(async () => finishSecond())

    const labels = [
      prompt + ' · Chat 12345678…aaaa', prompt + ' · Chat 12345678…bbbb', prompt + ' · Boreal',
    ]
    expect(children()).toEqual(startingOrder)
    expect(document.activeElement).toBe(draft)
    expect(draft.value).toBe('Keep the Atlas draft')
    for (const label of labels) {
      const pane = screen.getByRole('article', { name: label })
      expect(within(pane).getByRole('button', { name: 'Expand ' + label })).toBeTruthy()
      expect(within(pane).getByRole('textbox', { name: 'Reply to ' + label })).toBeTruthy()
      expect(within(pane).getByRole('button', { name: 'Queue reply to ' + label })).toBeTruthy()
    }
    expect(screen.getByRole('article', { name: 'Check the release notes' })).toBeTruthy()
    const search = screen.getByRole('searchbox', { name: 'Find chats' })
    fireEvent.change(search, { target: { value: prompt } })
    expect(screen.getAllByRole('article')).toHaveLength(3)
    const chooser = screen.getByRole('combobox', { name: 'Chat pane' })
    expect(within(chooser).getAllByRole('option').map((option) => option.textContent)).toEqual(labels)
    fireEvent.change(search, { target: { value: '12345678…bbbb' } })
    expect(screen.getAllByRole('article')).toEqual([screen.getByRole('article', { name: labels[1] })])
    fireEvent.click(screen.getByRole('button', { name: 'Expand ' + labels[1] }))
    expect(new URLSearchParams(window.location.search).get('task')).toBe(second)
    expect(new URLSearchParams(window.location.search).get('workspace')).toBe('atlas')
  })

  it('finds an exact workspace declaration while native ownership and the transcript are still unavailable', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const update = structuredClone(activeUpdate)
    const agent = update.snapshot.activity.agents[0]
    Object.assign(agent, { publicId: 'a'.repeat(64), agentType: 'CAVE Test', hasDeclaredScope: true })
    update.snapshot.conversation.sharingEnabled = true
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (!String(input).includes('/directory')) return new Promise<Response>(() => {})
      return Response.json({ available: true, captured: [], chats: [] })
    })
    render(<MachineActivityPage />)
    await act(async () => feedUpdate?.(update))
    const pane = await screen.findByRole('article', { name: 'CAVE Test' })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find chats' }), { target: { value: 'CAVE Test' } })
    expect(screen.getByRole('article', { name: 'CAVE Test' })).toBe(pane)
    expect(within(pane).getByText('Loading conversation…')).toBeTruthy()
  })

  it('shows a current-work phase once when the exact action already starts with it', async () => {
    window.history.replaceState(null, '', '/activity?view=chats&workspace=workspace-1')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const update = structuredClone(activeUpdate)
    const agent = update.snapshot.activity.agents[0]
    Object.assign(agent, { publicId: 'a'.repeat(64), phase: 'Reading' })
    vi.mocked(fetch).mockImplementation(async () => Response.json({ available: true, captured: [], chats: [] }))
    render(<MachineActivityPage />)
    const showAction = (lastObservedActivity: string) => act(async () => {
      agent.lastObservedActivity = lastObservedActivity
      feedUpdate?.(structuredClone(update))
    })

    await showAction('Reading: src/Cave.Ui/src/agentIdentity.ts')
    const pane = await screen.findByRole('article', { name: 'Chat aaaaaaaa' })
    expect(within(pane).getByText('Reading: src/Cave.Ui/src/agentIdentity.ts').getAttribute('title'))
      .toBe('Last observed action · Reading: src/Cave.Ui/src/agentIdentity.ts')
    await showAction('reading workspace evidence')
    expect(within(pane).getByText('reading workspace evidence')).toBeTruthy()
    await showAction('Opened the outline')
    expect(within(pane).getByText('Reading · Opened the outline')).toBeTruthy()
    await showAction('ReadingRoom index')
    expect(within(pane).getByText('Reading · ReadingRoom index')).toBeTruthy()
    agent.state = 'Completed'
    await showAction('Reading workspace evidence')
    expect(within(pane).getByText('Recent')).toBeTruthy()
    expect(pane.querySelector('.chat-pane__current-work')).toBeNull()
  })

  it('shows directory-only chats by exact native ID without controls for unread or unverified chats', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const ids = ['b7c3be27-d22a-4600-9bdd-5430eefb0ea9', '3e47c3ac-8887-4c17-b98b-0136ed3a60fd']
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      available: true, chats: ids.map((threadId, index) => ({
        threadId, directoryName: 'CAVE', declaredLabel: index === 0 ? 'CAVE Test' : null,
        updatedAtUtc: '2026-08-23T10:06:00Z',
      })),
    }))
    render(<MachineActivityPage />)
    const testLink = await screen.findByRole('link', { name: 'Open CAVE Test in Codex' })
    expect(testLink.getAttribute('href')).toBe('codex://threads/' + ids[0])
    expect(testLink.getAttribute('aria-describedby')).toBe('recent-chat-' + ids[0])
    const unlabelled = await screen.findByRole('link', { name: 'Open chat ' + ids[1] + ' in Codex' })
    expect(unlabelled.getAttribute('href')).toBe('codex://threads/' + ids[1])
    expect(screen.getByText('CAVE Test')).toBeTruthy()
    expect(screen.getByText('Codex chat')).toBeTruthy()
    expect(screen.getAllByText('Activity unverified')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Open CAVE Test in CAVE' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('Active', { exact: true })).toBeNull()
  })

  it('opens old idle captures by exact ID and keeps unsent drafts with their own pane', async () => {
    window.history.replaceState(null, '', '/activity?view=chats&workspace=workspace-1')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0 }] }
    const ids = ['b7c3be27-d22a-4600-9bdd-5430eefb0ea9', '3e47c3ac-8887-4c17-b98b-0136ed3a60fd']
    const taskIds = ['a'.repeat(64), 'b'.repeat(64)]
    const names = ['DEV', 'CAVE Test']
    const update = structuredClone(activeUpdate)
    update.snapshot.conversation.sharingEnabled = true
    update.snapshot.activity.agents = ids.map((id, index) => ({
      ...update.snapshot.activity.agents[0], agentId: 'session:' + id, publicId: taskIds[index],
      state: 'Idle', phase: null, updatedAtUtc: '2026-08-23T09:21:00Z',
    }))
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/directory')) return Response.json({
        available: true, chats: ids.map((threadId, index) => ({
          threadId, directoryName: 'CAVE', declaredLabel: names[index], updatedAtUtc: '2026-08-23T09:21:00Z',
          caveRoute: { workspaceId: 'workspace-1', taskId: taskIds[index] },
        })),
      })
      const id = url.searchParams.get('task')
      const label = id === taskIds[0] ? 'DEV prompt' : 'Test prompt'
      return Response.json({ sharing: 'Shared', periodId: 'period', status: 'Available', sourceMode: 'Live',
        replies: { canQueue: true, canSteer: false }, sharedPromptTitle: label,
        agents: [{ id, parentId: null, displayName: 'Main agent', status: 'Available', messages: [{
          id: 'prompt', text: label, kind: 'Prompt', role: 'User', occurredAtUtc: '2026-08-23T09:20:00Z',
          isTruncated: false, artifacts: [],
        }] }],
      })
    })
    const view = render(<MachineActivityPage />)
    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalled())
    await act(async () => feedUpdate?.(update))

    fireEvent.click(await screen.findByRole('button', { name: 'Open DEV in CAVE' }))
    const dev = await screen.findByRole('textbox', { name: 'Reply to DEV prompt' }) as HTMLTextAreaElement
    expect(screen.queryByRole('button', { name: 'Steer DEV prompt' })).toBeNull()
    fireEvent.change(dev, { target: { value: 'DEV draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat grid' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open CAVE Test in CAVE' }))
    const test = await screen.findByRole('textbox', { name: 'Reply to Test prompt' }) as HTMLTextAreaElement
    expect(test.value).toBe('')
    fireEvent.change(test, { target: { value: 'Separate draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat grid' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open DEV in CAVE' }))
    expect((await screen.findByRole('textbox', { name: 'Reply to DEV prompt' }) as HTMLTextAreaElement).value).toBe('DEV draft')
    expect(screen.queryByText('Test prompt')).toBeNull()

    const feedCount = vi.mocked(connectArchitectureFeed).mock.calls.length
    view.unmount()
    render(<MachineActivityPage />)
    expect((await screen.findByRole('textbox', { name: 'Reply to DEV prompt' }) as HTMLTextAreaElement).value).toBe('DEV draft')
    expect(connectArchitectureFeed).toHaveBeenCalledTimes(feedCount)
    expect(screen.queryByText('Test prompt')).toBeNull()
  })

  it('opens a recent transcript missing from Codex without exposing a reply composer', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const taskId = 'a'.repeat(64)
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0 }] }
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/directory')
      ? Response.json({ available: false, chats: [], captured: [{ route: { taskId, workspaceId: 'workspace-1' },
        workspaceName: 'Architecture Engine', declaredLabel: null, sharedPromptTitle: 'Inspect the QA reply',
        updatedAtUtc: '2026-08-23T09:21:00Z' }, { route: { taskId: 'b'.repeat(64), workspaceId: 'workspace-1' },
        workspaceName: 'Architecture Engine', declaredLabel: null, sharedPromptTitle: null,
        updatedAtUtc: '2026-08-23T09:21:00Z' }] })
      : Response.json({ sharing: 'Legacy', periodId: null, status: 'Unavailable', sourceMode: 'Live',
        replies: { canQueue: false, canSteer: false },
        agents: [{ id: taskId, parentId: null, displayName: 'Main agent', status: 'Unavailable', messages: [{
          id: 'final', text: 'Retained QA reply', kind: 'Final', role: 'Assistant', occurredAtUtc: '2026-08-23T09:20:00Z',
          isTruncated: false, artifacts: [],
        }] }],
      }))
    render(<MachineActivityPage />)
    const open = await screen.findByRole('button', { name: /Open Inspect the QA reply in CAVE/ })
    expect(screen.getByRole('button', { name: /Open Chat bbbbbbbb in CAVE/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open Inspect the QA reply in Codex/ })).toBeNull()
    fireEvent.click(open)
    expect(await screen.findByText('Retained QA reply')).toBeTruthy()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(screen.getByText('No reply route is available for this chat.')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /queue|steer/i })).toBeNull()
    expect(window.location.search).toBe('?view=chats&workspace=workspace-1&task=' + taskId)
  })

  it.each(['follow', 'chats'])('reads exact %s chat independently of architecture and distinguishes retry from a missing task', async (view) => {
    const taskId = 'b'.repeat(64)
    const ownerObservedAt = '2026-08-23T06:49:00.000Z'
    const wait = view === 'follow' ? 'Waiting for Codex to confirm that this chat is available.'
      : 'Waiting for the current Codex turn to finish.'
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0 }] }
    window.history.replaceState(null, '', `/activity?view=${view}&workspace=workspace-1&task=${taskId}`)
    vi.mocked(connectArchitectureFeed).mockRejectedValue(new Error('Architecture unavailable'))
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(null, { status: 503 }))
      .mockImplementationOnce(async () => Response.json({ sharing: 'Legacy', status: 'Unavailable', sourceMode: 'Live',
        replies: { canQueue: false, canSteer: false },
        compose: { ...composeState('QA recipient'), active: false,
          deliveries: [{ messageId: 'b-queued', state: 'Queued', error: wait, ownerWait: { observedAtUtc: ownerObservedAt } }] },
        agents: [{ id: taskId, parentId: null, displayName: 'Main agent', status: 'Unavailable', messages: [{
          id: 'qa-final', text: 'Exact retained final', kind: 'Final', role: 'Assistant',
          occurredAtUtc: activeWorkspace.lastActivityAtUtc, isTruncated: false, artifacts: [],
        }] }],
      }))
      .mockImplementation(async (input) => String(input) === '/api/activity/capture'
        ? Response.json({ status: 'ReviewRequired', desktopStatus: 'ReviewRequired', cliStatus: 'Trusted' })
        : new Response(null, { status: 404 }))
    render(<MachineActivityPage />)
    expect(await screen.findByText('Reconnecting to the conversation feed…')).toBeTruthy()
    expect(screen.queryByText('This chat is no longer available in CAVE.')).toBeNull()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByText('Exact retained final')).toBeTruthy()
    expect(screen.getByText(wait)).toBeTruthy()
    expect(screen.getByText('Last owner event').querySelector('time')?.dateTime).toBe(ownerObservedAt)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      `/api/agent-chat?workspace=workspace-1&task=${taskId}&compose=true`,
      `/api/agent-chat?workspace=workspace-1&task=${taskId}&compose=true`,
    ])
    const disclosure = screen.getByText('Check Codex hooks').closest('details')!
    disclosure.open = true
    fireEvent(disclosure, new Event('toggle'))
    expect(await screen.findByText('Codex Desktop · Review required. Check Settings → Hooks.')).toBeTruthy()
    expect(screen.getByText('Codex CLI · Trusted.')).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByText('This chat is no longer available in CAVE.')).toBeTruthy()
    expect(screen.queryByText('Exact retained final')).toBeNull()
    expect(screen.queryByText('Check Codex hooks')).toBeNull()
  })

  it('keeps an exact Chats and Wall route and its unsent draft through both view switches', async () => {
    const workspaceId = activeWorkspace.workspaceId
    const taskId = 'b'.repeat(64)
    const childId = 'c'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=chats&workspace=${workspaceId}&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace, { ...activeWorkspace, workspaceId: 'unrelated' }] }
    vi.mocked(connectArchitectureFeed).mockRejectedValue(new Error('Graph unavailable'))
    vi.mocked(fetch).mockImplementation(async () => Response.json({ sharing: 'Shared', status: 'Available',
      compose: composeState('Exact root'), replies: { canQueue: true, canSteer: false },
      agents: [{ id: taskId, parentId: null, displayName: 'Exact root', status: 'Available', messages: [] },
        { id: childId, parentId: taskId, displayName: 'Reviewer', status: 'Available', messages: [{
          id: 'child-final', kind: 'Final', role: 'Assistant', text: 'Only this reviewer',
          occurredAtUtc: activeWorkspace.lastActivityAtUtc, artifacts: [], isTruncated: false,
        }] }],
    }))
    render(<MachineActivityPage />)
    const draft = () => screen.getByRole('textbox', { name: 'Reply to Exact root' }) as HTMLTextAreaElement
    fireEvent.change(await screen.findByRole('textbox', { name: 'Reply to Exact root' }), { target: { value: 'Keep this exact draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Wall' }))
    expect(window.location.search).toBe(`?view=wall&workspace=${workspaceId}&task=${taskId}`)
    expect(await screen.findByText('Only this reviewer')).toBeTruthy()
    expect(vi.mocked(connectArchitectureFeed).mock.calls.map(([, , , id]) => id)).toEqual([workspaceId])
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(window.location.search).toBe(`?view=chats&workspace=${workspaceId}&task=${taskId}`)
    await screen.findByRole('textbox', { name: 'Reply to Exact root' })
    expect(draft().value).toBe('Keep this exact draft')
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      `/api/agent-chat?workspace=${workspaceId}&task=${taskId}&compose=true`,
      `/api/agent-chat?workspace=${workspaceId}&task=${taskId}&revalidate=true`,
      `/api/agent-chat?workspace=${workspaceId}&task=${taskId}&compose=true`,
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat grid' }))
    expect(window.location.search).toBe(`?view=chats&workspace=${workspaceId}`)
    fireEvent.click(screen.getByRole('button', { name: 'Wall' }))
    expect(window.location.search).toBe(`?view=wall&workspace=${workspaceId}`)
  })

  it('keeps a missing exact root explicit in Wall until selection is cleared', async () => {
    const taskId = 'b'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=wall&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 404 }))
    render(<MachineActivityPage />)
    expect(await screen.findByText('This chat is no longer available in CAVE.')).toBeTruthy()
    expect(window.location.search).toContain(`task=${taskId}`)
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(window.location.search).toBe('?view=wall&workspace=workspace-1')
  })

  it('offers the exact Wall from Follow only while a shared child is present', async () => {
    const taskId = 'b'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=follow&workspace=workspace-1&task=${taskId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const root = { id: taskId, parentId: null, displayName: 'Exact root', status: 'Available', messages: [] }
    let child = true
    let sharing = 'Shared'
    vi.mocked(fetch).mockImplementation(async () => Response.json({ sharing, status: 'Available', compose: composeState('Exact root'),
      agents: [root, ...(child ? [{ ...root, id: 'c'.repeat(64), parentId: taskId, displayName: 'Reviewer' }] : [])],
    }))
    render(<MachineActivityPage />)
    expect((await screen.findByRole('link', { name: 'View subagents' })).getAttribute('href'))
      .toBe(`/activity?view=wall&workspace=workspace-1&task=${taskId}&subagent=${'c'.repeat(64)}`)
    const refresh = () => act(async () => { window.dispatchEvent(new Event('online')) })
    child = false
    await refresh()
    expect(screen.queryByRole('link', { name: 'View subagents' })).toBeNull()
    child = true
    sharing = 'Private'
    await refresh()
    expect(screen.queryByRole('link', { name: 'View subagents' })).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
  })

  it('opens the latest direct child from Follow in place and returns to the same parent draft', async () => {
    const [taskId, olderId, newestId, tiedId, nestedId] = ['a', 'b', 'c', 'd', 'e'].map((id) => id.repeat(64))
    const workspaceId = activeWorkspace.workspaceId
    const follow = `/activity?view=follow&workspace=${workspaceId}&task=${taskId}`
    const wall = `/activity?view=wall&workspace=${workspaceId}&task=${taskId}&subagent=${newestId}`
    window.history.replaceState(null, '', follow)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const root = { id: taskId, parentId: null, displayName: 'Exact root', status: 'Available', messages: [] }
    const child = (id: string, label: string, time: string, parentId = taskId) => ({
      id, parentId, displayName: label, status: 'Available', messages: [{
        id: `final-${id}`, role: 'Assistant', kind: 'Final', text: `${label} update`, occurredAtUtc: time,
        isTruncated: false, artifacts: [],
      }],
    })
    const old = child(olderId, 'Older child', '2026-08-23T09:23:00Z')
    const fresh = child(newestId, 'Fresh child', '2026-08-23T10:04:00Z')
    const tied = child(tiedId, 'Tied child', '2026-08-23T10:04:00Z')
    const nested = child(nestedId, 'Nested worker', '2026-08-23T10:05:00Z', olderId)
    const lightAgent = (agentId: string, displayName: string, parentAgentId: string | null, evidence: 'Observed' | 'Declared' = 'Observed') => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId, displayName, parentAgentId, isSubagent: Boolean(parentAgentId),
      agentType: parentAgentId ? 'Reviewer' : 'Main agent', evidence, summaryEvidence: evidence, currentFocus: null,
      focusEvidence: null, phase: 'Validating' as const, lastObservedActivity: 'Ran scoped mobile checks',
    })
    let lightAvailable = true
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => {
      if (!lightAvailable) throw new Error('Light is offline')
      return lightSnapshot(id, [lightAgent(taskId, 'Exact root', null), lightAgent(newestId, 'Fresh child', taskId),
        lightAgent('unrelated', 'Unrelated owner', null), lightAgent('declared', 'Unverified child', taskId, 'Declared')], true)
    })
    let agents = [root, old, tied, fresh, nested]
    vi.mocked(fetch).mockImplementation(async () => Response.json({ sharing: 'Shared', status: 'Available', sourceMode: 'Live',
      replies: { canQueue: true, canSteer: false }, compose: composeState('Exact root'), agents }))
    render(<MachineActivityPage />)
    const draft = () => screen.getByRole('textbox', { name: 'Reply to Exact root' }) as HTMLTextAreaElement
    const shortcut = await screen.findByRole('link', { name: 'View subagents' })
    expect(shortcut.getAttribute('href')).toBe(wall)
    fireEvent.change(draft(), { target: { value: 'Parent draft stays' } })

    let native = false
    document.addEventListener('click', (event) => { native = !event.defaultPrevented; event.preventDefault() }, { once: true })
    fireEvent.click(shortcut, { ctrlKey: true })
    expect(native).toBe(true)
    expect(window.location.pathname + window.location.search).toBe(follow)
    expect(fireEvent.click(shortcut)).toBe(false)
    expect(window.location.pathname + window.location.search).toBe(wall)
    const picker = await screen.findByRole('combobox', { name: 'Agent conversation' }) as HTMLSelectElement
    expect(picker.value).toBe(newestId)
    const freshPane = await screen.findByRole('article', { name: 'Fresh child · Reviewer' })
    expect(within(freshPane).getByText(/Last observed action · Ran scoped mobile checks/)).toBeTruthy()
    expect(within(picker).getByRole('option', { name: 'Fresh child · Reviewer' })).toBeTruthy()
    expect(within(picker).queryByRole('option', { name: /Unrelated owner|Unverified child/ })).toBeNull()
    expect(vi.mocked(readAgentFlowLight).mock.calls.map(([id]) => id)).toEqual([workspaceId])
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    fireEvent.change(picker, { target: { value: olderId } })
    agents = [root, fresh, child(tiedId, 'Tied child', '2026-08-23T10:06:00Z'), nested, old]
    lightAvailable = false
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(picker.value).toBe(olderId)
    expect(screen.getByText('Live agent activity is unavailable.')).toBeTruthy()
    expect(screen.getByText('Older child update')).toBeTruthy()
    expect(screen.queryByText(/Ran scoped mobile checks/)).toBeNull()
    expect(connectArchitectureFeed).not.toHaveBeenCalled()

    const back = screen.getByRole('link', { name: 'Follow agents' })
    expect(back.getAttribute('href')).toBe(follow)
    fireEvent.click(back)
    expect(window.location.pathname + window.location.search).toBe(follow)
    await screen.findByRole('textbox', { name: 'Reply to Exact root' })
    expect(draft().value).toBe('Parent draft stays')
    expect(vi.mocked(fetch).mock.calls.every(([url, options]) => String(url).includes(`task=${taskId}`) && !options?.method)).toBe(true)
  })

  it('distinguishes equal Wall task labels and common public ID prefixes without reading their chats', async () => {
    const taskIds = ['1', '2', '3'].map((suffix) => `deadbeef${'a'.repeat(55)}${suffix}`)
    window.history.replaceState(null, '', '/activity?view=wall&workspace=workspace-1')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: taskIds.length }] }
    const update = structuredClone(activeUpdate)
    update.snapshot.activity.agents = taskIds.map((publicId, index) => ({ ...activeUpdate.snapshot.activity.agents[0],
      publicId, agentId: `session:wall-${index}`, agentType: index === 2 ? 'Release lead' : 'Main agent',
      displayName: 'Main agent', summary: 'Repeated observed work',
    }))
    render(<MachineActivityPage />)
    await act(async () => feedUpdate?.(update))
    const selector = await screen.findByRole('combobox', { name: 'Task' })
    const options = within(selector).getAllByRole('option').slice(1)
    expect(new Set(options.map(({ textContent }) => textContent)).size).toBe(3)
    expect(options.find((option) => option.getAttribute('value')?.endsWith(taskIds[0]))?.textContent).toContain('Chat deadbeef…aaa1')
    expect(options.find((option) => option.getAttribute('value')?.endsWith(taskIds[1]))?.textContent).toContain('Chat deadbeef…aaa2')
    expect(options.find((option) => option.getAttribute('value')?.endsWith(taskIds[2]))?.textContent).toContain('Release lead')
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/api/agent-chat'))).toBe(false)
  })

  it('restores an exact Wall participant from the current history entry after a reload and navigation', async () => {
    const workspaceId = activeWorkspace.workspaceId
    const [rootId, directId, nestedId, otherRootId, otherChildId] = ['a', 'b', 'c', 'd', 'e'].map((id) => id.repeat(64))
    const initial = `/activity?view=wall&workspace=${workspaceId}&task=${rootId}&subagent=${directId}`
    window.history.replaceState({ caveDetailOrigin: '?view=follow' }, '', initial)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const observedRoot = (agentId: string) => ({ ...activeUpdate.snapshot.activity.agents[0], agentId,
      displayName: 'Main agent', evidence: 'Observed' as const, summaryEvidence: 'Observed' as const,
      currentFocus: null, focusEvidence: null })
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => lightSnapshot(id, [observedRoot(rootId), observedRoot(otherRootId)], true))
    const participant = (id: string, parentId: string | null, displayName: string) => ({ id, parentId, displayName,
      status: 'Available', messages: [] })
    vi.mocked(fetch).mockImplementation(async (input) => {
      const task = new URL(String(input), window.location.origin).searchParams.get('task')
      const agents = task === rootId
        ? [participant(rootId, null, 'Lead'), participant(directId, rootId, 'Direct reviewer'), participant(nestedId, directId, 'Nested reviewer')]
        : [participant(otherRootId, null, 'Second lead'), participant(otherChildId, otherRootId, 'Second reviewer')]
      return Response.json({ sharing: 'Shared', status: 'Available', agents })
    })
    const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Agent conversation' })
    const choose = async (name: string, id: string) => {
      await screen.findByRole('option', { name: `${name} · Subagent` })
      fireEvent.change(picker(), { target: { value: id } })
    }
    const location = () => window.location.pathname + window.location.search
    const visit = (url: string, state: unknown) => act(async () => {
      window.history.replaceState(state, '', url)
      window.dispatchEvent(new PopStateEvent('popstate', { state }))
    })

    const firstVisit = render(<MachineActivityPage />)
    await screen.findByRole('option', { name: 'Direct reviewer · Subagent' })
    expect(picker().value).toBe(directId)
    const entries = window.history.length
    await choose('Nested reviewer', nestedId)
    const initialState: unknown = window.history.state
    expect(initialState).toEqual({ caveDetailOrigin: '?view=follow', caveWallParticipant: { workspaceId, taskId: rootId, participantId: nestedId } })
    expect(window.history.length).toBe(entries)
    expect(location()).toBe(initial)
    firstVisit.unmount()

    const secondVisit = render(<MachineActivityPage />)
    await screen.findByRole('option', { name: 'Nested reviewer · Subagent' })
    expect(picker().value).toBe(nestedId)
    fireEvent.change(await screen.findByRole('combobox', { name: 'Task' }), { target: { value: `${workspaceId}:${otherRootId}` } })
    await screen.findByRole('option', { name: 'Second reviewer · Subagent' })
    expect(picker().value).toBe(otherRootId)
    await choose('Second reviewer', otherChildId)
    const otherLocation = location()
    const otherState: unknown = window.history.state
    expect(otherLocation).toBe(`/activity?view=wall&workspace=${workspaceId}&task=${otherRootId}&light=1`)
    expect(otherState).toEqual({ caveWallParticipant: { workspaceId, taskId: otherRootId, participantId: otherChildId } })
    secondVisit.unmount()
    render(<MachineActivityPage />)
    await screen.findByRole('option', { name: 'Second reviewer · Subagent' })
    expect(picker().value).toBe(otherChildId)

    await visit(initial, initialState)
    await screen.findByRole('option', { name: 'Nested reviewer · Subagent' })
    expect(picker().value).toBe(nestedId)
    await visit(otherLocation, otherState)
    await screen.findByRole('option', { name: 'Second reviewer · Subagent' })
    expect(picker().value).toBe(otherChildId)
    await visit(initial, otherState)
    await screen.findByRole('option', { name: 'Direct reviewer · Subagent' })
    expect(picker().value).toBe(directId)
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.every(([input, options]) => {
      const scope = new URL(String(input), window.location.origin).searchParams
      return scope.get('workspace') === workspaceId && [rootId, otherRootId].includes(scope.get('task')!) && !options?.method
    })).toBe(true)
  })

  it('switches exact tasks in the scoped Light Wall using one project read and no graph subscription', async () => {
    const { workspaceId } = activeWorkspace
    const ids = Array.from({ length: 6 }, (_, index) => `deadbeef${'a'.repeat(55)}${index + 1}`)
    const childId = 'a'.repeat(64)
    window.history.replaceState(null, '', `/activity?view=wall&workspace=${workspaceId}&task=${ids[0]}&subagent=${childId}`)
    overviewState = { ...overviewState, workspaces: [activeWorkspace, { ...activeWorkspace, workspaceId: 'other' }] }
    vi.mocked(readAgentFlowLight).mockImplementation(async (id) => ({ ...lightSnapshot(id, ids.map((agentId) => ({
      ...activeUpdate.snapshot.activity.agents[0], agentId, displayName: 'Main agent', evidence: 'Observed', summaryEvidence: 'Observed',
      currentFocus: null, focusEvidence: null,
    })), true), activeAncestryLimited: true }))
    vi.mocked(fetch).mockImplementation(async (url) => {
      const task = new URL(String(url), window.location.origin).searchParams.get('task')!
      return Response.json({ sharing: 'Shared', status: 'Available', agents: [
        { id: task, parentId: null, displayName: 'Main agent', status: 'Available', messages: [{
          id: 'final', role: 'Assistant', kind: 'Final', text: `Exact root ${ids.indexOf(task) + 1}`,
          occurredAtUtc: activeWorkspace.lastActivityAtUtc, isTruncated: false, artifacts: [],
        }] },
        ...(task === ids[0] ? [{ id: childId, parentId: task, displayName: 'First reviewer', status: 'Available', messages: [] }] : []),
      ] })
    })
    render(<MachineActivityPage />)
    const tasks = await screen.findByRole('combobox', { name: 'Task' }) as HTMLSelectElement
    const options = within(tasks).getAllByRole('option').slice(1)
    expect(options).toHaveLength(6)
    expect(new Set(options.map(({ textContent }) => textContent)).size).toBe(6)
    expect(options[3].textContent).toContain('Chat deadbeef…aaa4')
    expect(screen.getAllByText('Some active work in this project is outside this view.')).toHaveLength(1)
    await screen.findByRole('option', { name: 'First reviewer · Subagent' })
    fireEvent.change(tasks, { target: { value: `${workspaceId}:${ids[3]}` } })
    expect(window.location.search).toBe(`?view=wall&workspace=${workspaceId}&task=${ids[3]}&light=1`)
    expect(await screen.findByText('Exact root 4')).toBeTruthy()
    expect(screen.queryByText('Exact root 1')).toBeNull()
    expect(screen.queryByRole('option', { name: 'First reviewer · Subagent' })).toBeNull()
    expect(vi.mocked(readAgentFlowLight).mock.calls.map(([id]) => id)).toEqual([workspaceId])
    expect(vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), window.location.origin).searchParams.get('task')))
      .toEqual([ids[0], ids[3]])
    expect(connectArchitectureFeed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Back to flow' }))
    expect(window.location.search).toBe(`?view=graph&workspace=${workspaceId}`)
    expect(vi.mocked(connectArchitectureFeed).mock.calls.some(([, , , id]) => id === workspaceId)).toBe(true)
  })

  it('scopes active counts and the empty state to the selected idle project in every view', async () => {
    window.history.replaceState(null, '', '/activity?view=timeline')
    const idleWorkspace = { ...activeWorkspace, workspaceId: 'idle', name: 'Idle project', activeAgentCount: 0 }
    overviewState = { ...overviewState, workspaces: [activeWorkspace, idleWorkspace] }
    render(<MachineActivityPage />)
    const summary = () => screen.getByRole('region', { name: 'Active agent summary' }).textContent
    expect(summary()).toBe('1active agent1project')
    expect(screen.getByRole('link', { name: 'Agent Flow Light' }).getAttribute('href')).toBe('/activity/light')
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'idle' } })
    expect(screen.getByText('No current activity for Idle project')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Agent Flow Light' }).getAttribute('href')).toBe('/activity/light?workspace=idle')
    for (const view of ['Graph', 'Wall', 'Chats', 'Compact', 'Timeline']) {
      fireEvent.click(screen.getByRole('button', { name: view }))
      expect(summary()).toBe('0active agents0projects')
      expect(window.location.search).toContain('workspace=idle')
    }
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '' } })
    expect(summary()).toBe('1active agent1project')
  })

  it('opens a finished agent from the light feed as an ordered list', async () => {
    window.history.replaceState(null, '', '/activity?workspace=workspace-1&agent=opaque-agent-key')
    overviewState = { ...overviewState, workspaces: [{ ...activeWorkspace, activeAgentCount: 0 }] }
    const completed = structuredClone(activeUpdate)
    completed.snapshot.activity.agents[0].state = 'Completed'
    completed.snapshot.activity.agents[0].publicId = 'opaque-agent-key'
    render(<MachineActivityPage />)
    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(completed))
    expect(screen.getByRole('button', { name: 'Compact' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('list', { name: 'Main agent observed work timeline' })).toBeTruthy()
    expect(screen.getByText('Complete')).toBeTruthy()
  })

  it('defaults to compact on mobile and opens timeline details by tapping an agent', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList)
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const view = render(<MachineActivityPage />)
    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(activeUpdate))
    expect(screen.getByRole('button', { name: 'Compact' }).getAttribute('aria-pressed')).toBe('true')
    const disclosure = view.container.querySelector('.agent-flow-compact__agent')!
    expect(disclosure.hasAttribute('open')).toBe(false)
    fireEvent.click(disclosure.querySelector('summary')!)
    expect(disclosure.hasAttribute('open')).toBe(true)
    expect(screen.getByRole('list', { name: 'Main agent observed work timeline' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    expect(window.localStorage.getItem('cave.machine-activity.view')).toBe('timeline')
    expect(window.location.search).toBe('?view=timeline')
    view.unmount()
    render(<MachineActivityPage />)
    expect(screen.getByRole('button', { name: 'Timeline' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('keeps the machine overview separate, shows usage, and explains the quiet state', async () => {
    render(<MachineActivityPage />)

    expect(screen.getByRole('heading', { name: 'Agent flow' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Graph' }).getAttribute('aria-pressed')).toBe('true')
    expect(await screen.findByText(/Codex CLI · Trusted/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open project overview' }).getAttribute('href')).toBe('/')
    expect(screen.getByRole('link', { name: 'Open CAVE workspace overview' }).getAttribute('href')).toBe('/')
    expect(await screen.findByText('70% left')).toBeTruthy()
    expect(screen.queryByText(/per-agent token usage/i)).toBeNull()
  })

  it('explains hook trust and checks again only when asked', async () => {
    const schedule = vi.spyOn(window, 'setInterval')
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: 'Trusted', desktopStatus: 'ReviewRequired', cliStatus: 'Trusted' }))
    const page = render(<MachineActivityPage />)
    expect(await screen.findByText('CAVE hooks need your review')).toBeTruthy()
    expect(screen.getByText(/Codex Desktop · Review required.*Settings → Hooks/)).toBeTruthy()
    expect(screen.getByText(/Codex CLI · Trusted/)).toBeTruthy()
    page.rerender(<MachineActivityPage />)
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Check hooks' }))
    expect(await screen.findByText('No live activity yet')).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(schedule.mock.calls.some(([, interval]) => interval === 1_000)).toBe(false)
  })

  it('retains work observed during the visit until its completed-project check is clicked', async () => {
    window.history.replaceState(null, '', '/activity?view=timeline')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const view = render(<MachineActivityPage />)

    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(activeUpdate))
    expect((await screen.findAllByText('Architecture Engine')).length).toBeGreaterThan(0)

    overviewState = {
      ...overviewState,
      workspaces: [{
        ...activeWorkspace,
        activeAgentCount: 0,
        currentPhase: null,
        activitySummary: 'Waiting for the next turn',
      }],
    }
    view.rerender(<MachineActivityPage />)

    const clear = await screen.findByRole('button', {
      name: 'Clear completed work for Architecture Engine',
    })
    expect(screen.getByText(/Idle ·/i)).toBeTruthy()
    fireEvent.click(clear)

    expect(await screen.findByText('No live activity yet')).toBeTruthy()
    expect(view.container.querySelector('.machine-project-flow')).toBeNull()
  })

  it('renders concise labels for every visible timeline milestone', async () => {
    window.history.replaceState(null, '', '/activity?view=timeline')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    render(<MachineActivityPage />)

    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(activeUpdate))

    expect(await screen.findByText('Main agent started')).toBeTruthy()
    expect(screen.getByText('App')).toBeTruthy()
    expect(screen.getByText('App.tsx')).toBeTruthy()
    expect(screen.getByText('Editing')).toBeTruthy()
    expect(screen.getByText('App').parentElement?.classList.contains('label-row-1')).toBe(true)
    expect(screen.getAllByText('Observed work detail').length).toBeGreaterThan(0)

    const editMilestone = screen.getByRole('button', { name: 'App.tsx' })
    fireEvent.click(editMilestone)
    expect(editMilestone.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('src/App.tsx').closest('[hidden]')).toBeNull()
  })

  it('reconciles machine-wide project readers and keeps one scoped live stream', async () => {
    window.history.replaceState(null, '', '/activity?view=chats')
    const first = { ...activeWorkspace, workspaceId: 'first', name: 'First project' }
    const second = { ...activeWorkspace, workspaceId: 'second', name: 'Second project' }
    const third = { ...activeWorkspace, workspaceId: 'third', name: 'Third project' }
    const disconnected = vi.fn()
    vi.mocked(connectArchitectureFeed).mockImplementation(async (_update, _error, _status, id, _bridge, _signal, transport) =>
      () => disconnected(id, transport))
    const connections = () => vi.mocked(connectArchitectureFeed).mock.calls.map(([, , , id, , , transport]) => [id, transport])
    overviewState = { ...overviewState, workspaces: [first, second] }
    const view = render(<MachineActivityPage />)

    await waitFor(() => expect(connections()).toEqual([['first', 'poll'], ['second', 'poll']]))
    overviewState = { ...overviewState, workspaces: [third, second, first] }
    view.rerender(<MachineActivityPage />)
    await waitFor(() => expect(connections()).toEqual([['first', 'poll'], ['second', 'poll'], ['third', 'poll']]))
    expect(disconnected).not.toHaveBeenCalled()

    overviewState = { ...overviewState, workspaces: [third, second] }
    view.rerender(<MachineActivityPage />)
    await waitFor(() => expect(disconnected.mock.calls).toEqual([['first', 'poll']]))
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'second' } })
    await waitFor(() => expect(connections().at(-1)).toEqual(['second', 'events']))
    expect(connections()).toHaveLength(4)
    expect(disconnected.mock.calls).toEqual([['first', 'poll'], ['second', 'poll'], ['third', 'poll']])
  })

  it('keeps project slots stable and persists the selected project layout', async () => {
    window.history.replaceState(null, '', '/activity?view=timeline')
    const firstWorkspace = { ...activeWorkspace, workspaceId: 'workspace-b', name: 'Beta' }
    const secondWorkspace = { ...activeWorkspace, workspaceId: 'workspace-a', name: 'Alpha' }
    overviewState = { ...overviewState, workspaces: [firstWorkspace, secondWorkspace] }
    const view = render(<MachineActivityPage />)

    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledTimes(2))
    expect([...view.container.querySelectorAll('.machine-project-flow > header strong')]
      .map((element) => element.textContent)).toEqual(['Beta', 'Alpha'])

    overviewState = { ...overviewState, workspaces: [secondWorkspace, firstWorkspace] }
    view.rerender(<MachineActivityPage />)
    expect([...view.container.querySelectorAll('.machine-project-flow > header strong')]
      .map((element) => element.textContent)).toEqual(['Beta', 'Alpha'])

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(view.container.querySelector('.machine-activity-projects--list')).toBeTruthy()
    expect(window.localStorage.getItem('cave.machine-activity.layout')).toBe('list')
  })

  it('shows the shared prompt and a retained public completion summary', async () => {
    window.history.replaceState(null, '', '/activity?view=timeline')
    overviewState = { ...overviewState, workspaces: [activeWorkspace] }
    const view = render(<MachineActivityPage />)
    const sharedActiveUpdate = structuredClone(activeUpdate)
    sharedActiveUpdate.snapshot.activity.latestInstruction = {
      id: 'task-1:turn-1',
      observedAtUtc: '2026-08-23T10:00:00Z',
    }
    sharedActiveUpdate.snapshot.conversation = {
      ...sharedActiveUpdate.snapshot.conversation,
      sharingEnabled: true,
      status: 'Ready',
      messages: [{
        eventId: 'prompt-event', sessionId: 'task-1', turnId: 'turn-1', agentId: null,
        agentType: 'main', isSubagent: false, role: 'User', kind: 'Prompt',
        text: 'Make the Agent flow timeline easier to understand.',
        isTruncated: false, isStreaming: false, occurredAtUtc: '2026-08-23T10:00:00Z',
      }],
    }

    await waitFor(() => expect(connectArchitectureFeed).toHaveBeenCalledOnce())
    await act(async () => feedUpdate?.(sharedActiveUpdate))
    expect((await screen.findAllByText('Make the Agent flow timeline easier to understand.')).length)
      .toBeGreaterThan(0)

    overviewState = {
      ...overviewState,
      workspaces: [{ ...activeWorkspace, activeAgentCount: 0, currentPhase: null }],
    }
    view.rerender(<MachineActivityPage />)
    const completedUpdate = structuredClone(sharedActiveUpdate)
    completedUpdate.observedAtUtc = '2026-08-23T10:05:00Z'
    completedUpdate.snapshot.activity.agents[0].state = 'Completed'
    completedUpdate.snapshot.conversation.messages.push({
      eventId: 'final-event', sessionId: 'task-1', turnId: 'turn-1', agentId: null,
      agentType: 'main', isSubagent: false, role: 'Assistant', kind: 'Final',
      text: 'The stable layout and readable timeline are now verified.',
      isTruncated: false, isStreaming: false, occurredAtUtc: '2026-08-23T10:05:00Z',
    })
    await act(async () => feedUpdate?.(completedUpdate))

    expect(await screen.findByText('Completed summary')).toBeTruthy()
    expect(screen.getAllByText('The stable layout and readable timeline are now verified.').length).toBeGreaterThan(0)
  })

  it('opens a shared Graph URL over a saved Timeline preference and retains its workspace when changing view', () => {
    window.localStorage.setItem('cave.machine-activity.view', 'timeline')
    window.history.replaceState(null, '', '/activity?view=graph&workspace=workspace-1')
    render(<MachineActivityPage />)
    expect(screen.getByRole('button', { name: 'Graph' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }))
    expect(new URLSearchParams(window.location.search).get('workspace')).toBe('workspace-1')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('compact')
  })

  it('honors existing Flow 2 bookmarks', () => {
    window.localStorage.setItem('cave.machine-activity.view', 'timeline')
    window.history.replaceState(null, '', '/activity/flow2?workspace=workspace-1')
    render(<MachineActivityPage />)
    expect(screen.getByRole('button', { name: 'Graph' }).getAttribute('aria-pressed')).toBe('true')
  })
})
