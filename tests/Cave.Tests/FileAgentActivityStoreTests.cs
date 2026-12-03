using System.Text.Json;
using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Activity;
using Cave.Infrastructure.Conversation;

namespace Cave.Tests;

/// <summary>
/// Verifies the repository-local activity stream and its semantic projection.
/// </summary>
public sealed class FileAgentActivityStoreTests
{
    /// <summary>Retains the exact owner through a quiet heartbeat without inventing a recent tool action.</summary>
    [Fact]
    public async Task HookHeartbeatRefreshesOnlyTheObservedOwner()
    {
        var root = CreateWorkspace();
        var now = new DateTimeOffset(2026, 12, 2, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = Directory.CreateDirectory(FileAgentActivityStore.GetActivityDirectory(root));
            await File.WriteAllTextAsync(Path.Combine(directory.FullName, "0001-tool.json"), JsonSerializer.Serialize(new
            {
                schemaVersion = 1, eventId = "tool", kind = "PostToolUse", occurredAtUtc = now.AddMinutes(-6),
                sessionId = "exact-session", turnId = "exact-turn", workspaceRoot = root,
                toolName = "apply_patch", paths = Array.Empty<string>(), summary = "Earlier detailed work",
            }));
            await File.WriteAllTextAsync(Path.Combine(directory.FullName, "0002-heartbeat.json"), JsonSerializer.Serialize(new
            {
                schemaVersion = 1, eventId = "heartbeat", kind = "HookHeartbeat", occurredAtUtc = now,
                sessionId = "exact-session", turnId = "exact-turn", workspaceRoot = root, paths = Array.Empty<string>(),
            }));
            var store = new FileAgentActivityStore(new FixedTimeProvider(now));
            var owner = await store.ResolveExactAsync(root, "exact-session", CancellationToken.None);
            Assert.NotNull(owner);
            Assert.True(owner.IsActive);
            Assert.Equal("exact-turn", owner.TurnId);
            Assert.Equal(now, owner.ObservedAtUtc);
            var agent = Assert.Single((await store.ReadAsync(root, CreateGraph(), CancellationToken.None)).Agents);
            Assert.Equal(AgentWorkState.Active, agent.State);
            Assert.Null(agent.LastObservedActivity);
            Assert.Null(agent.SummaryEvidence);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a newer temporary fork cannot replace the exact main-task binding.
    /// </summary>
    [Fact]
    public async Task ResolveAsyncExcludesMarkedEphemeralSession()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 23, 13, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            foreach (var item in new[]
                     {
                         new { EventId = "main", SessionId = "main-session", OccurredAt = observedAt },
                         new { EventId = "memo", SessionId = "memo-session", OccurredAt = observedAt.AddSeconds(1) },
                     })
            {
                var payload = new
                {
                    schemaVersion = 1,
                    eventId = item.EventId,
                    kind = "SessionStart",
                    occurredAtUtc = item.OccurredAt,
                    sessionId = item.SessionId,
                    turnId = (string?)null,
                    workspaceRoot,
                    toolName = (string?)null,
                    isMutation = false,
                    phase = "Thinking",
                    paths = Array.Empty<string>(),
                    summary = "Thinking",
                };
                await File.WriteAllTextAsync(
                    Path.Combine(directory, $"{item.OccurredAt:yyyyMMddHHmmssfffffff}-{item.EventId}.json"),
                    JsonSerializer.Serialize(payload));
            }

            await EphemeralConversationSession.MarkAsync(
                workspaceRoot,
                "memo-session",
                "main-session",
                observedAt.AddSeconds(1),
                CancellationToken.None);
            var store = new FileAgentActivityStore(new FixedTimeProvider(observedAt.AddSeconds(2)));

            var binding = await store.ResolveAsync(workspaceRoot, CancellationToken.None);
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            Assert.NotNull(binding);
            Assert.Equal("main-session", binding.SessionId);
            Assert.DoesNotContain(overlay.Agents, item => item.AgentId.Contains("memo-session", StringComparison.Ordinal));
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that exact declared project scope remains distinguishable from observed hook activity.
    /// </summary>
    [Fact]
    public async Task AppendScopeMapsExactProjectAsDeclaredEvidence()
    {
        var workspaceRoot = CreateWorkspace();
        var now = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var store = new FileAgentActivityStore(new FixedTimeProvider(now));
            await store.AppendScopeAsync(
                workspaceRoot,
                new AgentScopeDeclaration(
                    "agent-main",
                    "implementation",
                    IsSubagent: false,
                    AgentWorkState.Active,
                    "Implement live activity",
                    ["Cave.Application"],
                    [],
                    [],
                    []),
                CancellationToken.None);

            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            var agent = Assert.Single(overlay.Agents);
            Assert.Equal(AgentWorkState.Active, agent.State);
            Assert.Equal(AgentActivityPhase.Working, agent.Phase);
            Assert.True(agent.HasDeclaredScope);
            Assert.False(agent.HasObservedActivity);
            var node = Assert.Single(overlay.Nodes);
            Assert.Equal("project:application", node.NodeId);
            Assert.Equal(AgentActivityEvidenceKind.Declared, node.Evidence);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that main-agent scope is attached to the exact hook-observed task instead of
    /// materializing a second synthetic main agent.
    /// </summary>
    [Fact]
    public async Task AppendScopeBindsMainDeclarationToObservedTask()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 23, 20, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608232000000000000-prompt.json"),
                JsonSerializer.Serialize(new
                {
                    schemaVersion = 1,
                    eventId = "prompt",
                    kind = "UserPromptSubmit",
                    occurredAtUtc = observedAt,
                    sessionId = "task-1",
                    turnId = "turn-1",
                    isSubagent = false,
                    workspaceRoot,
                    paths = Array.Empty<string>(),
                    summary = "New instruction received",
                }));

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(observedAt.AddSeconds(1)));
            await store.AppendScopeAsync(
                workspaceRoot,
                new AgentScopeDeclaration(
                    "session:task-1",
                    "main",
                    IsSubagent: false,
                    AgentWorkState.Active,
                    "Implementing the timeline",
                    ["Cave.Application"],
                    [],
                    [],
                    []),
                CancellationToken.None);

            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            var agent = Assert.Single(overlay.Agents);
            Assert.Equal("session:task-1", agent.AgentId);
            Assert.True(agent.HasObservedActivity);
            Assert.True(agent.HasDeclaredScope);
            Assert.Equal("task-1:turn-1", agent.LatestInstruction?.Id);
            Assert.Equal(observedAt, agent.UpdatedAtUtc);
            Assert.Equal("Implementing the timeline", agent.Summary);
            Assert.Contains(overlay.Nodes, node => node.AgentId == agent.AgentId
                && node.Evidence == AgentActivityEvidenceKind.Declared);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that independent exact identities and old guessed scopes cannot inherit each other's lifecycle.
    /// </summary>
    [Fact]
    public async Task ExactScopesCannotReviveTerminalTasksOrAuthorizeUnobservedChats()
    {
        const string oldChat = "2fdce321-6c53-469a-9d41-071cafc00cb0";
        const string newChat = "9342f414-869f-47a6-8f30-e8877da476d1";
        const string anotherChat = "dcab733d-4a90-413d-bac7-1dbaf43e11dc";
        var workspaceRoot = CreateWorkspace();
        var now = new DateTimeOffset(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);
        var store = new FileAgentActivityStore(new FixedTimeProvider(now));
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            foreach (var (kind, offset, sessionId, summary, state) in new[]
            {
                ("UserPromptSubmit", -12, oldChat, "Old prompt", (string?)null),
                ("Stop", -10, oldChat, "", null),
                ("ScopeDeclared", -8, oldChat, "Wrongly attributed by the old version", "Active"),
                ("UserPromptSubmit", -5, anotherChat, "Another prompt", null),
            })
            {
                var stamp = now.AddSeconds(offset);
                await File.WriteAllTextAsync(Path.Combine(directory, $"{stamp:yyyyMMddHHmmssfffffff}-{kind}.json"),
                    JsonSerializer.Serialize(new
                    {
                        schemaVersion = 1, eventId = $"{kind}:{sessionId}", kind, occurredAtUtc = stamp, sessionId,
                        turnId = "turn", isSubagent = false, workspaceRoot, paths = Array.Empty<string>(), summary, state,
                    }));
            }

            await store.AppendScopeAsync(workspaceRoot,
                new(newChat, "CAVE Test", false, AgentWorkState.Active, "New focus", [], [], [], []),
                CancellationToken.None);
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);
            Assert.Equal(3, overlay.Agents.Count);
            var old = Assert.Single(overlay.Agents, agent => agent.AgentId == $"session:{oldChat}");
            Assert.Equal(AgentWorkState.Idle, old.State);
            Assert.False(old.HasDeclaredScope);
            Assert.DoesNotContain("Wrongly", old.Summary ?? "");
            var declared = Assert.Single(overlay.Agents, agent => agent.AgentId == $"session:{newChat}");
            Assert.Equal("New focus", declared.Summary);
            Assert.False(declared.HasObservedActivity);
            Assert.Null(declared.LatestInstruction);
            Assert.Null(await store.ResolveExactAsync(workspaceRoot, newChat, CancellationToken.None));
            Assert.False((await store.ResolveExactAsync(workspaceRoot, oldChat, CancellationToken.None))?.IsActive);
            Assert.True((await store.ResolveExactAsync(workspaceRoot, anotherChat, CancellationToken.None))?.IsActive);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that an old label is not guessed to be a nearby observed task.
    /// </summary>
    [Fact]
    public async Task LegacyLabelRemainsSeparateFromObservedTask()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 23, 20, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var events = new object[]
            {
                new
                {
                    schemaVersion = 1,
                    eventId = "prompt",
                    kind = "UserPromptSubmit",
                    occurredAtUtc = observedAt,
                    sessionId = "task-1",
                    turnId = "turn-1",
                    agentId = (string?)null,
                    agentType = "main",
                    isSubagent = false,
                    workspaceRoot,
                    paths = Array.Empty<string>(),
                    summary = "New instruction received",
                    state = (string?)null,
                    scope = (object?)null,
                },
                new
                {
                    schemaVersion = 1,
                    eventId = "legacy-scope",
                    kind = "ScopeDeclared",
                    occurredAtUtc = observedAt.AddSeconds(1),
                    sessionId = (string?)null,
                    turnId = (string?)null,
                    agentId = "main",
                    agentType = "main",
                    isSubagent = false,
                    workspaceRoot,
                    paths = Array.Empty<string>(),
                    summary = "Implementing the timeline",
                    state = "Active",
                    scope = new
                    {
                        projects = new[] { "Cave.Application" },
                        namespaces = Array.Empty<string>(),
                        classes = Array.Empty<string>(),
                        files = Array.Empty<string>(),
                    },
                },
                new
                {
                    schemaVersion = 1,
                    eventId = "tool",
                    kind = "PostToolUse",
                    occurredAtUtc = observedAt.AddSeconds(2),
                    sessionId = "task-1",
                    turnId = "turn-1",
                    agentId = (string?)null,
                    agentType = "main",
                    isSubagent = false,
                    workspaceRoot,
                    paths = new[] { "src/Cave.Application/ArchitectureSnapshotService.cs" },
                    summary = "Reading architecture",
                    state = (string?)null,
                    scope = (object?)null,
                },
            };
            for (var index = 0; index < events.Length; index++)
            {
                await File.WriteAllTextAsync(
                    Path.Combine(directory, $"2026082320000{index}0000000-{index}.json"),
                    JsonSerializer.Serialize(events[index]));
            }

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(observedAt.AddSeconds(3)));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            Assert.Equal(2, overlay.Agents.Count);
            var observed = Assert.Single(overlay.Agents, agent => agent.HasObservedActivity);
            Assert.Equal("session:task-1", observed.AgentId);
            Assert.False(observed.HasDeclaredScope);
            var declared = Assert.Single(overlay.Agents, agent => agent.HasDeclaredScope);
            Assert.Equal("main", declared.AgentId);
            Assert.False(declared.HasObservedActivity);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that privacy-minimized PostToolUse paths create objective node and recent-edit evidence.
    /// </summary>
    [Fact]
    public async Task PostToolUseMapsObservedPathAndRecentEdit()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var payload = new
            {
                schemaVersion = 1,
                eventId = "event-1",
                kind = "PostToolUse",
                occurredAtUtc = observedAt,
                sessionId = "session-1",
                turnId = "turn-1",
                workspaceRoot,
                toolName = "apply_patch",
                isMutation = true,
                phase = "Editing",
                paths = new[] { "src/Cave.Application/ArchitectureSnapshotService.cs" },
                summary = "apply_patch: src/Cave.Application/ArchitectureSnapshotService.cs",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-event-1.json"),
                JsonSerializer.Serialize(payload));
            var readPayload = new
            {
                schemaVersion = 1,
                eventId = "event-2",
                kind = "PostToolUse",
                occurredAtUtc = observedAt.AddMilliseconds(500),
                sessionId = "session-1",
                turnId = "turn-1",
                workspaceRoot,
                toolName = "read_file",
                isMutation = false,
                phase = "Reading",
                paths = new[] { "src/Cave.Application/ArchitectureSnapshotService.cs" },
                summary = "read_file: src/Cave.Application/ArchitectureSnapshotService.cs",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200005000000-event-2.json"),
                JsonSerializer.Serialize(readPayload));

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(observedAt.AddSeconds(1)));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            var agent = Assert.Single(overlay.Agents);
            Assert.Equal("session:session-1", agent.AgentId);
            Assert.True(agent.HasObservedActivity);
            Assert.False(agent.HasDeclaredScope);
            Assert.Equal(AgentWorkState.Active, agent.State);
            Assert.Equal(AgentActivityPhase.Reading, agent.Phase);
            Assert.Equal(AgentActivityEvidenceKind.Observed, Assert.Single(overlay.Nodes).Evidence);
            Assert.Equal("src/Cave.Application/ArchitectureSnapshotService.cs", Assert.Single(overlay.RecentEdits).FilePath);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that activity still maps to a project when CodeGraph omits the edited symbol kind.
    /// </summary>
    [Fact]
    public async Task PostToolUseFallsBackToContainingProjectForUnprojectedSource()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var payload = new
            {
                schemaVersion = 1,
                eventId = "typescript-function",
                kind = "PostToolUse",
                occurredAtUtc = observedAt,
                sessionId = "session-ui",
                turnId = "turn-1",
                workspaceRoot,
                toolName = "apply_patch",
                isMutation = true,
                paths = new[] { "src/Cave.Ui/src/api.ts" },
                summary = "apply_patch: src/Cave.Ui/src/api.ts",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-typescript-function.json"),
                JsonSerializer.Serialize(payload));
            var graph = ArchitectureGraph.Create(
                [
                    new ArchitectureNode(
                        "project:ui",
                        ArchitectureNodeKind.Project,
                        "cave-ui",
                        null,
                        "src/Cave.Ui",
                        "TypeScript package",
                        "project",
                        ["typescript"],
                        []),
                ],
                []);

            var store = new FileAgentActivityStore(new FixedTimeProvider(observedAt));
            var overlay = await store.ReadAsync(workspaceRoot, graph, CancellationToken.None);

            Assert.Equal("project:ui", Assert.Single(overlay.Nodes).NodeId);
            Assert.Empty(overlay.UnmappedPaths);
            Assert.Equal("src/Cave.Ui/src/api.ts", Assert.Single(overlay.RecentEdits).FilePath);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that an abandoned active declaration becomes idle instead of pulsing forever.
    /// </summary>
    [Fact]
    public async Task ActiveDeclarationExpiresWithoutFreshEvidence()
    {
        var workspaceRoot = CreateWorkspace();
        var declaredAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var payload = new
            {
                schemaVersion = 1,
                eventId = "scope-active",
                kind = "ScopeDeclared",
                occurredAtUtc = declaredAt,
                agentId = "agent-sub",
                agentType = "implementation",
                isSubagent = true,
                workspaceRoot,
                paths = Array.Empty<string>(),
                summary = "Implementing activity indicators",
                state = "Active",
                scope = new
                {
                    projects = new[] { "Cave.Application" },
                    namespaces = Array.Empty<string>(),
                    classes = Array.Empty<string>(),
                    files = Array.Empty<string>(),
                },
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-scope-active.json"),
                JsonSerializer.Serialize(payload));

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(declaredAt.AddMinutes(5).AddSeconds(1)));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            var agent = Assert.Single(overlay.Agents);
            Assert.Equal(AgentWorkState.Idle, agent.State);
            Assert.Equal(AgentActivityEvidenceKind.Declared, Assert.Single(overlay.Nodes).Evidence);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that long reasoning gaps remain live while a turn still holds its bounded lease.
    /// </summary>
    [Fact]
    public async Task ActiveAgentSurvivesASeveralMinuteThinkingGap()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-thinking.json"),
                JsonSerializer.Serialize(new
                {
                    schemaVersion = 1,
                    eventId = "thinking",
                    kind = "UserPromptSubmit",
                    occurredAtUtc = observedAt,
                    sessionId = "session-thinking",
                    turnId = "turn-1",
                    workspaceRoot,
                    phase = "Thinking",
                    paths = Array.Empty<string>(),
                    summary = "New instruction received",
                }));

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(observedAt.AddMinutes(4)));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            Assert.Equal(AgentWorkState.Active, Assert.Single(overlay.Agents).State);
            Assert.Equal(AgentActivitySourceStatus.Ready, overlay.SourceStatus);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a terminal event wins a concurrent timestamp tie.
    /// </summary>
    [Theory]
    [InlineData("Stop")]
    [InlineData("Interrupt")]
    public async Task TurnTerminalEventWinsTimestampTieWithActiveToolEvent(string terminalKind)
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var active = new
            {
                schemaVersion = 1,
                eventId = "z-active",
                kind = "PostToolUse",
                occurredAtUtc = observedAt,
                sessionId = "session-tie",
                turnId = "turn-1",
                workspaceRoot,
                toolName = "Bash",
                phase = "Reading",
                paths = Array.Empty<string>(),
                summary = "Reading workspace evidence",
            };
            var stopped = new
            {
                schemaVersion = 1,
                eventId = "a-stop",
                kind = terminalKind,
                occurredAtUtc = observedAt,
                sessionId = "session-tie",
                turnId = "turn-1",
                workspaceRoot,
                paths = Array.Empty<string>(),
                summary = "Waiting for the next turn",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-a-stop.json"),
                JsonSerializer.Serialize(stopped));
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-z-active.json"),
                JsonSerializer.Serialize(active));

            var store = new FileAgentActivityStore(new FixedTimeProvider(observedAt));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            Assert.Equal(AgentWorkState.Idle, Assert.Single(overlay.Agents).State);
            var binding = await store.ResolveAsync(workspaceRoot, CancellationToken.None);
            Assert.NotNull(binding);
            Assert.Equal("session-tie", binding.SessionId);
            Assert.False(binding.IsActive);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that newer observed lifecycle evidence overrides an older active declaration.
    /// </summary>
    [Fact]
    public async Task SubagentStopOverridesEarlierActiveDeclaration()
    {
        var workspaceRoot = CreateWorkspace();
        var declaredAt = new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var declaration = new
            {
                schemaVersion = 1,
                eventId = "scope-active",
                kind = "ScopeDeclared",
                occurredAtUtc = declaredAt,
                agentId = "agent-sub",
                sessionId = "parent-session",
                agentType = "implementation",
                isSubagent = true,
                workspaceRoot,
                paths = Array.Empty<string>(),
                summary = "Implementing activity indicators",
                state = "Active",
                scope = new
                {
                    projects = new[] { "Cave.Application" },
                    namespaces = Array.Empty<string>(),
                    classes = Array.Empty<string>(),
                    files = Array.Empty<string>(),
                },
            };
            var stopped = new
            {
                schemaVersion = 1,
                eventId = "subagent-stop",
                kind = "SubagentStop",
                occurredAtUtc = declaredAt.AddSeconds(30),
                agentId = "agent-sub",
                agentType = "implementation",
                isSubagent = true,
                workspaceRoot,
                paths = Array.Empty<string>(),
                summary = "Subagent completed",
            };
            var worked = new
            {
                schemaVersion = 1,
                eventId = "subagent-work",
                kind = "PostToolUse",
                occurredAtUtc = declaredAt.AddSeconds(15),
                agentId = "agent-sub",
                sessionId = "parent-session",
                isSubagent = true,
                workspaceRoot,
                toolName = "Bash",
                paths = Array.Empty<string>(),
                summary = "Validated the activity indicator tests",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200000000000-scope-active.json"),
                JsonSerializer.Serialize(declaration));
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200150000000-subagent-work.json"),
                JsonSerializer.Serialize(worked));
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171200300000000-subagent-stop.json"),
                JsonSerializer.Serialize(stopped));

            var store = new FileAgentActivityStore(
                new FixedTimeProvider(declaredAt.AddSeconds(31)));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            var agent = Assert.Single(overlay.Agents);
            Assert.Equal(AgentWorkState.Completed, agent.State);
            Assert.Equal(declaredAt.AddSeconds(30), agent.UpdatedAtUtc);
            Assert.Equal("Implementing activity indicators", agent.Summary);
            Assert.Equal("Validated the activity indicator tests", agent.LastObservedActivity);
            Assert.Equal("session:parent-session", agent.ParentAgentId);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a new prompt exposes only a stable instruction boundary and never requires prompt content.
    /// </summary>
    [Fact]
    public async Task UserPromptSubmitPublishesInstructionMarker()
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 17, 12, 5, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            var payload = new
            {
                schemaVersion = 1,
                eventId = "instruction-event",
                kind = "UserPromptSubmit",
                occurredAtUtc = observedAt,
                sessionId = "session-1",
                turnId = "turn-2",
                workspaceRoot,
                paths = Array.Empty<string>(),
                summary = "New instruction received",
                phase = "Thinking",
            };
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608171205000000000-instruction-event.json"),
                JsonSerializer.Serialize(payload));

            var store = new FileAgentActivityStore(new FixedTimeProvider(observedAt));
            var overlay = await store.ReadAsync(workspaceRoot, CreateGraph(), CancellationToken.None);

            Assert.NotNull(overlay.LatestInstruction);
            Assert.Equal("session-1:turn-2", overlay.LatestInstruction.Id);
            Assert.Equal(observedAt, overlay.LatestInstruction.ObservedAtUtc);
            var agent = Assert.Single(overlay.Agents);
            Assert.Null(agent.Summary);
            Assert.Null(agent.LastObservedActivity);
            Assert.Equal(AgentActivityPhase.Thinking, agent.Phase);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that the browser bridge receives the exact main-task identity and respects lifecycle ownership.
    /// </summary>
    [Theory]
    [InlineData("Stop")]
    [InlineData("Interrupt")]
    public async Task ResolveAsyncTracksExactMainTaskUntilObservedTerminal(string terminalKind)
    {
        var workspaceRoot = CreateWorkspace();
        var observedAt = new DateTimeOffset(2026, 8, 23, 9, 0, 0, TimeSpan.Zero);
        try
        {
            var directory = FileAgentActivityStore.GetActivityDirectory(workspaceRoot);
            Directory.CreateDirectory(directory);
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608230900000000000-prompt.json"),
                JsonSerializer.Serialize(new
                {
                    schemaVersion = 1,
                    eventId = "prompt",
                    kind = "UserPromptSubmit",
                    occurredAtUtc = observedAt,
                    sessionId = "01exact-task",
                    turnId = "turn-active",
                    isSubagent = false,
                    workspaceRoot,
                    paths = Array.Empty<string>(),
                }));

            var store = new FileAgentActivityStore(new FixedTimeProvider(observedAt.AddSeconds(1)));
            var active = await store.ResolveAsync(workspaceRoot, CancellationToken.None);

            Assert.NotNull(active);
            Assert.Equal("01exact-task", active.SessionId);
            Assert.Equal("turn-active", active.TurnId);
            Assert.True(active.IsActive);

            var quietLongRunningStore = new FileAgentActivityStore(
                new FixedTimeProvider(observedAt.AddMinutes(30)));
            var quietLongRunning = await quietLongRunningStore.ResolveAsync(
                workspaceRoot,
                CancellationToken.None);

            Assert.NotNull(quietLongRunning);
            Assert.True(quietLongRunning.IsActive);

            var stoppedAt = observedAt.AddSeconds(2);
            await File.WriteAllTextAsync(
                Path.Combine(directory, "202608230900020000000-stop.json"),
                JsonSerializer.Serialize(new
                {
                    schemaVersion = 1,
                    eventId = "stop",
                    kind = terminalKind,
                    occurredAtUtc = stoppedAt,
                    sessionId = "01exact-task",
                    turnId = "turn-active",
                    isSubagent = false,
                    workspaceRoot,
                    paths = Array.Empty<string>(),
                }));

            var idleStore = new FileAgentActivityStore(new FixedTimeProvider(stoppedAt.AddSeconds(1)));
            var idle = await idleStore.ResolveAsync(workspaceRoot, CancellationToken.None);

            Assert.NotNull(idle);
            Assert.Equal("01exact-task", idle.SessionId);
            Assert.Equal("turn-active", idle.TurnId);
            Assert.False(idle.IsActive);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    private static string CreateWorkspace()
    {
        var path = Path.Combine(Path.GetTempPath(), "cave-activity-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path);
        return path;
    }

    private static ArchitectureGraph CreateGraph() => ArchitectureGraph.Create(
        [
            new ArchitectureNode(
                "project:application",
                ArchitectureNodeKind.Project,
                "Cave.Application",
                null,
                "Cave.Application",
                null,
                "core",
                [],
                [new SourceLocation("src/Cave.Application/ArchitectureSnapshotService.cs", 1, 70)]),
        ],
        []);

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
