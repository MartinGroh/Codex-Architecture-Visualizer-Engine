using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Activity;
using Cave.Infrastructure.Conversation;
using Cave.Infrastructure.Demo;
using Cave.Infrastructure.Live;
using Cave.Infrastructure.Sample;
using Cave.Infrastructure.Workspaces;
using Cave.Mcp;

namespace Cave.Tests;

/// <summary>
/// Verifies the live contract shared by the CAVE MCP App and its private poll tool.
/// </summary>
public sealed class CaveToolsLiveTests
{
    /// <summary>Scope receipts contain the current graph without arming detailed hook capture.</summary>
    [Fact]
    public async Task ScopeReceiptDoesNotRenewToolCaptureButOpeningAndPollingDo()
    {
        var root = Directory.CreateTempSubdirectory("cave-mcp-demand-").FullName;
        var clock = new MutableTimeProvider(DateTimeOffset.UnixEpoch);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = deadline.Token;
        try
        {
            var activity = new FileAgentActivityStore(clock);
            var conversation = new FileConversationStore();
            var snapshots = new ArchitectureSnapshotService(new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream), activity,
                new WorkspaceConversationService(conversation, new DemoCodexGoalProvider(clock), clock),
                clock, TestTelemetry.Create());
            var demand = new WorkspaceToolCaptureDemand(clock);
            var factory = new WorkspaceGraphMonitorFactory(snapshots, clock);
            await using var registry = new WorkspaceGraphMonitorRegistry(factory,
                new MachineWorkspaceCatalogStore(Path.Combine(root, ".catalog"), clock));
            var tools = new CaveTools(registry, activity, conversation, new CaveInfoService(new EmptyUsageProvider()), demand);
            var marker = Path.Combine(root, ".cave", "activity", "viewer-demand.json");

            var result = await tools.SetScopeAsync(root, "synthetic-lead", AgentWorkState.Active, "Declared implementation",
                cancellationToken: token);
            var receipt = result.StructuredContent!.Value;
            var receiptUpdate = receipt.GetProperty("update");
            var agent = Assert.Single(receiptUpdate.GetProperty("snapshot").GetProperty("activity").GetProperty("agents").EnumerateArray());
            Assert.Equal("Declared implementation", agent.GetProperty("summary").GetString());
            Assert.True(receiptUpdate.GetProperty("activityChanged").GetBoolean());
            Assert.False(File.Exists(marker));

            var opened = (await tools.ShowArchitectureAsync(root, token)).StructuredContent!.Value;
            var subscriptionId = opened.GetProperty("subscriptionId").GetString()!;
            Assert.Equal(receipt.GetProperty("subscriptionId").GetString(), subscriptionId);
            var firstMarker = await File.ReadAllTextAsync(marker, token);

            clock.Advance(TimeSpan.FromSeconds(36));
            result = await tools.SetScopeAsync(root, "synthetic-lead", AgentWorkState.Completed, "Declared finish",
                cancellationToken: token);
            var nextVersion = result.StructuredContent!.Value.GetProperty("update").GetProperty("version").GetInt64();
            Assert.True(nextVersion > receiptUpdate.GetProperty("version").GetInt64());
            Assert.Equal(firstMarker, await File.ReadAllTextAsync(marker, token));

            var polled = (await tools.PollArchitectureAsync(subscriptionId, nextVersion - 1, token)).StructuredContent!.Value;
            Assert.Equal(nextVersion, polled.GetProperty("update").GetProperty("version").GetInt64());
            Assert.NotEqual(firstMarker, await File.ReadAllTextAsync(marker, token));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>Verifies that the last reader parks the watcher and a later read catches up from current files.</summary>
    [Fact]
    public async Task LastReaderParksWatcherAndNextReadRefreshesTheWorkspace()
    {
        var root = Directory.CreateTempSubdirectory("cave-monitor-hibernation-").FullName;
        using var clock = new ManualIdleTimeProvider();
        var git = new CountingGitDeltaProvider();
        try
        {
            var snapshots = new ArchitectureSnapshotService(new SampleSemanticIndex(),
                new GitDeltaService(git, GitBaselineRequest.Upstream), new FileAgentActivityStore(clock),
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(clock), clock),
                clock, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitor(root, snapshots, clock);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var initial = await monitor.GetCurrentAsync(deadline.Token);
            var connected = monitor.WaitForUpdateAsync(initial.Version, TimeSpan.FromSeconds(4), deadline.Token);
            Assert.False(clock.Advance(TimeSpan.FromSeconds(16)));
            await File.WriteAllTextAsync(Path.Combine(root, "Visible.cs"), "class Visible {}", deadline.Token);
            var visible = await connected;
            Assert.Contains("Visible.cs", visible.ChangedPaths);

            Assert.True(clock.Advance(TimeSpan.FromSeconds(15)));
            await Task.Delay(TimeSpan.FromMilliseconds(100), deadline.Token);
            var beforeHiddenEdit = git.Reads;
            await File.WriteAllTextAsync(Path.Combine(root, "Hidden.cs"), "class Hidden {}", deadline.Token);
            await Task.Delay(TimeSpan.FromMilliseconds(700), deadline.Token);
            Assert.Equal(beforeHiddenEdit, git.Reads);

            // An existing MCP client can resume after a version that is already greater than one.
            Assert.True(visible.Version > 1);
            var resumed = await monitor.WaitForUpdateAsync(visible.Version, TimeSpan.FromSeconds(4), deadline.Token);
            Assert.True(resumed.Version > visible.Version);
            Assert.Equal(beforeHiddenEdit + 1, git.Reads);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>Quiet subscribers share one reconciliation while active work retains the faster cadence.</summary>
    [Fact]
    public async Task SubscribersShareOneOverlayReadPerWorkspace()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        var clock = new MutableTimeProvider(DateTimeOffset.UnixEpoch);
        var activity = new CountingActivityStore();
        try
        {
            var snapshots = new ArchitectureSnapshotService(new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream), activity,
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(clock), clock),
                clock, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitor(workspaceRoot, snapshots, clock);
            var initial = await monitor.GetCurrentAsync(CancellationToken.None);
            var reads = activity.ReadCount;

            clock.Advance(TimeSpan.FromSeconds(2));
            await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => monitor.WaitForUpdateAsync(
                initial.Version, TimeSpan.FromMilliseconds(100), CancellationToken.None)));
            Assert.Equal(reads, activity.ReadCount);

            clock.Advance(TimeSpan.FromSeconds(13));
            activity.Overlay = AgentActivityOverlay.Empty with
            {
                Agents = [new("agent", "main", false, AgentWorkState.Active, AgentActivityPhase.Reading,
                    null, true, false, clock.GetUtcNow(), clock.GetUtcNow())],
            };
            var updates = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => monitor.WaitForUpdateAsync(
                initial.Version, TimeSpan.FromSeconds(2), CancellationToken.None)));
            Assert.All(updates, update => Assert.Equal(initial.Version + 1, update.Version));
            Assert.Equal(reads + 1, activity.ReadCount);

            clock.Advance(TimeSpan.FromSeconds(2));
            activity.Overlay = AgentActivityOverlay.Empty;
            var idle = await monitor.WaitForUpdateAsync(updates[0].Version, TimeSpan.FromSeconds(2), CancellationToken.None);
            Assert.Empty(idle.Snapshot.Activity.Agents);
            Assert.Equal(reads + 2, activity.ReadCount);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a client read publishes an expired activity state without requiring another file event.
    /// </summary>
    [Fact]
    public async Task CurrentSnapshotReevaluatesActivityFreshnessWithoutFileChange()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        var timeProvider = new MutableTimeProvider(
            new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero));

        try
        {
            var activityStore = new FileAgentActivityStore(timeProvider);
            await activityStore.AppendScopeAsync(
                workspaceRoot,
                new AgentScopeDeclaration(
                    "agent-sub",
                    "implementation",
                    IsSubagent: true,
                    AgentWorkState.Active,
                    "Implementing live indicators",
                    [],
                    [],
                    [],
                    []),
                CancellationToken.None);
            var snapshotService = new ArchitectureSnapshotService(
                new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                activityStore,
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(timeProvider), timeProvider),
                timeProvider, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitorFactory(snapshotService, timeProvider)
                .Create(workspaceRoot);

            var initial = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.Equal(AgentWorkState.Active, Assert.Single(initial.Snapshot.Activity.Agents).State);
            var unchangedActive = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.Equal(initial.Version, unchangedActive.Version);

            timeProvider.Advance(TimeSpan.FromMinutes(5).Add(TimeSpan.FromSeconds(1)));
            var refreshed = await monitor.GetCurrentAsync(CancellationToken.None);

            Assert.True(refreshed.Version > initial.Version);
            Assert.True(refreshed.ActivityChanged);
            Assert.Empty(refreshed.ChangedPaths);
            Assert.Equal(AgentWorkState.Idle, Assert.Single(refreshed.Snapshot.Activity.Agents).State);
            var unchangedIdle = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.Equal(refreshed.Version, unchangedIdle.Version);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a burst of hook events cannot be lost between channel draining and refresh.
    /// </summary>
    [Fact]
    public async Task MonitorEventuallyPublishesLatestActivityFromRapidBurst()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        var timeProvider = new MutableTimeProvider(
            new DateTimeOffset(2026, 8, 17, 12, 0, 0, TimeSpan.Zero));

        try
        {
            var activityStore = new FileAgentActivityStore(timeProvider);
            var snapshotService = new ArchitectureSnapshotService(
                new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                activityStore,
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(timeProvider), timeProvider),
                timeProvider, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitorFactory(snapshotService, timeProvider)
                .Create(workspaceRoot);
            var current = await monitor.GetCurrentAsync(CancellationToken.None);

            for (var index = 1; index <= 25; index++)
            {
                timeProvider.Advance(TimeSpan.FromMilliseconds(1));
                await activityStore.AppendScopeAsync(
                    workspaceRoot,
                    new AgentScopeDeclaration(
                        "agent-main",
                        "implementation",
                        IsSubagent: false,
                        AgentWorkState.Active,
                        $"Burst {index}",
                        [index % 2 == 0 ? "Cave.Application" : "Cave.Host"],
                        [],
                        [],
                        []),
                    CancellationToken.None);
            }

            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            while (current.Snapshot.Activity.Agents.SingleOrDefault()?.Summary != "Burst 25")
            {
                current = await monitor.WaitForUpdateAsync(
                    current.Version,
                    TimeSpan.FromMilliseconds(500),
                    timeout.Token);
            }

            Assert.True(current.ActivityChanged);
            Assert.Equal("Burst 25", Assert.Single(current.Snapshot.Activity.Agents).Summary);
            Assert.Contains(
                current.Snapshot.Activity.Nodes,
                node => node.AgentId == "agent-main" && node.NodeId == "project:Cave.Host");
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that changing the opt-in conversation setting refreshes only live overlays.
    /// </summary>
    [Fact]
    public async Task MonitorPublishesConversationSharingChange()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        try
        {
            var conversationStore = new FileConversationStore();
            var snapshotService = new ArchitectureSnapshotService(
                new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                new FileAgentActivityStore(TimeProvider.System),
                new WorkspaceConversationService(conversationStore, new DemoCodexGoalProvider(TimeProvider.System), TimeProvider.System),
                TimeProvider.System, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitorFactory(snapshotService, TimeProvider.System)
                .Create(workspaceRoot);
            var initial = await monitor.GetCurrentAsync(CancellationToken.None);

            await conversationStore.SetSharingAsync(workspaceRoot, enabled: true, CancellationToken.None);
            var update = await monitor.WaitForUpdateAsync(
                initial.Version,
                TimeSpan.FromSeconds(5),
                CancellationToken.None);

            Assert.True(update.ConversationChanged);
            Assert.True(update.Snapshot.Conversation.SharingEnabled);
            Assert.False(update.ActivityChanged);
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that a source-file change advances the app subscription version.
    /// </summary>
    [Fact]
    public async Task PollReturnsNewVersionAfterSourceChange()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);

        try
        {
            var snapshotService = new ArchitectureSnapshotService(
                new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                new FileAgentActivityStore(TimeProvider.System),
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(TimeProvider.System), TimeProvider.System),
                TimeProvider.System, TestTelemetry.Create());
            var factory = new WorkspaceGraphMonitorFactory(snapshotService, TimeProvider.System);
            await using var registry = new WorkspaceGraphMonitorRegistry(
                factory,
                new MachineWorkspaceCatalogStore(
                    Path.Combine(workspaceRoot, ".catalog"),
                    TimeProvider.System));
            var tools = CreateTools(registry);

            var initialResult = await tools.ShowArchitectureAsync(workspaceRoot, CancellationToken.None);
            var initial = initialResult.StructuredContent!.Value;
            var subscriptionId = initial.GetProperty("subscriptionId").GetString()!;
            var initialVersion = initial.GetProperty("update").GetProperty("version").GetInt64();

            await File.WriteAllTextAsync(
                Path.Combine(workspaceRoot, "LiveProbe.cs"),
                "internal sealed class LiveProbe;",
                CancellationToken.None);

            var pollResult = await tools.PollArchitectureAsync(
                subscriptionId,
                initialVersion,
                CancellationToken.None);
            var update = pollResult.StructuredContent!.Value.GetProperty("update");

            Assert.True(update.GetProperty("version").GetInt64() > initialVersion);
            Assert.Contains(
                "LiveProbe.cs",
                update.GetProperty("changedPaths").EnumerateArray().Select(path => path.GetString()));
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that Git branch and commit control-file changes refresh the snapshot without leaking internal paths.
    /// </summary>
    [Fact]
    public async Task PollReturnsNewVersionAfterGitIdentityChange()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        var refsDirectory = Path.Combine(workspaceRoot, ".git", "refs", "heads");
        Directory.CreateDirectory(refsDirectory);

        try
        {
            await File.WriteAllTextAsync(Path.Combine(workspaceRoot, ".git", "HEAD"), "ref: refs/heads/main\n");
            var referencePath = Path.Combine(refsDirectory, "main");
            await File.WriteAllTextAsync(referencePath, "abc123\n");
            var snapshotService = new ArchitectureSnapshotService(
                new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                new FileAgentActivityStore(TimeProvider.System),
                new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(TimeProvider.System), TimeProvider.System),
                TimeProvider.System, TestTelemetry.Create());
            var factory = new WorkspaceGraphMonitorFactory(snapshotService, TimeProvider.System);
            await using var registry = new WorkspaceGraphMonitorRegistry(
                factory,
                new MachineWorkspaceCatalogStore(
                    Path.Combine(workspaceRoot, ".catalog"),
                    TimeProvider.System));
            var tools = CreateTools(registry);

            var initialResult = await tools.ShowArchitectureAsync(workspaceRoot, CancellationToken.None);
            var initial = initialResult.StructuredContent!.Value;
            var subscriptionId = initial.GetProperty("subscriptionId").GetString()!;
            var initialVersion = initial.GetProperty("update").GetProperty("version").GetInt64();

            await File.WriteAllTextAsync(referencePath, "def456\n");

            var pollResult = await tools.PollArchitectureAsync(
                subscriptionId,
                initialVersion,
                CancellationToken.None);
            var update = pollResult.StructuredContent!.Value.GetProperty("update");

            Assert.True(update.GetProperty("version").GetInt64() > initialVersion);
            Assert.Empty(update.GetProperty("changedPaths").EnumerateArray());
        }
        finally
        {
            Directory.Delete(workspaceRoot, recursive: true);
        }
    }

    /// <summary>A first caller can abandon its wait while another caller receives the same startup.</summary>
    [Fact]
    public async Task FirstCallerCancellationDoesNotStopSharedMonitorStartup()
    {
        var root = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        var workspace = Path.Combine(root, "Workspace");
        Directory.CreateDirectory(workspace);
        try
        {
            using var firstWait = new CancellationTokenSource();
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var git = new PausedGitDeltaProvider();
            await using var registry = CreateStartupRegistry(root, git);
            var first = registry.GetOrCreateAsync(workspace, firstWait.Token);
            await git.Started.Task.WaitAsync(deadline.Token);
            var second = registry.GetOrCreateAsync(workspace, deadline.Token);

            await firstWait.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first.WaitAsync(deadline.Token));
            Assert.False(git.StartupToken.IsCancellationRequested);
            Assert.False(second.IsCompleted);
            git.Release.SetResult();

            var session = await second;
            Assert.Same(session, await registry.GetOrCreateAsync(workspace, deadline.Token));
            Assert.Same(session, registry.GetBySubscription(session.SubscriptionId));
            Assert.Equal(1, git.ReadCount);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>A failed startup can be retried, and the registry cancels new startup during disposal.</summary>
    [Fact]
    public async Task RegistryOwnsStartupFailureAndDisposal()
    {
        var root = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        var workspace = Path.Combine(root, "Workspace");
        Directory.CreateDirectory(workspace);
        try
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var failing = new PausedGitDeltaProvider(failFirst: true);
            await using (var registry = CreateStartupRegistry(root, failing))
            {
                var first = registry.GetOrCreateAsync(workspace, deadline.Token);
                await failing.Started.Task.WaitAsync(deadline.Token);
                failing.Release.SetResult();
                await Assert.ThrowsAsync<IOException>(() => first);
                var recovered = await registry.GetOrCreateAsync(workspace, deadline.Token);
                Assert.Same(recovered, registry.GetBySubscription(recovered.SubscriptionId));
                Assert.Equal(2, failing.ReadCount);
            }

            var pending = new PausedGitDeltaProvider();
            await using var stopping = CreateStartupRegistry(root, pending);
            var abandoned = stopping.GetOrCreateAsync(workspace, deadline.Token);
            await pending.Started.Task.WaitAsync(deadline.Token);
            await stopping.DisposeAsync().AsTask().WaitAsync(deadline.Token);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => abandoned);
            Assert.True(pending.StartupToken.IsCancellationRequested);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>Native goal content changes publish through the canonical live feed without file changes.</summary>
    [Fact]
    public async Task MonitorPublishesGoalChangesButIgnoresRetrievalTimestampOnly()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        var clock = new MutableTimeProvider(DateTimeOffset.UnixEpoch);
        try
        {
            var conversations = new MutableConversationStore
            {
                Overlay = new ConversationOverlay(true, ConversationSourceStatus.Ready, [],
                    ConversationControl.Unavailable with { SessionId = "task-a" }, null),
            };
            var goals = new MutableGoalProvider();
            var service = new ArchitectureSnapshotService(new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                new FileAgentActivityStore(clock),
                new WorkspaceConversationService(conversations, goals, clock), clock, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitorFactory(service, clock).Create(workspaceRoot);
            var initial = await monitor.GetCurrentAsync(CancellationToken.None);
            goals.Result = goals.Result with { RetrievedAtUtc = DateTimeOffset.UnixEpoch.AddSeconds(16) };
            var sameGoal = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.Equal(initial.Version, sameGoal.Version);

            goals.Result = goals.Result with { Goal = goals.Result.Goal! with { TokensUsed = 25 } };
            clock.Advance(TimeSpan.FromSeconds(15));
            var changed = await monitor.WaitForUpdateAsync(initial.Version, TimeSpan.FromSeconds(1), CancellationToken.None);
            Assert.True(changed.Version > initial.Version);
            Assert.True(changed.ConversationChanged);
            Assert.False(changed.ActivityChanged);
            Assert.Empty(changed.ChangedPaths);
            Assert.Equal(25L, changed.Snapshot.Conversation.Goal?.Goal?.TokensUsed);

            conversations.Overlay = conversations.Overlay with { SharingEnabled = false };
            var disabled = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.True(disabled.ConversationChanged);
            Assert.Null(disabled.Snapshot.Conversation.Goal);
        }
        finally { Directory.Delete(workspaceRoot, recursive: true); }
    }

    /// <summary>Exact task/control changes remain observable even with no shared conversation or goal.</summary>
    [Fact]
    public async Task MonitorPublishesControlIdentityAndDeliveryChangesWhileSharingDisabled()
    {
        var workspaceRoot = Path.Combine(Path.GetTempPath(), "cave-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(workspaceRoot);
        try
        {
            var conversations = new MutableConversationStore
            {
                Overlay = ConversationOverlay.Disabled with
                {
                    Control = ConversationControl.Unavailable with { SessionId = "task-a" },
                },
            };
            var service = new ArchitectureSnapshotService(new SampleSemanticIndex(),
                new GitDeltaService(new EmptyGitDeltaProvider(), GitBaselineRequest.Upstream),
                new FileAgentActivityStore(TimeProvider.System),
                new WorkspaceConversationService(conversations, new DemoCodexGoalProvider(TimeProvider.System), TimeProvider.System),
                TimeProvider.System, TestTelemetry.Create());
            await using var monitor = new WorkspaceGraphMonitorFactory(service, TimeProvider.System).Create(workspaceRoot);
            var initial = await monitor.GetCurrentAsync(CancellationToken.None);
            conversations.Overlay = conversations.Overlay with
            {
                Control = new ConversationControl("task-b", "turn-b", ConversationControlState.Queued, true,
                    [new ConversationDelivery("message-b", "task-b", null, ConversationDeliveryState.Queued,
                        DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch, null)], null),
            };
            var switched = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.True(switched.Version > initial.Version);
            Assert.True(switched.ConversationChanged);
            Assert.Equal("task-b", switched.Snapshot.Conversation.Control.SessionId);
            Assert.Null(switched.Snapshot.Conversation.Goal);

            var queued = Assert.Single(conversations.Overlay.Control.Deliveries);
            conversations.Overlay = conversations.Overlay with
            {
                Control = conversations.Overlay.Control with
                {
                    Deliveries = [queued with { State = ConversationDeliveryState.Completed }],
                },
            };
            var completed = await monitor.GetCurrentAsync(CancellationToken.None);
            Assert.True(completed.Version > switched.Version);
            Assert.Equal(ConversationDeliveryState.Completed,
                Assert.Single(completed.Snapshot.Conversation.Control.Deliveries).State);
        }
        finally { Directory.Delete(workspaceRoot, recursive: true); }
    }

    private sealed class MutableGoalProvider : ICodexGoalProvider
    {
        internal CodexGoalSnapshot Result { get; set; } = new(CodexGoalSourceStatus.Ready, "task-a",
            new CodexGoal("Shared workspace goal", CodexGoalStatus.Active, null, 0, 0, 123, 456),
            DateTimeOffset.UnixEpoch, null);
        public Task<CodexGoalSnapshot> GetAsync(string sessionId, CancellationToken cancellationToken) =>
            Task.FromResult(Result);
    }

    private sealed class MutableConversationStore : IConversationStore
    {
        internal ConversationOverlay Overlay { get; set; } = ConversationOverlay.Disabled;
        public Task<ConversationOverlay> ReadAsync(string workspaceRoot, CancellationToken cancellationToken) =>
            Task.FromResult(Overlay);
        public Task SetSharingAsync(string workspaceRoot, bool enabled, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
        public Task UpsertAsync(string workspaceRoot, ConversationMessage message, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    private sealed class EmptyGitDeltaProvider : IGitDeltaProvider
    {
        public Task<GitDeltaResult> ReadAsync(
            string workspaceRoot,
            GitBaselineRequest baseline,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Task.FromResult(new GitDeltaResult(
                new GitBaseline(baseline.Kind, "origin/main", "abc123"),
                new GitWorktreeIdentity("head123", "main"),
                []));
        }
    }

    private sealed class PausedGitDeltaProvider(bool failFirst = false) : IGitDeltaProvider
    {
        private int _readCount;
        internal TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal CancellationToken StartupToken { get; private set; }
        internal int ReadCount => Volatile.Read(ref _readCount);

        public async Task<GitDeltaResult> ReadAsync(string workspaceRoot, GitBaselineRequest baseline,
            CancellationToken cancellationToken)
        {
            if (Interlocked.Increment(ref _readCount) == 1)
            {
                StartupToken = cancellationToken;
                Started.SetResult();
                await Release.Task.WaitAsync(cancellationToken);
                if (failFirst) throw new IOException("Controlled startup failure.");
            }
            return await new EmptyGitDeltaProvider().ReadAsync(workspaceRoot, baseline, cancellationToken);
        }
    }

    private static WorkspaceGraphMonitorRegistry CreateStartupRegistry(string root, IGitDeltaProvider git)
    {
        var clock = TimeProvider.System;
        var snapshots = new ArchitectureSnapshotService(new SampleSemanticIndex(), new GitDeltaService(git, GitBaselineRequest.Upstream),
            new FileAgentActivityStore(clock), new WorkspaceConversationService(new FileConversationStore(), new DemoCodexGoalProvider(clock), clock),
            clock, TestTelemetry.Create());
        return new(new WorkspaceGraphMonitorFactory(snapshots, clock), new MachineWorkspaceCatalogStore(Path.Combine(root, "catalog"), clock));
    }

    private static CaveTools CreateTools(WorkspaceGraphMonitorRegistry registry)
    {
        var conversationStore = new FileConversationStore();
        return new CaveTools(
            registry,
            new FileAgentActivityStore(TimeProvider.System),
            conversationStore,
            new CaveInfoService(new EmptyUsageProvider()),
            new WorkspaceToolCaptureDemand(TimeProvider.System));
    }

    private sealed class EmptyUsageProvider : ICodexUsageProvider
    {
        public Task<CodexUsageSnapshot> GetAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new CodexUsageSnapshot(
                CodexUsageStatus.Unavailable,
                null,
                [],
                [],
                DateTimeOffset.UnixEpoch,
                "Unavailable in this test."));
    }

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        private DateTimeOffset _now = now;
        private readonly object _gate = new();

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;

        public override long GetTimestamp() => GetUtcNow().UtcTicks;

        public override DateTimeOffset GetUtcNow()
        {
            lock (_gate)
            {
                return _now;
            }
        }

        public void Advance(TimeSpan duration)
        {
            lock (_gate)
            {
                _now += duration;
            }
        }
    }

    private sealed class ManualIdleTimeProvider : TimeProvider, IDisposable
    {
        private long _elapsed;
        private IdleTimer? _timer;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref _elapsed);
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddTicks(GetTimestamp());

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            _timer = new IdleTimer(callback, state);
            _timer.Change(dueTime, period);
            return _timer;
        }

        internal bool Advance(TimeSpan elapsed)
        {
            Interlocked.Add(ref _elapsed, elapsed.Ticks);
            return _timer?.Fire() == true;
        }

        public void Dispose() => _timer?.Dispose();

        private sealed class IdleTimer(TimerCallback callback, object? state) : ITimer
        {
            private int _armed;
            public bool Change(TimeSpan dueTime, TimeSpan period)
            {
                Volatile.Write(ref _armed, dueTime == Timeout.InfiniteTimeSpan ? 0 : 1);
                return true;
            }
            internal bool Fire()
            {
                if (Interlocked.Exchange(ref _armed, 0) == 0) return false;
                callback(state);
                return true;
            }
            public void Dispose() => Volatile.Write(ref _armed, 0);
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }

    private sealed class CountingGitDeltaProvider : IGitDeltaProvider
    {
        private readonly EmptyGitDeltaProvider _empty = new();
        private int _reads;
        internal int Reads => Volatile.Read(ref _reads);

        public Task<GitDeltaResult> ReadAsync(string workspaceRoot, GitBaselineRequest baseline, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _reads);
            return _empty.ReadAsync(workspaceRoot, baseline, cancellationToken);
        }
    }

    private sealed class CountingActivityStore : IAgentActivityStore
    {
        internal int ReadCount { get; private set; }
        internal AgentActivityOverlay Overlay { get; set; } = AgentActivityOverlay.Empty;

        public Task<AgentActivityOverlay> ReadAsync(string workspaceRoot, ArchitectureGraph graph, CancellationToken cancellationToken)
        {
            ReadCount++;
            return Task.FromResult(Overlay);
        }

        public Task AppendScopeAsync(string workspaceRoot, AgentScopeDeclaration declaration, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }
}
