using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Demo;

namespace Cave.Tests;

/// <summary>Protects exact task membership and revocable browser conversation sharing.</summary>
public sealed class WorkspaceAgentChatTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 19, 9, 0, 0, TimeSpan.Zero);
    private static readonly AgentChatSharingPeriod Period = new(Guid.NewGuid(), Now.AddMinutes(-1));
    private static readonly WorkspaceCatalogEntry Workspace = new("workspace", Path.GetTempPath(), Now);
    private const string DeclaredId = "bfedc312-6a11-4ee6-803b-103f43403629";
    private const string CapturedId = "7549b697-ecaa-4250-a902-865bc4fa5477";
    private static readonly string RootId = AgentDisplayNames.PublicId("session:root");

    /// <summary>An idle chat keeps exact root and descendant history even after its live retention window.</summary>
    [Fact]
    public async Task ProjectsOnlyTheSelectedTaskAndItsVerifiedDescendants()
    {
        var source = new ChatSource();
        var (service, store) = CreateService(source);
        var snapshot = await service.ReadAsync(Workspace, RootId, CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.Equal(AgentChatSharing.Shared, snapshot.Sharing);
        Assert.Null(snapshot.Compose);
        Assert.Equal(Period.Id.ToString("N"), snapshot.PeriodId);
        Assert.Equal(3, snapshot.Agents.Count);
        Assert.Equal(RootId, snapshot.Agents[0].Id);
        var visibleRoot = Assert.Single(snapshot.Agents[0].Messages);
        Assert.Equal("Root published", visibleRoot.Text);
        Assert.Equal(new AgentChatShownPublication(AgentDisplayNames.PublicId("root-hook"), Now, visibleRoot.Id), snapshot.LatestPublication);
        var child = Assert.Single(snapshot.Agents, agent => agent.Id == AgentDisplayNames.PublicId("child"));
        var nested = Assert.Single(snapshot.Agents, agent => agent.Id == AgentDisplayNames.PublicId("nested"));
        Assert.Equal(child.DisplayName, nested.DisplayName);
        Assert.Equal(RootId, child.ParentId);
        Assert.Equal(child.Id, nested.ParentId);
        Assert.Equal("Nested published", Assert.Single(nested.Messages).Text);
        Assert.Equal(["child", "nested", "root"], source.Candidates.Order(StringComparer.Ordinal));

        var artifact = Assert.Single(Assert.Single(child.Messages).Artifacts);
        Assert.NotNull(await service.ReadArtifactAsync(Workspace, RootId, artifact.Id, CancellationToken.None));
        Assert.Null(await service.ReadArtifactAsync(Workspace, AgentDisplayNames.PublicId("session:other"), artifact.Id, CancellationToken.None));
        store.Sharing = new(true, new AgentChatSharingPeriod(Guid.NewGuid(), Now.AddSeconds(1)));
        Assert.Null(await service.ReadArtifactAsync(Workspace, RootId, artifact.Id, CancellationToken.None));
    }

    /// <summary>Compose information is exact to the observed root and the current sharing period.</summary>
    [Fact]
    public async Task ComposeProjectsExactDeliveriesWithoutGraphEvidence()
    {
        var (service, store) = CreateService(new ChatSource());
        store.Deliveries =
        [
            new("mine", "root", null, ConversationDeliveryState.Queued, Now, Now, "Waiting for the current Codex turn to finish."),
            new("foreign", "other", null, ConversationDeliveryState.Completed, Now, Now, null),
            new("old", "root", null, ConversationDeliveryState.Completed, Period.StartedAtUtc.AddSeconds(-1), Now, null),
        ];
        var result = await service.ReadAsync(Workspace, RootId, CancellationToken.None, includeComposeState: true);
        Assert.NotNull(result?.Compose);
        Assert.Null(result.Compose.Label);
        Assert.Equal(Now.AddMinutes(-2), result.Compose.StartedAtUtc);
        Assert.False(result.Compose.Active);
        Assert.Equal(new AgentChatDeliveryStatus("mine", ConversationDeliveryState.Queued,
            "Waiting for Codex to confirm that this chat is available.", new AgentChatOwnerWait(null)), Assert.Single(result.Compose.Deliveries));

        store.Sharing = new(false, null);
        var privateChat = await service.ReadAsync(Workspace, RootId, CancellationToken.None, includeComposeState: true);
        Assert.Equal(AgentChatSharing.Private, privateChat?.Sharing);
        Assert.NotNull(privateChat?.Compose);
        Assert.Empty(privateChat.Compose.Deliveries);
        Assert.Empty(privateChat.Agents);
        Assert.Null(await service.ReadAsync(Workspace, AgentDisplayNames.PublicId("child"), CancellationToken.None, includeComposeState: true));
    }

    /// <summary>Owner diagnostics use recent exact hook evidence and leave durable retry errors alone.</summary>
    [Fact]
    public async Task ComposeDistinguishesRecentOwnerFromStaleOrTerminalEvidence()
    {
        var locator = new OwnerLocator();
        var (service, store) = CreateService(new ChatSource(), taskLocator: locator);
        const string uncertain = "Waiting for Codex to confirm that this chat is available.";
        const string retry = "Codex Desktop still owns this task. CAVE will retry when the task writer is released.";
        var queued = new ConversationDelivery("mine", "root", null, ConversationDeliveryState.Queued,
            Now, Now, "Waiting for the desktop-owned Codex turn to finish.");
        store.Deliveries = [queued];
        async Task<AgentChatDeliveryStatus> Read() => Assert.Single((await service.ReadAsync(
            Workspace, RootId, CancellationToken.None, includeComposeState: true))!.Compose!.Deliveries);

        var recentOwner = new CodexTaskBinding("root", "owner-turn", true, Now.AddMinutes(-5));
        foreach (var (binding, message, at) in new (CodexTaskBinding?, string, DateTimeOffset?)[]
        {
            (recentOwner, CodexTaskBinding.ActiveOwnerWait, recentOwner.ObservedAtUtc),
            (recentOwner with { ObservedAtUtc = Now.AddMinutes(-5).AddTicks(-1) }, uncertain, Now.AddMinutes(-5).AddTicks(-1)),
            (recentOwner with { IsActive = false, ObservedAtUtc = Now }, uncertain, Now),
            (recentOwner with { TurnId = null }, uncertain, recentOwner.ObservedAtUtc),
            (recentOwner with { SessionId = "other" }, uncertain, null),
            (null, uncertain, null),
        })
        {
            locator.Binding = binding;
            Assert.Equal(new AgentChatDeliveryStatus("mine", ConversationDeliveryState.Queued, message, new(at)), await Read());
        }
        Assert.Equal(6, locator.Reads);
        store.Deliveries = [queued with { Error = retry }];
        Assert.Equal(new AgentChatDeliveryStatus("mine", ConversationDeliveryState.Queued, retry), await Read());
        Assert.Equal(6, locator.Reads);
        store.Deliveries = [queued];
        store.Sharing = new(false, null);
        Assert.Empty((await service.ReadAsync(Workspace, RootId, CancellationToken.None, includeComposeState: true))!.Compose!.Deliveries);
        Assert.Equal(6, locator.Reads);
    }

    /// <summary>Late replies and bytes from a revoked or replaced period cannot reach the browser.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SharingChangesWhileTheSourceReadsDiscardItsResults(bool enabledAgain)
    {
        var source = new ChatSource();
        var (service, store) = CreateService(source);
        source.DuringRead = () => store.Sharing = enabledAgain
            ? new ConversationSharingState(true, new AgentChatSharingPeriod(Guid.NewGuid(), Now.AddSeconds(1)))
            : new ConversationSharingState(false, null);

        var snapshot = await service.ReadAsync(Workspace, RootId, CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.Equal(AgentChatSharing.Private, snapshot.Sharing);
        Assert.Empty(snapshot.Agents);
    }

    /// <summary>Legacy workspaces keep the existing public hook evidence without a native history read.</summary>
    [Fact]
    public async Task LegacyOptInDoesNotBackfillNativeHistory()
    {
        var source = new ChatSource();
        var (service, store) = CreateService(source);
        store.Sharing = new(true, null);

        var snapshot = await service.ReadAsync(Workspace, RootId, CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.Equal(AgentChatSharing.Legacy, snapshot.Sharing);
        Assert.Equal("Root hook", Assert.Single(snapshot.Agents[0].Messages).Text);
        Assert.Empty(source.Candidates);
    }

    /// <summary>Recent metadata can display an exact declaration even when history and replies are unavailable.</summary>
    [Fact]
    public async Task DirectoryLabelsOnlyExactDeclarationsOutsideConversationSharing()
    {
        var source = new ChatSource();
        var (service, store) = CreateService(source);
        store.Sharing = new(false, null);
        var directory = Path.TrimEndingDirectorySeparator(Workspace.WorkspaceRoot);
        var parent = Path.GetDirectoryName(directory)!;
        source.Identities =
        [
            new(DeclaredId, parent, Now),
            new(CapturedId, directory, Now.AddMinutes(-45)),
            new("51c2585a-dfbd-48ad-8d2b-96e12fdb79a6", Path.Join(directory, "unregistered"), Now),
            new("5cf514df-483c-4007-836d-f14ec04f37eb", parent, Now.AddMinutes(-2)),
        ];

        var result = await service.ListIdentitiesAsync([Workspace], false, CancellationToken.None);

        Assert.True(result.Available);
        Assert.Equal(2, result.Chats.Count);
        Assert.Equal(DeclaredId, result.Chats[0].ThreadId);
        Assert.Equal("CAVE Test", result.Chats[0].DeclaredLabel);
        Assert.Equal(Now, result.Chats[0].UpdatedAtUtc);
        Assert.Null(result.Chats[0].CaveRoute);
        var captured = Assert.Single(result.Chats, chat => chat.ThreadId == CapturedId);
        Assert.Null(captured.DeclaredLabel);
        Assert.Equal(new AgentChatRoute(Workspace.WorkspaceId, AgentDisplayNames.PublicId($"session:{CapturedId}")), captured.CaveRoute);
        Assert.Equal(AgentChatSharing.Private,
            (await service.ReadAsync(Workspace, captured.CaveRoute!.TaskId, CancellationToken.None))?.Sharing);
        var all = await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None);
        Assert.Equal(3, all.Chats.Count);
        var sibling = Workspace with { WorkspaceId = "sibling", WorkspaceRoot = Path.Join(parent, "cave-chat-sibling") };
        Assert.Empty((await service.ListIdentitiesAsync([sibling], false, CancellationToken.None)).Chats);
        Assert.Null(await service.ReadAsync(Workspace, AgentDisplayNames.PublicId($"session:{DeclaredId}"), CancellationToken.None));
        Assert.Empty(source.Candidates);
    }

    /// <summary>A parent chat observed in two projects requires an explicit project selection.</summary>
    [Fact]
    public async Task DirectoryDoesNotPickBetweenTwoObservedWorkspaces()
    {
        var source = new ChatSource();
        var parent = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Workspace.WorkspaceRoot))!;
        var sibling = Workspace with { WorkspaceId = "sibling", WorkspaceRoot = Path.Join(parent, "cave-chat-sibling") };
        var (service, _) = CreateService(source, sibling.WorkspaceRoot);
        source.Identities = [new(CapturedId, parent, Now)];

        var all = await service.ListIdentitiesAsync([Workspace, sibling], true, CancellationToken.None);
        Assert.Null(Assert.Single(all.Chats).CaveRoute);

        var filtered = await service.ListIdentitiesAsync([sibling], false, CancellationToken.None);
        Assert.Equal("sibling", Assert.Single(filtered.Chats).CaveRoute?.WorkspaceId);
    }

    /// <summary>Public hook captures stay discoverable without a native row, but cannot receive replies.</summary>
    [Fact]
    public async Task RetainedCaptureWithoutNativeRecipientRemainsReadOnly()
    {
        var source = new ChatSource { Identities = null };
        var (service, store) = CreateService(source);
        store.Sharing = new(true, null);
        store.IncludeCapturedChat = true;
        var task = AgentDisplayNames.PublicId($"session:{CapturedId}");
        var control = new DemoConversationControl();

        var directory = await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None);
        Assert.False(directory.Available);
        Assert.Empty(directory.Chats);
        var finalOnly = Assert.Single(directory.Captured);
        Assert.Equal(new AgentChatRoute(Workspace.WorkspaceId, task), finalOnly.Route);
        Assert.Null(finalOnly.SharedPromptTitle);
        Assert.Null((await service.ReadAsync(Workspace, task, CancellationToken.None))!.SharedPromptTitle);
        const string titleStart = "Inspect the QA reply";
        store.CapturedPrompt = " \tInspect the\r\nQA reply " + new string('x', 100);
        directory = await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None);
        var title = Assert.Single(directory.Captured).SharedPromptTitle;
        Assert.NotNull(title);
        Assert.StartsWith(titleStart + " ", title);
        Assert.EndsWith("…", title);
        Assert.Equal(72, title.Length);
        Assert.Null(directory.Updates);
        var lightweight = await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None, includeUpdates: true);
        var update = Assert.Single(lightweight.Updates!);
        Assert.Equal(finalOnly.Route, update.Route);
        Assert.Equal(ConversationRole.Assistant, update.Role);
        Assert.Equal("Retained hook reply", update.Text);
        Assert.Equal(title, update.SharedPromptTitle);
        var transcript = (await service.ReadAsync(Workspace, task, CancellationToken.None))!;
        Assert.Equal(title, transcript.SharedPromptTitle);
        Assert.NotNull(update.PublicationId);
        Assert.Equal(update.PublicationId, transcript.LatestPublication?.PublicationId);
        Assert.Contains(transcript.Agents[0].Messages, message => message.Id == transcript.LatestPublication?.MessageId);
        store.LaterCapturedPrompt = "A newer user prompt";
        var latest = Assert.Single((await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None, includeUpdates: true)).Updates!);
        Assert.Equal(ConversationRole.User, latest.Role);
        Assert.Equal(store.LaterCapturedPrompt, latest.Text);
        Assert.Equal(title, latest.SharedPromptTitle);
        store.LaterCapturedPrompt = null;
        Assert.Empty(source.Candidates);
        var filtered = await service.ListIdentitiesAsync([Workspace], false, CancellationToken.None);
        Assert.Equal(directory.Captured, filtered.Captured);
        Assert.Equal(new AgentChatReplyAvailability(false, false),
            await service.ReadReplyAvailabilityAsync(Workspace, task, control, CancellationToken.None));
        var conflict = await Assert.ThrowsAsync<CodexTaskConflictException>(() =>
            service.QueueReplyAsync(Workspace, task, "unavailable recipient", control, CancellationToken.None));
        Assert.Contains("cannot currently receive replies", conflict.Message);

        var root = Path.TrimEndingDirectorySeparator(Workspace.WorkspaceRoot);
        source.Identities = [new(CapturedId, root, Now, CanReceiveInput: false)];
        Assert.Equal(new AgentChatReplyAvailability(false, false),
            await service.ReadReplyAvailabilityAsync(Workspace, task, control, CancellationToken.None));
        source.Identities = [new(CapturedId, root, Now)];
        Assert.Equal(new AgentChatReplyAvailability(true, false),
            await service.ReadReplyAvailabilityAsync(Workspace, task, control, CancellationToken.None));
        Assert.Empty((await service.ListIdentitiesAsync([Workspace], false, CancellationToken.None)).Captured);
        var withNativeIdentity = await service.ListIdentitiesAsync([Workspace], false, CancellationToken.None, includeUpdates: true);
        Assert.Empty(withNativeIdentity.Captured);
        Assert.Equal(title, Assert.Single(withNativeIdentity.Updates!).SharedPromptTitle);

        source.Identities = [];
        store.Sharing = new(true, new AgentChatSharingPeriod(Guid.NewGuid(), Now.AddSeconds(1)));
        Assert.Empty((await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None)).Captured);
        Assert.Null((await service.ReadAsync(Workspace, task, CancellationToken.None))!.SharedPromptTitle);
        store.Sharing = new(false, null);
        Assert.Empty((await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None)).Captured);
        Assert.Empty((await service.ListIdentitiesAsync([Workspace], true, CancellationToken.None, includeUpdates: true)).Updates!);
        Assert.Null((await service.ReadAsync(Workspace, task, CancellationToken.None))!.SharedPromptTitle);
        Assert.Null((await service.ReadAsync(Workspace, task, CancellationToken.None))!.LatestPublication);
    }

    /// <summary>Directory receipt badges retain only the current sharing-eligible exact workspace and task.</summary>
    [Fact]
    public async Task DirectoryProjectsPendingReceiptsWithoutInventingPublications()
    {
        var sibling = Workspace with { WorkspaceId = "sibling", WorkspaceRoot = Path.Join(Workspace.WorkspaceRoot, "cave-chat-sibling") };
        var source = new ChatSource();
        var (service, store) = CreateService(source, sibling.WorkspaceRoot);
        var queued = new ConversationDelivery("receipt", CapturedId, null, ConversationDeliveryState.Queued,
            Now.AddSeconds(-20), Now.AddSeconds(-15), "Waiting for the exact turn");
        var other = queued with { MessageId = "other", SessionId = DeclaredId, UpdatedAtUtc = Now };
        Task<AgentChatDirectory> Read() => service.ListIdentitiesAsync([Workspace, sibling], true, CancellationToken.None, includeUpdates: true);

        store.Deliveries = [queued, other];
        var update = Assert.Single((await Read()).Updates!);
        Assert.Equal(new AgentChatRoute(Workspace.WorkspaceId, AgentDisplayNames.PublicId($"session:{CapturedId}")), update.Route);
        Assert.Equal(ConversationDeliveryState.Queued, update.PendingReplyState);
        Assert.Null(update.Text);
        Assert.Null(update.PublicationId);
        Assert.Null(update.OccurredAtUtc);

        store.Deliveries = [queued with { State = ConversationDeliveryState.Running }, other];
        Assert.Equal(ConversationDeliveryState.Running, Assert.Single((await Read()).Updates!).PendingReplyState);
        store.Deliveries = [queued with { State = ConversationDeliveryState.Completed }, other];
        Assert.Empty((await Read()).Updates!);

        store.Deliveries = [queued with { QueuedAtUtc = Period.StartedAtUtc.AddTicks(-1), UpdatedAtUtc = Now }, other];
        Assert.Empty((await Read()).Updates!);
        store.Deliveries = [queued];
        store.Sharing = new(false, null);
        Assert.Empty((await Read()).Updates!);
        Assert.Empty(source.Candidates);
    }

    /// <summary>A current native route can expose actionable receipt status after its last hook event ages out.</summary>
    [Fact]
    public async Task DirectoryRetainsActionableReceiptForProvenNativeRouteAfterHookActivityAgesOut()
    {
        var root = Path.TrimEndingDirectorySeparator(Workspace.WorkspaceRoot);
        var sibling = Workspace with { WorkspaceId = "sibling", WorkspaceRoot = Path.Join(root, "cave-chat-sibling") };
        var source = new ChatSource { Identities = [new(CapturedId, root, Now)] };
        var (service, store) = CreateService(source, sibling.WorkspaceRoot, Now.AddHours(-3));
        store.IncludeCapturedChat = true;
        var queued = new ConversationDelivery("receipt", CapturedId, null, ConversationDeliveryState.Queued, Now.AddSeconds(-35), Now, null);
        store.Deliveries = [queued];
        Task<AgentChatDirectory> Read() => service.ListIdentitiesAsync([Workspace, sibling], true, CancellationToken.None, includeUpdates: true);

        var result = await Read();
        var identity = Assert.Single(result.Chats);
        Assert.Equal(Workspace.WorkspaceId, identity.CaveRoute?.WorkspaceId);
        var update = Assert.Single(result.Updates!);
        Assert.Equal(identity.CaveRoute, update.Route);
        Assert.Equal(ConversationDeliveryState.Queued, update.PendingReplyState);
        Assert.Null(update.Text);
        Assert.Null(update.SharedPromptTitle);
        Assert.Empty(result.Captured);

        var failure = queued with { State = ConversationDeliveryState.Failed, Error = "Private delivery detail" };
        store.Deliveries = [failure];
        var failed = Assert.Single((await Read()).Updates!);
        Assert.Equal(identity.CaveRoute, failed.Route);
        Assert.Equal(Now, failed.FailedAtUtc);
        Assert.False(failed.OutcomeUnconfirmed);
        Assert.Null(failed.PendingReplyState);
        Assert.Null(failed.Text);
        Assert.Null(failed.SharedPromptTitle);
        Assert.Null(failed.PublicationId);
        store.Deliveries = [failure with { OutcomeUnconfirmed = true }];
        Assert.True(Assert.Single((await Read()).Updates!).OutcomeUnconfirmed);
        store.Deliveries = [failure, queued with { MessageId = "later", State = ConversationDeliveryState.Completed, UpdatedAtUtc = Now.AddTicks(1) }];
        Assert.Empty((await Read()).Updates!);
        store.Deliveries = [failure with { QueuedAtUtc = Period.StartedAtUtc.AddTicks(-1) }];
        Assert.Empty((await Read()).Updates!);
        store.Sharing = new(true, null);
        store.Deliveries = [failure with { QueuedAtUtc = Now.AddHours(-3), UpdatedAtUtc = Now.AddHours(-2).AddTicks(-1) }];
        Assert.Empty((await Read()).Updates!);
        store.Sharing = new(false, null);
        store.Deliveries = [failure];
        Assert.Empty((await Read()).Updates!);
        store.Sharing = new(true, Period);
        source.Identities = [new(CapturedId, Path.GetDirectoryName(root)!, Now)];
        Assert.Empty((await Read()).Updates!);
    }

    private static (WorkspaceAgentChatService Service, ConversationStore Conversations) CreateService(ChatSource source,
        string? additionalObservedRoot = null, DateTimeOffset? capturedActivityAt = null, ICodexTaskLocator? taskLocator = null)
    {
        var clock = new FixedClock();
        var activity = new ActivityStore(additionalObservedRoot, capturedActivityAt);
        var conversations = new ConversationStore();
        var telemetry = new DemoAgentTelemetry(clock, Workspace.WorkspaceRoot);
        return (new WorkspaceAgentChatService(
            new WorkspaceActivityService(activity, clock, new AgentTelemetryService(telemetry, telemetry, activity, clock)),
            conversations, source, clock, AgentFlowSourceMode.Live, taskLocator), conversations);
    }

    private sealed class OwnerLocator : ICodexTaskLocator
    {
        public CodexTaskBinding? Binding { get; set; }
        public int Reads { get; private set; }

        public Task<CodexTaskBinding?> ResolveAsync(string workspaceRoot, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task<CodexTaskBinding?> ResolveExactAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken)
        {
            Assert.Equal(Workspace.WorkspaceRoot, workspaceRoot);
            Assert.Equal("root", sessionId);
            Reads++;
            return Task.FromResult(Binding);
        }
    }

    private sealed class FixedClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class ActivityStore(string? additionalObservedRoot, DateTimeOffset? capturedActivityAt) : IAgentActivityStore
    {
        public Task<AgentActivityOverlay> ReadAsync(string workspaceRoot, ArchitectureGraph graph, CancellationToken cancellationToken) =>
            Task.FromResult(AgentActivityOverlay.Empty with
            {
                Agents =
                [
                    Agent("session:root", null) with { State = AgentWorkState.Idle, UpdatedAtUtc = Now.AddMinutes(-45) },
                    Agent($"session:{CapturedId}", null) with
                    {
                        State = AgentWorkState.Idle, UpdatedAtUtc = capturedActivityAt ?? Now.AddMinutes(-45),
                        HasObservedActivity = workspaceRoot == Workspace.WorkspaceRoot || workspaceRoot == additionalObservedRoot,
                    },
                    Agent($"session:{DeclaredId}", null) with
                    {
                        AgentType = "CAVE Test", HasDeclaredScope = workspaceRoot == Workspace.WorkspaceRoot, HasObservedActivity = false,
                    },
                    Agent("child", "session:root"),
                    Agent("nested", "session:child"),
                    Agent("session:other", null),
                    Agent("other-child", "session:other"),
                ],
            });

        public Task AppendScopeAsync(string workspaceRoot, AgentScopeDeclaration declaration, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        private static AgentActivity Agent(string id, string? parent) =>
            new(id, "Codex", parent is not null, AgentWorkState.Active, AgentActivityPhase.Working, null,
                true, false, Now.AddMinutes(-2), Now) { ParentAgentId = parent, DisplayName = "Same alias" };
    }

    private sealed class ConversationStore : IConversationStore
    {
        internal ConversationSharingState Sharing { get; set; } = new(true, Period);
        internal bool IncludeCapturedChat { get; set; }
        internal string? CapturedPrompt { get; set; }
        internal string? LaterCapturedPrompt { get; set; }
        internal IReadOnlyList<ConversationDelivery> Deliveries { get; set; } = [];

        public Task<ConversationSharingState> ReadSharingAsync(string workspaceRoot, CancellationToken cancellationToken) =>
            Task.FromResult(Sharing);

        public Task<ConversationOverlay> ReadAsync(string workspaceRoot, CancellationToken cancellationToken) =>
            Task.FromResult(new ConversationOverlay(Sharing.Enabled, ConversationSourceStatus.Ready,
            [
                new("root-hook", "root", "turn", null, null, false, ConversationRole.User, ConversationMessageKind.Prompt,
                    "Root hook", false, false, Now),
                new("other-hook", "other", "turn", null, null, false, ConversationRole.User, ConversationMessageKind.Prompt,
                    "Foreign hook", false, false, Now),
                ..(IncludeCapturedChat ? new ConversationMessage[] {
                    new("captured-hook", CapturedId, "turn", null, null, false, ConversationRole.Assistant,
                        ConversationMessageKind.Final, "Retained hook reply", false, false, Now.AddSeconds(-5)),
                } : []),
                ..(CapturedPrompt is { } prompt ? new ConversationMessage[] {
                    new("captured-prompt", CapturedId, "turn", null, null, false, ConversationRole.User,
                        ConversationMessageKind.Prompt, prompt, false, false, Now.AddSeconds(-15)),
                } : []),
                ..(LaterCapturedPrompt is { } later ? new ConversationMessage[] {
                    new("captured-prompt-later", CapturedId, "next-turn", null, null, false, ConversationRole.User,
                        ConversationMessageKind.Prompt, later, false, false, Now),
                } : []),
            ], ConversationControl.Unavailable with { Deliveries = workspaceRoot == Workspace.WorkspaceRoot ? Deliveries : [] }, null));

        public Task SetSharingAsync(string workspaceRoot, bool enabled, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task UpsertAsync(string workspaceRoot, ConversationMessage message, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    private sealed class ChatSource : ICodexAgentChatSource
    {
        internal IReadOnlyList<CodexChatIdentity>? Identities { get; set; } = [];

        public Task<IReadOnlyList<CodexChatIdentity>?> ListAsync(IReadOnlyList<string> directories,
            CancellationToken cancellationToken) => Task.FromResult<IReadOnlyList<CodexChatIdentity>?>(Identities);

        internal IReadOnlyCollection<string> Candidates { get; private set; } = [];
        internal Action? DuringRead { get; set; }

        public Task<CodexAgentChatBatch> ReadAsync(string rootThreadId, IReadOnlyCollection<string> candidateThreadIds,
            DateTimeOffset sharedSinceUtc, CancellationToken cancellationToken)
        {
            Candidates = candidateThreadIds.ToArray();
            DuringRead?.Invoke();
            return Task.FromResult(new CodexAgentChatBatch(rootThreadId, CodexAgentChatStatus.Available,
            [
                new("root", null, CodexAgentChatStatus.Available,
                [
                    new("past", "old-turn", null, ConversationRole.User, ConversationMessageKind.Prompt,
                        Now.AddMinutes(-8), "Before sharing", false, []),
                    new("published", "turn", null, ConversationRole.User, ConversationMessageKind.Prompt, Now, "Root published", false, []),
                ]),
                new("child", "root", CodexAgentChatStatus.Available,
                    [Message("Child published", [new("image/png", [1, 2, 3])])]),
                new("nested", "child", CodexAgentChatStatus.Available, [Message("Nested published", [])]),
                new("other-child", "other", CodexAgentChatStatus.Available, [Message("Foreign published", [])]),
            ]));
        }

        private static CodexAgentChatEntry Message(string text, IReadOnlyList<CodexAgentChatImage> images) =>
            new("child-item", "child-turn", "turn", ConversationRole.Assistant, ConversationMessageKind.Final, Now, text, false, images);
    }
}
