using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Conversation;

namespace Cave.Tests;

/// <summary>
/// Verifies durable exact-task browser delivery independently from the real Codex process.
/// </summary>
public sealed class CodexConversationBridgeTests : IDisposable
{
    /// <summary>Only an exact recent owner can accept a live hook-delivered reply without a stored native task.</summary>
    [Fact]
    public async Task RecognizesTheExactRecentHookOwnerSeparatelyFromSteerOwnership()
    {
        var task = new CodexTaskBinding("exact-chat", "active-turn", true, DateTimeOffset.UtcNow);
        var locator = new MutableTaskLocator(task);
        var runner = new StubTurnRunner();
        using var bridge = CreateBridge(new FileConversationStore(), locator, runner);

        Assert.True(await bridge.HasRecentChatOwnerAsync(_workspaceRoot, task.SessionId, CancellationToken.None));
        Assert.False(bridge.CanSteerChat(_workspaceRoot, task.SessionId));
        Assert.False(await bridge.HasRecentChatOwnerAsync(_workspaceRoot, "another-chat", CancellationToken.None));
        locator.Binding = task with { IsActive = false };
        Assert.False(await bridge.HasRecentChatOwnerAsync(_workspaceRoot, task.SessionId, CancellationToken.None));
        locator.Binding = task with { ObservedAtUtc = task.ObservedAtUtc.AddHours(-1) };
        Assert.False(await bridge.HasRecentChatOwnerAsync(_workspaceRoot, task.SessionId, CancellationToken.None));
    }

    /// <summary>A queued steer is claimed once, and a definitive rejection restores queue eligibility.</summary>
    [Fact]
    public async Task QueuedReplyCanBePromotedAndIsRestoredAfterRejection()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
        var task = new CodexTaskBinding("exact-chat", "active-turn", true, DateTimeOffset.UtcNow);
        var runner = new StubTurnRunner { OwnedTurnId = "active-turn", RejectSteer = true };
        using var bridge = CreateBridge(conversations, new StubTaskLocator(task), runner);
        var queued = await bridge.QueueChatAsync(_workspaceRoot, task.SessionId, "Change focus", CancellationToken.None);
        await Assert.ThrowsAsync<CodexTaskConflictException>(() =>
            bridge.SteerChatAsync(_workspaceRoot, task.SessionId, null, queued.MessageId, CancellationToken.None));
        var restored = Assert.Single((await conversations.ReadAsync(_workspaceRoot, CancellationToken.None)).Control.Deliveries);
        Assert.Equal(ConversationDeliveryState.Queued, restored.State);
        Assert.Null(restored.TurnId);
        runner.RejectSteer = false;
        await bridge.SteerChatAsync(_workspaceRoot, task.SessionId, null, queued.MessageId, CancellationToken.None);
        Assert.Equal("Change focus", runner.SteeredText);
        var completed = Assert.Single((await conversations.ReadAsync(_workspaceRoot, CancellationToken.None)).Control.Deliveries);
        Assert.Equal(ConversationDeliveryState.Completed, completed.State);
        Assert.Equal("active-turn", completed.TurnId);
        await Assert.ThrowsAsync<CodexTaskConflictException>(() =>
            bridge.SteerChatAsync(_workspaceRoot, task.SessionId, null, queued.MessageId, CancellationToken.None));
    }

    /// <summary>Two chats in one workspace keep independent queue identities and delivery readiness.</summary>
    [Fact]
    public async Task QueuesRepliesForExactChatsInTheSameWorkspace()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
        var older = new CodexTaskBinding("older-chat", "turn-older", false, DateTimeOffset.UtcNow);
        var latest = new CodexTaskBinding("latest-chat", "turn-latest", true, DateTimeOffset.UtcNow);
        var runner = new StubTurnRunner();
        using var bridge = CreateBridge(conversations, new MutableTaskLocator(latest) { Other = older }, runner);
        using var deadline = new CancellationTokenSource(BridgeTestDeadline);
        var blocked = await bridge.QueueChatAsync(_workspaceRoot, latest.SessionId, "Reply for the active chat", deadline.Token);
        var ready = await bridge.QueueChatAsync(_workspaceRoot, older.SessionId, "Reply for the earlier chat", deadline.Token);
        Assert.NotEqual(blocked.MessageId, ready.MessageId);
        await Assert.ThrowsAsync<CodexTaskConflictException>(() =>
            bridge.QueueChatAsync(_workspaceRoot, "unobserved-chat", "Never deliver", deadline.Token));
        var loop = bridge.RunAsync(deadline.Token);
        try
        {
            await runner.Started.Task.WaitAsync(deadline.Token);
            Assert.Equal(older.SessionId, runner.SessionId);
            Assert.Equal("Reply for the earlier chat", runner.Text);
            var overlay = await conversations.ReadAsync(_workspaceRoot, deadline.Token);
            Assert.Equal(ConversationDeliveryState.Queued,
                Assert.Single(overlay.Control.Deliveries, delivery => delivery.MessageId == blocked.MessageId).State);
        }
        finally
        {
            await deadline.CancelAsync();
            await loop.WaitAsync(TimeSpan.FromSeconds(3));
        }
    }

    /// <summary>Only the exact compatible turn can claim and acknowledge, and no claimant can read twice.</summary>
    [Fact]
    public async Task ActivePickupClaimsOnceAndRequiresExplicitConfirmation()
    {
        var clock = new PickupClock();
        var conversations = new FileConversationStore(clock);
        await conversations.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
        var task = new CodexTaskBinding("exact-chat", "owner-turn", true, clock.GetUtcNow(), SupportsActivePickup: true);
        var locator = new MutableTaskLocator(task);
        var runner = new StubTurnRunner();
        using var bridge = new CodexConversationBridge(new StubCatalogStore(_workspaceRoot), locator, conversations, runner, clock);
        var pickup = new ActiveReplyPickup(clock, conversations, locator);
        var journal = new ConversationControlJournal(clock, conversations);
        Assert.True(await bridge.CanPickUpChatReplyAsync(_workspaceRoot, task.SessionId, CancellationToken.None));
        Assert.False(bridge.CanSteerChat(_workspaceRoot, task.SessionId));

        var receipt = await bridge.QueueActivePickupAsync(_workspaceRoot, task.SessionId, "Exact private-before-claim input", CancellationToken.None);
        string capability = await IssuePickupCapabilityAsync();
        Assert.Equal(ConversationDeliveryState.Queued, receipt.State);
        Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, true, CancellationToken.None));
        Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability[..^1] + "c", false, CancellationToken.None));
        Assert.Null(await pickup.RedeemAsync(Path.GetTempPath(), capability, false, CancellationToken.None));
        locator.Binding = task with { TurnId = "other-turn" };
        Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None));
        locator.Binding = task;

        var results = await Task.WhenAll(Enumerable.Range(0, 5)
            .Select(_ => pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None)));
        Assert.Equal("Exact private-before-claim input", Assert.Single(results.OfType<ActiveReplyPickupResult>()).Text);
        var claimed = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        var running = Assert.Single(claimed.Control.Deliveries);
        Assert.Equal(ConversationDeliveryState.Running, running.State);
        Assert.True(running.ActivePickup);
        Assert.Empty(claimed.Messages);
        Assert.Empty(await journal.ReadPendingAsync(_workspaceRoot, "new-bridge", CancellationToken.None));

        var confirmed = await pickup.RedeemAsync(_workspaceRoot, capability, true, CancellationToken.None);
        Assert.Equal(new ActiveReplyPickupResult(true, null), confirmed);
        Assert.Equal(confirmed, await pickup.RedeemAsync(_workspaceRoot, capability, true, CancellationToken.None));
        Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None));
        var overlay = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.Equal("Exact private-before-claim input", Assert.Single(overlay.Messages).Text);
        var completed = Assert.Single(overlay.Control.Deliveries);
        Assert.Equal(receipt.MessageId, completed.MessageId);
        Assert.Equal(task.TurnId, completed.TurnId);
        Assert.Equal(ConversationDeliveryState.Completed, completed.State);
        Assert.True(completed.ActivePickup);
        Assert.False(runner.Started.Task.IsCompleted);
    }

    /// <summary>Revocation and owner expiry never reopen an already claimed reply.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ActivePickupCannotCrossASharingPeriodOrReplayAnExpiredClaim(bool claim)
    {
        var clock = new PickupClock();
        var conversations = new FileConversationStore(clock);
        await conversations.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
        var task = new CodexTaskBinding("exact-chat", "owner-turn", true, clock.GetUtcNow(), SupportsActivePickup: true);
        var locator = new MutableTaskLocator(task);
        using var bridge = new CodexConversationBridge(new StubCatalogStore(_workspaceRoot), locator, conversations, new StubTurnRunner(), clock);
        var pickup = new ActiveReplyPickup(clock, conversations, locator);
        var journal = new ConversationControlJournal(clock, conversations);
        await bridge.QueueActivePickupAsync(_workspaceRoot, task.SessionId, "Keep exact", CancellationToken.None);
        string capability = await IssuePickupCapabilityAsync();
        if (claim)
            Assert.Equal("Keep exact", (await pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None))?.Text);
        else
        {
            await conversations.SetSharingAsync(_workspaceRoot, false, CancellationToken.None);
            Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None));
            await conversations.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
            Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, false, CancellationToken.None));
            var queued = Assert.Single(await journal.ReadPendingAsync(_workspaceRoot, "bridge", CancellationToken.None));
            Assert.Null(await journal.TryClaimAsync(queued, "bridge", CancellationToken.None));
        }

        clock.Now += TimeSpan.FromMinutes(3);
        Assert.Null(await pickup.RedeemAsync(_workspaceRoot, capability, true, CancellationToken.None));
        Assert.Empty(await journal.ReadPendingAsync(_workspaceRoot, "restarted-bridge", CancellationToken.None));
        var result = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.Empty(result.Messages);
        var failed = Assert.Single(result.Control.Deliveries);
        Assert.Equal(ConversationDeliveryState.Failed, failed.State);
        Assert.Equal(claim, failed.OutcomeUnconfirmed);
    }

    private async Task<string> IssuePickupCapabilityAsync()
    {
        var path = Assert.Single(Directory.GetFiles(Path.Combine(_workspaceRoot, ".cave", "conversation", "control", "active-pickup"), "*.json"));
        var ticket = System.Text.Json.Nodes.JsonNode.Parse(await File.ReadAllTextAsync(path))!;
        var secret = new string('a', 64);
        ticket["tokenHash"] = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(secret)));
        await File.WriteAllTextAsync(path, ticket.ToJsonString());
        return Path.GetFileNameWithoutExtension(path) + "." + secret;
    }

    private sealed class PickupClock : TimeProvider
    {
        internal DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    // CI runs these disk-backed polling tests alongside other host tests. Keep a bounded
    // cancellation deadline that tolerates slow runner scheduling without changing assertions.
    private static readonly TimeSpan BridgeTestDeadline = TimeSpan.FromSeconds(30);
    private readonly string _workspaceRoot = Directory.CreateTempSubdirectory("cave-chat-bridge-").FullName;

    /// <summary>Verifies that stale browser state can never target another Codex task.</summary>
    [Fact]
    public async Task QueueAsyncRejectsMismatchedTaskIdentity()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        using var bridge = CreateBridge(
            conversations,
            new StubTaskLocator(new CodexTaskBinding(
                "current-task",
                "turn-1",
                IsActive: false,
                DateTimeOffset.UtcNow)),
            new StubTurnRunner());

        await Assert.ThrowsAsync<CodexTaskConflictException>(() => bridge.QueueAsync(
            _workspaceRoot,
            "stale-task",
            "Do not deliver this message.",
            CancellationToken.None));
    }

    /// <summary>
    /// Verifies that an isolated node memo uses the exact active task without entering the shared queue.
    /// </summary>
    [Fact]
    public async Task RunNodeMemoAsyncUsesEphemeralRunnerWithoutSharedConversation()
    {
        var conversations = new FileConversationStore();
        var runner = new StubTurnRunner();
        var binding = new CodexTaskBinding(
            "exact-task",
            "active-turn",
            IsActive: true,
            DateTimeOffset.UtcNow);
        using var bridge = CreateBridge(
            conversations,
            new StubTaskLocator(binding),
            runner);

        var answer = await bridge.RunNodeMemoAsync(
            _workspaceRoot,
            binding.SessionId,
            "Explain the selected node.",
            CancellationToken.None);

        Assert.Equal("Temporary answer.", answer);
        Assert.Equal(binding.SessionId, runner.SessionId);
        Assert.Equal("Explain the selected node.", runner.Text);
        var overlay = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.Empty(overlay.Messages);
        Assert.Empty(overlay.Control.Deliveries);
    }

    /// <summary>Verifies that repeated browser clicks cannot create duplicate queued prompts.</summary>
    [Fact]
    public async Task QueueAsyncIsSingleFlightAndIdempotentForTheSameText()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var binding = new CodexTaskBinding(
            "exact-task",
            "turn-1",
            IsActive: true,
            DateTimeOffset.UtcNow);
        using var bridge = CreateBridge(
            conversations,
            new StubTaskLocator(binding),
            new StubTurnRunner());

        var first = await bridge.QueueAsync(
            _workspaceRoot,
            binding.SessionId,
            "Explain Cave.Application.",
            CancellationToken.None);
        var duplicate = await bridge.QueueAsync(
            _workspaceRoot,
            binding.SessionId,
            "Explain Cave.Application.",
            CancellationToken.None);

        Assert.Equal(first.MessageId, duplicate.MessageId);
        var overlay = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.Single(overlay.Control.Deliveries);
        Assert.False(overlay.Control.CanSend);
        await Assert.ThrowsAsync<InvalidOperationException>(() => bridge.QueueAsync(
            _workspaceRoot,
            binding.SessionId,
            "Explain cave-ui instead.",
            CancellationToken.None));
    }

    /// <summary>
    /// Verifies that a browser message becomes durable, starts only on the exact task, and reaches completion.
    /// </summary>
    [Fact]
    public async Task RunAsyncCompletesDurablyQueuedMessageOnExactTask()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var completionGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var runner = new StubTurnRunner { CompletionGate = completionGate };
        var binding = new CodexTaskBinding(
            "exact-task",
            "desktop-turn",
            IsActive: false,
            DateTimeOffset.UtcNow);
        using var bridge = CreateBridge(conversations, new StubTaskLocator(binding), runner);
        // This test covers consumption of a durable queue. Finish enqueueing before
        // starting the worker so Queued cannot race the stub's immediate completion.
        var queued = await bridge.QueueAsync(
            _workspaceRoot,
            binding.SessionId,
            "Continue from the remote browser.",
            CancellationToken.None);
        var persisted = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.Equal(queued.MessageId, Assert.Single(persisted.Control.Deliveries).MessageId);
        Assert.Equal(ConversationControlState.Queued, persisted.Control.State);
        // A browser may briefly hold its previous complete delivery snapshot while the
        // worker advances that pathname. Windows publication must tolerate bounded readers.
        var queuedPath = Directory.EnumerateFiles(Path.Combine(_workspaceRoot, ".cave", "conversation", "control", "outbox"), "*.json").Single();

        using var stopping = new CancellationTokenSource(BridgeTestDeadline);
        var background = bridge.RunAsync(stopping.Token);
        try
        {
            await runner.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await using var observing = new FileStream(queuedPath, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete, 4096, FileOptions.Asynchronous);
            completionGate.TrySetResult();
            await Task.Delay(75, stopping.Token);
            await observing.DisposeAsync();

            ConversationOverlay overlay = persisted;
            try
            {
                do
                {
                    await Task.Delay(25, stopping.Token);
                    overlay = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
                    Assert.True(overlay.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Failed),
                        $"Delivery failed: {string.Join("; ", overlay.Control.Deliveries.Select(item => item.Error))}");
                }
                // Delivery and control status are separate durable writes. Completion can
                // become visible before Ready, especially on the Windows CI filesystem.
                while (overlay.Control.State != ConversationControlState.Ready
                    || overlay.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Completed));
            }
            catch (OperationCanceledException) when (stopping.IsCancellationRequested)
            {
                Assert.Fail($"Delivery did not become ready within {BridgeTestDeadline}: control={overlay.Control.State}, "
                    + $"error={overlay.Control.Error}, deliveries={string.Join(", ", overlay.Control.Deliveries.Select(item => item.State))}.");
            }

            var delivery = Assert.Single(overlay.Control.Deliveries);
            Assert.Equal(queued.MessageId, delivery.MessageId);
            Assert.Equal("exact-task", delivery.SessionId);
            Assert.Equal("bridge-turn", delivery.TurnId);
            Assert.Equal(ConversationDeliveryState.Completed, delivery.State);
            Assert.Equal(ConversationControlState.Ready, overlay.Control.State);
            Assert.True(overlay.Control.CanSend);
            Assert.Equal("Continue from the remote browser.", runner.Text);
            Assert.Equal("exact-task", runner.SessionId);

            var immediateReplay = await bridge.QueueAsync(
                _workspaceRoot,
                binding.SessionId,
                "Continue from the remote browser.",
                CancellationToken.None);
            Assert.Equal(queued.MessageId, immediateReplay.MessageId);
            Assert.Equal(ConversationDeliveryState.Completed, immediateReplay.State);
            overlay = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
            Assert.Single(overlay.Control.Deliveries);
        }
        finally
        {
            // Stop and join the worker even when an assertion fails, before fixture
            // disposal removes the directory containing its status journal.
            stopping.Cancel();
            await background;
        }
    }

    /// <summary>
    /// Verifies that queued browser work cannot create a second owner while the hook-observed turn is active.
    /// </summary>
    [Fact]
    public async Task RunAsyncWaitsForObservedLifecycleCompletion()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var runner = new StubTurnRunner();
        var locator = new MutableTaskLocator(new CodexTaskBinding(
            "exact-task",
            "desktop-turn",
            IsActive: true,
            DateTimeOffset.UtcNow));
        var catalog = new StubCatalogStore(_workspaceRoot);
        using var bridge = new CodexConversationBridge(catalog, locator, conversations, runner, TimeProvider.System);
        using var stopping = new CancellationTokenSource(BridgeTestDeadline);
        var background = bridge.RunAsync(stopping.Token);

        try
        {
            var receipt = await bridge.QueueAsync(
                _workspaceRoot,
                "exact-task",
                "Wait until the desktop turn ends.",
                stopping.Token);

            // Observe the bridge's active-owner decision before releasing the task.
            // Fixed sleeps and a separate three-second deadline raced CI file I/O.
            ConversationOverlay waiting;
            do
            {
                await Task.Delay(25, stopping.Token);
                waiting = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
            }
            while (waiting.Control.Error is null);

            Assert.False(runner.Started.Task.IsCompleted);
            Assert.Equal(ConversationControlState.Queued, waiting.Control.State);
            Assert.False(waiting.Control.CanSend);
            Assert.Equal("Waiting for the current Codex turn to finish.", waiting.Control.Error);
            var queued = Assert.Single(waiting.Control.Deliveries);
            Assert.Equal(receipt.MessageId, queued.MessageId);
            Assert.Equal(ConversationDeliveryState.Queued, queued.State);
            Assert.Equal(waiting.Control.Error, queued.Error);

            await Task.Delay(TimeSpan.FromMilliseconds(1250), stopping.Token);
            Assert.Equal(1, catalog.ReadCount);
            Assert.False(runner.Started.Task.IsCompleted);

            locator.Binding = locator.Binding with { IsActive = false };
            await runner.Started.Task.WaitAsync(stopping.Token);
        }
        finally
        {
            // Join the status writer before fixture disposal, including failed waits.
            stopping.Cancel();
            await background;
        }
    }

    /// <summary>
    /// Verifies that App Server writer contention remains queued and is retried without losing the prompt.
    /// </summary>
    [Fact]
    public async Task RunAsyncRetriesTaskWriterContentionBeforeTurnStart()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var binding = new CodexTaskBinding(
            "exact-task",
            "desktop-turn",
            IsActive: false,
            DateTimeOffset.UtcNow);
        var locator = new MutableTaskLocator(binding);
        // Keep the observed owner active after contention until the queued journal and status
        // have both been read. A retry may otherwise claim the prompt between those two reads.
        var runner = new BusyThenSucceedTurnRunner(
            () => locator.Binding = locator.Binding with { IsActive = true });
        using var bridge = CreateBridge(conversations, locator, runner);
        using var stopping = new CancellationTokenSource(BridgeTestDeadline);
        var background = bridge.RunAsync(stopping.Token);

        var queued = await bridge.QueueAsync(
            _workspaceRoot,
            binding.SessionId,
            "Retry this exact browser prompt.",
            CancellationToken.None);
        await runner.WriterBusy.Task.WaitAsync(TimeSpan.FromSeconds(3));

        ConversationOverlay waiting;
        do
        {
            await Task.Delay(25, stopping.Token);
            waiting = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
        }
        while (waiting.Control.State != ConversationControlState.Queued
            || waiting.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Queued
                || item.Error is null));

        var waitingDelivery = Assert.Single(waiting.Control.Deliveries);
        Assert.Equal(queued.MessageId, waitingDelivery.MessageId);
        Assert.Equal(ConversationDeliveryState.Queued, waitingDelivery.State);
        Assert.Contains("will retry", waitingDelivery.Error, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(ConversationControlState.Queued, waiting.Control.State);
        Assert.Null(waitingDelivery.TurnId);
        Assert.False(waiting.Control.CanSend);
        Assert.Equal(1, runner.Attempts);

        runner.AllowSuccess.TrySetResult();
        locator.Binding = locator.Binding with { IsActive = false };
        await runner.Completed.Task.WaitAsync(TimeSpan.FromSeconds(5));

        ConversationOverlay completed;
        do
        {
            await Task.Delay(25, stopping.Token);
            completed = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
        }
        while (completed.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Completed));

        Assert.Equal(2, runner.Attempts);
        Assert.Equal("Retry this exact browser prompt.", runner.Text);

        stopping.Cancel();
        await background;
    }

    /// <summary>
    /// Verifies that the pre-fix active-writer failure is recovered because it has no accepted turn id.
    /// </summary>
    [Fact]
    public async Task RunAsyncRecoversLegacyActiveWriterFailure()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var journal = new ConversationControlJournal(TimeProvider.System);
        var envelope = await journal.QueueSingleFlightAsync(
            _workspaceRoot,
            "exact-task",
            "Recover the message that failed before turn start.",
            CancellationToken.None);
        await journal.UpdateAsync(
            envelope,
            ConversationDeliveryState.Failed,
            turnId: null,
            "Codex task resume failed: thread exact-task already has an active writer.",
            bridgeInstanceId: null,
            CancellationToken.None);
        var runner = new StubTurnRunner();
        var locator = new MutableTaskLocator(new CodexTaskBinding(
            "exact-task",
            "desktop-turn",
            IsActive: true,
            DateTimeOffset.UtcNow));
        using var bridge = CreateBridge(
            conversations,
            locator,
            runner);
        using var stopping = new CancellationTokenSource(BridgeTestDeadline);
        var background = bridge.RunAsync(stopping.Token);

        try
        {
            ConversationOverlay recovered;
            do
            {
                await Task.Delay(25, stopping.Token);
                recovered = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
            }
            while (recovered.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Queued));

            var recoveredDelivery = Assert.Single(recovered.Control.Deliveries);
            Assert.Contains("will retry", recoveredDelivery.Error, StringComparison.OrdinalIgnoreCase);
            Assert.False(runner.Started.Task.IsCompleted);

            locator.Binding = locator.Binding with { IsActive = false };
            await runner.Started.Task.WaitAsync(stopping.Token);

            ConversationOverlay completed;
            do
            {
                await Task.Delay(25, stopping.Token);
                completed = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
            }
            while (completed.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Completed));

            Assert.Equal("Recover the message that failed before turn start.", runner.Text);
        }
        finally
        {
            // CONSTRAINT: join the bridge before fixture cleanup even when an assertion times out.
            stopping.Cancel();
            await background;
        }
    }

    /// <summary>
    /// Verifies restart only requeues a canceled delivery known to precede native submission.
    /// </summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HostRestartRecoversOnlyPreSubmissionDelivery(bool accepted)
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var locator = new StubTaskLocator(new CodexTaskBinding(
            "exact-task",
            "desktop-turn",
            IsActive: false,
            DateTimeOffset.UtcNow));
        var interruptedRunner = new BlockingTurnRunner(accepted);
        using (var firstBridge = CreateBridge(conversations, locator, interruptedRunner))
        using (var firstStop = new CancellationTokenSource(BridgeTestDeadline))
        {
            var firstBackground = firstBridge.RunAsync(firstStop.Token);
            await firstBridge.QueueAsync(
                _workspaceRoot,
                "exact-task",
                "Recover this message after restart.",
                CancellationToken.None);
            await interruptedRunner.Started.Task.WaitAsync(TimeSpan.FromSeconds(3));

            firstStop.Cancel();
            await firstBackground;
        }

        var recovered = await conversations.ReadAsync(_workspaceRoot, CancellationToken.None);
        var durable = Assert.Single(recovered.Control.Deliveries);
        if (accepted)
        {
            Assert.Equal(ConversationDeliveryState.Failed, durable.State);
            Assert.True(durable.OutcomeUnconfirmed);
            Assert.Equal("bridge-turn", durable.TurnId);
            Assert.Contains("check before sending it again", durable.Error);
            Assert.Empty(await new ConversationControlJournal(TimeProvider.System)
                .ReadPendingAsync(_workspaceRoot, "new-host", CancellationToken.None));
            return;
        }
        Assert.Equal(ConversationDeliveryState.Queued, durable.State);

        var completingRunner = new StubTurnRunner();
        using var secondBridge = CreateBridge(conversations, locator, completingRunner);
        using var secondStop = new CancellationTokenSource(BridgeTestDeadline);
        var secondBackground = secondBridge.RunAsync(secondStop.Token);
        await completingRunner.Started.Task.WaitAsync(TimeSpan.FromSeconds(3));

        ConversationOverlay completed;
        do
        {
            await Task.Delay(25, secondStop.Token);
            completed = await conversations.ReadAsync(_workspaceRoot, secondStop.Token);
        }
        while (completed.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Completed));

        secondStop.Cancel();
        await secondBackground;
    }

    /// <summary>Legacy errors stay terminal and are presented with an actionable uncertainty status.</summary>
    [Theory]
    [InlineData("The given key was not present in the dictionary.", true)]
    [InlineData("Codex rejected this reply before starting a turn.", false)]
    public async Task ReadsOldReceiptsWithoutRewritingOrRequeueing(string diagnostic, bool unconfirmed)
    {
        var journal = new ConversationControlJournal(TimeProvider.System);
        var token = CancellationToken.None;
        var envelope = await journal.QueueSingleFlightAsync(_workspaceRoot, "exact-task", "Synthetic pending reply", token);
        await journal.UpdateAsync(envelope, ConversationDeliveryState.Failed, null, diagnostic, null, token);
        var before = await File.ReadAllBytesAsync(envelope.Path, token);

        var projection = await new FileConversationStore().ReadAsync(_workspaceRoot, token);
        var receipt = Assert.Single(projection.Control.Deliveries);
        Assert.Equal(ConversationDeliveryState.Failed, receipt.State);
        Assert.Equal(unconfirmed, receipt.OutcomeUnconfirmed);
        if (unconfirmed) Assert.Contains("Check the exact chat", receipt.Error);
        else Assert.Equal(diagnostic, receipt.Error);
        Assert.Equal(before, await File.ReadAllBytesAsync(envelope.Path, token));
    }

    /// <summary>
    /// Verifies that work handed to the exact-task owner hook remains owned by that hook until
    /// its answering Stop completes it; a machine-host scan must not classify it as a crash.
    /// </summary>
    [Fact]
    public async Task OwnerHookRunningDeliveryIsNotRecoveredByMachineHost()
    {
        var journal = new ConversationControlJournal(TimeProvider.System);
        var envelope = await journal.QueueSingleFlightAsync(
            _workspaceRoot,
            "exact-task",
            "Wait for the owner hook answer.",
            CancellationToken.None);
        await journal.UpdateAsync(
            envelope,
            ConversationDeliveryState.Running,
            "claiming-turn",
            error: null,
            bridgeInstanceId: "codex-owner-hook",
            CancellationToken.None);

        Assert.False(await journal.TrySetQueuedDiagnosticAsync(envelope, "Stale queue scan", CancellationToken.None));
        var delivery = Assert.Single((await ConversationControlJournal.ReadAsync(_workspaceRoot, CancellationToken.None)).Deliveries);
        Assert.Equal(ConversationDeliveryState.Running, delivery.State);
        Assert.Null(delivery.Error);

        var pending = await journal.ReadPendingAsync(
            _workspaceRoot,
            "new-machine-host",
            CancellationToken.None);

        Assert.Empty(pending);
    }

    /// <summary>
    /// Verifies that an ambiguous hard-crash record is never replayed onto an exact task.
    /// </summary>
    [Fact]
    public async Task NewHostFailsForeignRunningDeliveryWithoutReplay()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var journal = new ConversationControlJournal(TimeProvider.System);
        var envelope = await journal.QueueSingleFlightAsync(
            _workspaceRoot,
            "exact-task",
            "Do not replay after an ambiguous crash.",
            CancellationToken.None);
        await journal.UpdateAsync(
            envelope,
            ConversationDeliveryState.Running,
            "possibly-accepted-turn",
            error: null,
            bridgeInstanceId: "previous-host",
            CancellationToken.None);
        var runner = new StubTurnRunner();
        using var bridge = CreateBridge(
            conversations,
            new StubTaskLocator(new CodexTaskBinding(
                "exact-task",
                "desktop-turn",
                IsActive: false,
                DateTimeOffset.UtcNow)),
            runner);
        using var stopping = new CancellationTokenSource(BridgeTestDeadline);
        var background = bridge.RunAsync(stopping.Token);

        ConversationOverlay overlay;
        do
        {
            await Task.Delay(25, stopping.Token);
            overlay = await conversations.ReadAsync(_workspaceRoot, stopping.Token);
        }
        while (overlay.Control.Deliveries.All(item => item.State != ConversationDeliveryState.Failed));

        Assert.False(runner.Started.Task.IsCompleted);
        Assert.Contains(
            "not replayed",
            Assert.Single(overlay.Control.Deliveries).Error,
            StringComparison.OrdinalIgnoreCase);

        stopping.Cancel();
        await background;
    }

    /// <summary>
    /// Verifies that the one-second bridge scan cannot manufacture live updates from unchanged status.
    /// </summary>
    [Fact]
    public async Task RepeatedEquivalentStatusDoesNotRewriteJournal()
    {
        var journal = new ConversationControlJournal(TimeProvider.System);
        await journal.WriteStatusAsync(
            _workspaceRoot,
            "exact-task",
            "turn-1",
            ConversationControlState.Ready,
            canSend: true,
            error: null,
            CancellationToken.None);
        var statusPath = Path.Combine(
            _workspaceRoot,
            ConversationControlJournal.ControlDirectory.Replace('/', Path.DirectorySeparatorChar),
            "status.json");
        var firstWrite = File.GetLastWriteTimeUtc(statusPath);

        await Task.Delay(100, CancellationToken.None);
        await journal.WriteStatusAsync(
            _workspaceRoot,
            "exact-task",
            "turn-1",
            ConversationControlState.Ready,
            canSend: true,
            error: null,
            CancellationToken.None);

        Assert.Equal(firstWrite, File.GetLastWriteTimeUtc(statusPath));
    }

    /// <inheritdoc />
    public void Dispose()
    {
        if (Directory.Exists(_workspaceRoot))
        {
            Directory.Delete(_workspaceRoot, recursive: true);
        }
    }

    /// <summary>Idle reconciliation sleeps, but browser work wakes delivery without waiting for the idle timer.</summary>
    [Fact]
    public async Task IdleLoopSleepsAndQueueWakesItImmediately()
    {
        var conversations = new FileConversationStore();
        await conversations.SetSharingAsync(_workspaceRoot, enabled: true, CancellationToken.None);
        var locator = new CountingIdleTaskLocator();
        var runner = new StubTurnRunner();
        using var bridge = CreateBridge(conversations, locator, runner);
        using var cancellation = new CancellationTokenSource(BridgeTestDeadline);
        var loop = bridge.RunAsync(cancellation.Token);
        try
        {
            await Task.Delay(TimeSpan.FromMilliseconds(1400), cancellation.Token);
            Assert.Equal(0, locator.Reads);
            locator.Active = false;
            await bridge.QueueAsync(_workspaceRoot, "exact-task", "Wake idle bridge", cancellation.Token);
            await runner.Started.Task.WaitAsync(TimeSpan.FromSeconds(3), cancellation.Token);
            Assert.Equal("Wake idle bridge", runner.Text);
        }
        finally
        {
            await cancellation.CancelAsync();
            await loop.WaitAsync(TimeSpan.FromSeconds(3));
        }
    }

    private sealed class CountingIdleTaskLocator : ICodexTaskLocator
    {
        public Task<CodexTaskBinding?> ResolveExactAsync(string root, string sessionId, CancellationToken token) =>
            throw new NotSupportedException();

        internal int Reads;
        internal bool Active { get; set; } = true;
        public Task<CodexTaskBinding?> ResolveAsync(string root, CancellationToken token)
        {
            Interlocked.Increment(ref Reads);
            return Task.FromResult<CodexTaskBinding?>(new("exact-task", "turn-1", Active, DateTimeOffset.UtcNow));
        }
    }
    private CodexConversationBridge CreateBridge(
        IConversationStore conversations,
        ICodexTaskLocator taskLocator,
        ICodexTurnRunner turnRunner) =>
        new(
            new StubCatalogStore(_workspaceRoot),
            taskLocator,
            conversations,
            turnRunner,
            TimeProvider.System);

    private sealed class StubCatalogStore(string workspaceRoot) : IWorkspaceCatalogStore
    {
        private int _reads;
        internal int ReadCount => Volatile.Read(ref _reads);

        public Task<WorkspaceCatalogEntry> RegisterAsync(
            string root,
            CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task<WorkspaceCatalogReadResult> ReadAsync(CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _reads);
            return Task.FromResult(new WorkspaceCatalogReadResult(
                [new WorkspaceCatalogEntry("workspace", workspaceRoot, DateTimeOffset.UtcNow)],
                []));
        }
    }

    private sealed class StubTaskLocator(CodexTaskBinding binding) : ICodexTaskLocator
    {
        public Task<CodexTaskBinding?> ResolveExactAsync(string root, string sessionId, CancellationToken token) =>
            Task.FromResult<CodexTaskBinding?>(binding.SessionId == sessionId ? binding : null);

        public Task<CodexTaskBinding?> ResolveAsync(
            string workspaceRoot,
            CancellationToken cancellationToken) =>
            Task.FromResult<CodexTaskBinding?>(binding);
    }

    private sealed class MutableTaskLocator(CodexTaskBinding binding) : ICodexTaskLocator
    {
        public CodexTaskBinding? Other { get; init; }

        public Task<CodexTaskBinding?> ResolveExactAsync(string root, string sessionId, CancellationToken token) =>
            Task.FromResult<CodexTaskBinding?>(Binding.SessionId == sessionId ? Binding
                : Other?.SessionId == sessionId ? Other : null);

        public CodexTaskBinding Binding { get; set; } = binding;

        public Task<CodexTaskBinding?> ResolveAsync(
            string workspaceRoot,
            CancellationToken cancellationToken) =>
            Task.FromResult<CodexTaskBinding?>(Binding);
    }

    private sealed class StubTurnRunner : ICodexTurnRunner
    {
        public string? OwnedTurnId { get; init; }
        public string? SteeredText { get; private set; }
        public bool RejectSteer { get; set; }

        public string? GetOwnedTurnId(string workspaceRoot, string sessionId) => OwnedTurnId;
        public Task SteerAsync(string root, string session, string turn, string id, string text, CancellationToken token)
        {
            if (RejectSteer) throw new CodexTaskConflictException("The expected turn ended.");
            SteeredText = text;
            return Task.CompletedTask;
        }

        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource? CompletionGate { get; init; }
        public string? SessionId { get; private set; }
        public string? Text { get; private set; }

        public async Task<string> RunAsync(
            string workspaceRoot,
            string sessionId,
            string clientMessageId,
            string text,
            Func<string, CancellationToken, Task> turnStarted,
            CancellationToken cancellationToken)
        {
            SessionId = sessionId;
            Text = text;
            await turnStarted("bridge-turn", cancellationToken);
            Started.TrySetResult();
            if (CompletionGate is not null) await CompletionGate.Task.WaitAsync(cancellationToken);
            return "bridge-turn";
        }

        public Task<string> RunEphemeralAsync(
            string workspaceRoot,
            string sessionId,
            string text,
            CancellationToken cancellationToken)
        {
            SessionId = sessionId;
            Text = text;
            return Task.FromResult("Temporary answer.");
        }
    }

    private sealed class BlockingTurnRunner(bool accepted) : ICodexTurnRunner
    {
        public string? GetOwnedTurnId(string workspaceRoot, string sessionId) => null;
        public Task SteerAsync(string root, string session, string turn, string id, string text, CancellationToken token) =>
            throw new NotSupportedException();

        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<string> RunAsync(
            string workspaceRoot,
            string sessionId,
            string clientMessageId,
            string text,
            Func<string, CancellationToken, Task> turnStarted,
            CancellationToken cancellationToken)
        {
            if (accepted) await turnStarted("bridge-turn", cancellationToken);
            Started.TrySetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            return "bridge-turn";
        }

        public Task<string> RunEphemeralAsync(
            string workspaceRoot,
            string sessionId,
            string text,
            CancellationToken cancellationToken) =>
            Task.FromResult("Temporary answer.");
    }

    private sealed class BusyThenSucceedTurnRunner(Action writerBusy) : ICodexTurnRunner
    {
        public string? GetOwnedTurnId(string workspaceRoot, string sessionId) => null;
        public Task SteerAsync(string root, string session, string turn, string id, string text, CancellationToken token) =>
            throw new NotSupportedException();

        public TaskCompletionSource WriterBusy { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource AllowSuccess { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Completed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Attempts { get; private set; }
        public string? Text { get; private set; }

        public async Task<string> RunAsync(
            string workspaceRoot,
            string sessionId,
            string clientMessageId,
            string text,
            Func<string, CancellationToken, Task> turnStarted,
            CancellationToken cancellationToken)
        {
            Attempts++;
            Text = text;
            if (Attempts == 1)
            {
                writerBusy();
                WriterBusy.TrySetResult();
                throw new CodexTaskWriterBusyException(
                    "Codex Desktop still owns this task. CAVE will retry when the task writer is released.");
            }

            await AllowSuccess.Task.WaitAsync(cancellationToken);
            await turnStarted("bridge-retried-turn", cancellationToken);
            Completed.TrySetResult();
            return "bridge-retried-turn";
        }

        public Task<string> RunEphemeralAsync(
            string workspaceRoot,
            string sessionId,
            string text,
            CancellationToken cancellationToken) =>
            Task.FromResult("Temporary answer.");
    }
}
