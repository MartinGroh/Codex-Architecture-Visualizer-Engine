using System.Collections.Concurrent;
using Cave.Application;
using Cave.Domain;

namespace Cave.Infrastructure.Conversation;

/// <summary>
/// Durably queues trusted-network browser messages and serially runs them on the exact observed Codex task.
/// </summary>
public sealed class CodexConversationBridge : IConversationControl, IDisposable
{
    private static readonly TimeSpan ScanInterval = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan OwnerWaitInterval = TimeSpan.FromSeconds(5);
    // This discovers recoverable receipts after interruption. A browser submission wakes the same owner immediately.
    private static readonly TimeSpan IdleScanInterval = TimeSpan.FromSeconds(30);
    private const int MaxMessageLength = 32_768;
    private readonly IWorkspaceCatalogStore _catalogStore;
    private readonly ICodexTaskLocator _taskLocator;
    private readonly IConversationStore _conversationStore;
    private readonly ICodexTurnRunner _turnRunner;
    private readonly TimeProvider _timeProvider;
    private readonly ConversationControlJournal _journal;
    private readonly SemaphoreSlim _wake = new(0, 1);
    private static readonly StringComparer RootComparer = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
    private readonly ConcurrentDictionary<string, byte> _requestedRoots = new(RootComparer);
    private readonly string _instanceId = Guid.NewGuid().ToString("N");
    private int _delivering;

    /// <summary>Reports whether this host is currently handling a claimed or claimable exact reply.</summary>
    public bool IsDelivering => Volatile.Read(ref _delivering) != 0;

    /// <summary>Initializes the canonical browser-to-Codex task bridge.</summary>
    public CodexConversationBridge(
        IWorkspaceCatalogStore catalogStore,
        ICodexTaskLocator taskLocator,
        IConversationStore conversationStore,
        ICodexTurnRunner turnRunner,
        TimeProvider timeProvider)
    {
        _catalogStore = catalogStore;
        _taskLocator = taskLocator;
        _conversationStore = conversationStore;
        _turnRunner = turnRunner;
        _timeProvider = timeProvider;
        _journal = new ConversationControlJournal(timeProvider, conversationStore);
    }

    /// <inheritdoc />
    public Task<ConversationDelivery> QueueAsync(
        string workspaceRoot,
        string expectedSessionId,
        string text,
        CancellationToken cancellationToken) =>
        QueueCoreAsync(workspaceRoot, expectedSessionId, text, explicitChat: false, cancellationToken);

    /// <inheritdoc />
    public Task<ConversationDelivery> QueueChatAsync(
        string workspaceRoot, string sessionId, string text, CancellationToken cancellationToken) =>
        QueueCoreAsync(workspaceRoot, sessionId, text, explicitChat: true, cancellationToken);

    /// <inheritdoc />
    public async Task<bool> CanPickUpChatReplyAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken)
    {
        var binding = await _taskLocator.ResolveExactAsync(workspaceRoot, sessionId, cancellationToken).ConfigureAwait(false);
        return CanOfferPickup(workspaceRoot, sessionId, binding);
    }

    /// <inheritdoc />
    public Task<ConversationDelivery> QueueActivePickupAsync(
        string workspaceRoot, string sessionId, string text, CancellationToken cancellationToken) =>
        QueueCoreAsync(workspaceRoot, sessionId, text, explicitChat: true, cancellationToken, pickupWhileWorking: true);

    private bool CanOfferPickup(string workspaceRoot, string sessionId, CodexTaskBinding? binding)
    {
        var now = _timeProvider.GetUtcNow();
        return !OperatingSystem.IsMacOS() && binding is { SupportsActivePickup: true } && binding.SessionId == sessionId
            && binding.ObservedAtUtc <= now && binding.HasRecentOwnerTurn(now) && !CanSteerChat(workspaceRoot, sessionId);
    }

    /// <inheritdoc />
    public bool CanSteerChat(string workspaceRoot, string sessionId) =>
        _turnRunner.GetOwnedTurnId(workspaceRoot, sessionId) is not null;

    /// <inheritdoc />
    public async Task<bool> HasRecentChatOwnerAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken)
    {
        var binding = await _taskLocator.ResolveExactAsync(workspaceRoot, sessionId, cancellationToken).ConfigureAwait(false);
        // Recent hook evidence permits queueing to a live, even ephemeral owner. It never
        // releases writer ownership, which still requires terminal evidence in the bridge.
        return binding is not null && binding.SessionId == sessionId && binding.HasRecentOwnerTurn(_timeProvider.GetUtcNow());
    }

    private async Task<ConversationDelivery> QueueCoreAsync(
        string workspaceRoot, string expectedSessionId, string text, bool explicitChat, CancellationToken cancellationToken,
        bool pickupWhileWorking = false)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workspaceRoot);
        ArgumentException.ThrowIfNullOrWhiteSpace(expectedSessionId);
        ArgumentException.ThrowIfNullOrWhiteSpace(text);
        var normalizedText = text.Trim();
        if (normalizedText.Length > MaxMessageLength)
        {
            throw new ArgumentException(
                $"Conversation messages cannot exceed {MaxMessageLength:N0} characters.",
                nameof(text));
        }

        var sharing = await _conversationStore.ReadSharingAsync(workspaceRoot, cancellationToken)
            .ConfigureAwait(false);
        if (!sharing.Enabled)
        {
            throw new InvalidOperationException(
                "Enable public conversation sharing before sending a browser message.");
        }

        var binding = await (explicitChat
                ? _taskLocator.ResolveExactAsync(workspaceRoot, expectedSessionId.Trim(), cancellationToken)
                : _taskLocator.ResolveAsync(workspaceRoot, cancellationToken)).ConfigureAwait(false)
            ?? throw new CodexTaskConflictException(
                "CAVE has not observed an exact Codex task for this workspace yet.");
        if (!binding.SessionId.Equals(expectedSessionId.Trim(), StringComparison.Ordinal))
        {
            throw new CodexTaskConflictException(
                "The workspace is now bound to a different Codex task. Refresh before sending.");
        }

        if (pickupWhileWorking && (sharing.AgentChatPeriod is null || !CanOfferPickup(workspaceRoot, binding.SessionId, binding)))
            throw new CodexTaskConflictException("This turn no longer supports active pickup. Refresh, or queue the reply normally.");

        var envelope = await _journal.QueueSingleFlightAsync(
            workspaceRoot,
            binding.SessionId,
            normalizedText,
            cancellationToken, allowBehindRunning: explicitChat, pickup: pickupWhileWorking
                ? new(binding.TurnId!, sharing.AgentChatPeriod!.Id)
                : null).ConfigureAwait(false);
        if (envelope.Record.State == ConversationDeliveryState.Completed)
        {
            return ConversationControlJournal.ToDelivery(envelope.Record);
        }

        try
        {
            if (!explicitChat)
            {
                await _journal.WriteStatusAsync(
                    workspaceRoot, binding.SessionId, binding.TurnId, ConversationControlState.Queued,
                    canSend: false, error: null, cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            // The receipt is already durable even when the HTTP caller leaves before the status write.
            Wake(workspaceRoot);
        }
        return ConversationControlJournal.ToDelivery(envelope.Record);
    }

    /// <inheritdoc />
    public async Task SteerChatAsync(string workspaceRoot, string sessionId, string? text,
        string? messageId, CancellationToken cancellationToken)
    {
        var sharing = await _conversationStore.ReadSharingAsync(workspaceRoot, cancellationToken).ConfigureAwait(false);
        if (!sharing.Enabled)
            throw new CodexTaskConflictException("Enable conversation sharing before steering this chat.");
        var turnId = _turnRunner.GetOwnedTurnId(workspaceRoot, sessionId)
            ?? throw new CodexTaskConflictException("CAVE can steer its own active turns. For a Codex Desktop turn, steer in Codex or queue the reply here.");

        if (messageId is null)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(text);
            var input = text.Trim();
            if (input.Length > MaxMessageLength)
                throw new ArgumentException($"Conversation messages cannot exceed {MaxMessageLength:N0} characters.", nameof(text));
            await _turnRunner.SteerAsync(workspaceRoot, sessionId, turnId, Guid.NewGuid().ToString("N"), input, cancellationToken)
                .ConfigureAwait(false);
            return;
        }

        var queued = await ConversationControlJournal.FindQueuedAsync(workspaceRoot, sessionId, messageId, cancellationToken)
            .ConfigureAwait(false);
        var claim = queued is null ? null : await _journal.TryClaimAsync(queued, _instanceId, cancellationToken, steerTurnId: turnId)
            .ConfigureAwait(false);
        if (claim is null)
            throw new CodexTaskConflictException("That message is no longer queued for this chat.");

        // Once claimed, finish the native request and record its outcome even if the browser disconnects.
        try
        {
            await _turnRunner.SteerAsync(workspaceRoot, sessionId, turnId, messageId, claim.Record.Text, CancellationToken.None)
                .ConfigureAwait(false);
        }
        catch (CodexTaskConflictException)
        {
            var unclaimed = claim with { Record = claim.Record with { TurnId = null } };
            await _journal.UpdateAsync(unclaimed, ConversationDeliveryState.Queued, null, null, null, CancellationToken.None)
                .ConfigureAwait(false);
            Wake(workspaceRoot);
            throw;
        }
        catch (Exception exception) when (exception is IOException or TimeoutException or InvalidOperationException or OperationCanceledException)
        {
            const string error = "CAVE could not confirm whether Codex accepted the steer. Check the chat before submitting it again.";
            await _journal.UpdateAsync(claim, ConversationDeliveryState.Failed, turnId, error, null, CancellationToken.None,
                outcomeUnconfirmed: true)
                .ConfigureAwait(false);
            throw new InvalidOperationException(error, exception);
        }

        await _journal.UpdateAsync(claim, ConversationDeliveryState.Completed, turnId, null, null, CancellationToken.None)
            .ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<string> RunNodeMemoAsync(
        string workspaceRoot,
        string expectedSessionId,
        string text,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workspaceRoot);
        ArgumentException.ThrowIfNullOrWhiteSpace(expectedSessionId);
        ArgumentException.ThrowIfNullOrWhiteSpace(text);
        var normalizedText = text.Trim();
        if (normalizedText.Length > MaxMessageLength)
        {
            throw new ArgumentException(
                $"Node questions cannot exceed {MaxMessageLength:N0} characters.",
                nameof(text));
        }

        var binding = await _taskLocator.ResolveAsync(workspaceRoot, cancellationToken).ConfigureAwait(false)
            ?? throw new CodexTaskConflictException(
                "CAVE has not observed an exact Codex task for this workspace yet.");
        if (!binding.SessionId.Equals(expectedSessionId.Trim(), StringComparison.Ordinal))
        {
            throw new CodexTaskConflictException(
                "The workspace is now bound to a different Codex task. Refresh before asking again.");
        }

        return await _turnRunner.RunEphemeralAsync(
            workspaceRoot,
            binding.SessionId,
            normalizedText,
            cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Runs the durable delivery loop until the host stops.</summary>
    /// <param name="stoppingToken">Signals that the host is stopping.</param>
    public async Task RunAsync(CancellationToken stoppingToken)
    {
        var discovery = new ScheduledCheck(_timeProvider.GetTimestamp(), TimeSpan.Zero);
        var waiting = new Dictionary<string, ScheduledCheck>(RootComparer);
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                var now = _timeProvider.GetTimestamp();
                var due = new HashSet<string>(RootComparer);
                if (Remaining(discovery, now) <= TimeSpan.Zero)
                {
                    var interval = IdleScanInterval;
                    try
                    {
                        var catalog = await _catalogStore.ReadAsync(stoppingToken).ConfigureAwait(false);
                        foreach (var entry in catalog.Entries)
                            if (!waiting.ContainsKey(entry.WorkspaceRoot)) due.Add(entry.WorkspaceRoot);
                    }
                    catch (Exception exception) when (exception is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
                    {
                        System.Diagnostics.Trace.TraceError("The CAVE conversation bridge could not discover queued work: {0}", exception);
                        interval = OwnerWaitInterval;
                    }
                    discovery = new(_timeProvider.GetTimestamp(), interval);
                }

                foreach (var root in _requestedRoots.Keys)
                    if (_requestedRoots.TryRemove(root, out _)) due.Add(root);
                foreach (var (root, check) in waiting)
                    if (Remaining(check, now) <= TimeSpan.Zero) due.Add(root);

                foreach (var root in due)
                {
                    waiting.Remove(root);
                    if (!Directory.Exists(root)) continue;
                    TimeSpan? interval;
                    try
                    {
                        interval = await ProcessWorkspaceAsync(root, stoppingToken).ConfigureAwait(false);
                    }
                    catch (Exception exception) when (exception is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
                    {
                        System.Diagnostics.Trace.TraceError("The CAVE conversation bridge could not check queued work: {0}", exception);
                        interval = OwnerWaitInterval;
                    }
                    if (interval is { } next) waiting[root] = new(_timeProvider.GetTimestamp(), next);
                }

                now = _timeProvider.GetTimestamp();
                var delay = Remaining(discovery, now);
                foreach (var check in waiting.Values)
                {
                    var until = Remaining(check, now);
                    if (until < delay) delay = until;
                }
                await _wake.WaitAsync(delay < TimeSpan.Zero ? TimeSpan.Zero : delay, stoppingToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }

    private readonly record struct ScheduledCheck(long StartedAt, TimeSpan Interval);

    private TimeSpan Remaining(ScheduledCheck check, long now) =>
        check.Interval - _timeProvider.GetElapsedTime(check.StartedAt, now);

    private async Task<TimeSpan?> ProcessWorkspaceAsync(string workspaceRoot, CancellationToken cancellationToken)
    {
        var pending = await _journal.ReadPendingAsync(
                workspaceRoot,
                _instanceId,
                cancellationToken)
            .ConfigureAwait(false);
        if (pending.Count == 0) return null;

        var binding = await _taskLocator.ResolveAsync(workspaceRoot, cancellationToken).ConfigureAwait(false);
        if (binding is null)
        {
            await _journal.WriteStatusAsync(
                workspaceRoot,
                sessionId: null,
                turnId: null,
                ConversationControlState.Unavailable,
                canSend: false,
                "No exact Codex task has been observed for this workspace yet.",
                cancellationToken).ConfigureAwait(false);
            return IdleScanInterval;
        }

        // Another chat can become the latest workspace activity while this envelope waits.
        // A known target keeps its exact ownership. A missing target is never replaced.
        var envelope = pending[0];
        var latest = binding;
        foreach (var candidate in pending)
        {
            var exact = StringComparer.Ordinal.Equals(candidate.Record.SessionId, latest.SessionId) ? latest
                : await _taskLocator.ResolveExactAsync(workspaceRoot, candidate.Record.SessionId, cancellationToken).ConfigureAwait(false);
            if (exact is null)
            {
                await _journal.UpdateAsync(candidate, ConversationDeliveryState.Failed, candidate.Record.TurnId,
                    "CAVE no longer has an exact task binding for this message.", null, cancellationToken).ConfigureAwait(false);
                return ScanInterval;
            }
            // A chat with an active Codex owner can wait for its own Stop hook while a
            // different, idle chat in this workspace is ready for App Server delivery.
            var canProcess = !exact.IsActive || candidate.Record.State == ConversationDeliveryState.Running;
            if (candidate == pending[0] || canProcess)
            {
                envelope = candidate;
                binding = exact;
            }
            if (canProcess) break;
        }

        var suppressedDuplicate = await _journal.TrySuppressRecentDuplicateAsync(envelope, cancellationToken)
            .ConfigureAwait(false);
        if (suppressedDuplicate is not null)
        {
            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                binding.TurnId,
                ConversationControlState.Ready,
                canSend: true,
                error: null,
                cancellationToken).ConfigureAwait(false);
            Wake(workspaceRoot);
            return ScanInterval;
        }

        if (envelope.Record.State == ConversationDeliveryState.Failed)
        {
            // ReadPendingAsync exposes only the legacy pre-turn active-writer failure here. Normalize
            // it immediately so the browser no longer presents recoverable work as permanently failed.
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Queued,
                turnId: null,
                "Codex Desktop still owns this task. CAVE will retry when the task writer is released.",
                bridgeInstanceId: null,
                cancellationToken).ConfigureAwait(false);
        }

        if (envelope.Record.State == ConversationDeliveryState.Running)
        {
            const string error = "The previous CAVE host stopped after Codex may have accepted this turn. "
                + "Delivery was not replayed; inspect the task before submitting it again.";
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Failed,
                envelope.Record.TurnId,
                error,
                bridgeInstanceId: null,
                cancellationToken, outcomeUnconfirmed: true).ConfigureAwait(false);
            await WriteFailedStatusAsync(workspaceRoot, binding, envelope.Record.Error!, cancellationToken)
                .ConfigureAwait(false);
            return ScanInterval;
        }

        if (binding.IsActive)
        {
            const string diagnostic = CodexTaskBinding.ActiveOwnerWait;
            if (string.IsNullOrWhiteSpace(envelope.Record.Error)
                && !await _journal.TrySetQueuedDiagnosticAsync(envelope, diagnostic, cancellationToken).ConfigureAwait(false))
            {
                return ScanInterval;
            }

            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                binding.TurnId,
                ConversationControlState.Queued,
                canSend: false,
                diagnostic,
                cancellationToken).ConfigureAwait(false);
            // The native owner can claim immediately on Stop. Check only this workspace for missed release evidence.
            return binding.HasRecentOwnerTurn(_timeProvider.GetUtcNow()) ? OwnerWaitInterval : IdleScanInterval;
        }

        Volatile.Write(ref _delivering, 1);
        try
        {
            await RunDeliveryAsync(workspaceRoot, binding, envelope, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            Volatile.Write(ref _delivering, 0);
        }
        return ScanInterval;
    }

    private async Task RunDeliveryAsync(
        string workspaceRoot,
        CodexTaskBinding binding,
        ConversationControlJournal.DeliveryEnvelope envelope,
        CancellationToken cancellationToken)
    {
        var claimed = await _journal.TryClaimAsync(envelope, _instanceId, cancellationToken)
            .ConfigureAwait(false);
        if (claimed is null)
        {
            // The owner Stop hook claimed the queued message after this scan read it.
            // It is already entering the exact Codex-owned task and must not be replayed.
            return;
        }

        envelope = claimed;
        await _journal.WriteStatusAsync(
            workspaceRoot,
            binding.SessionId,
            envelope.Record.TurnId ?? binding.TurnId,
            ConversationControlState.Running,
            canSend: false,
            error: null,
            cancellationToken).ConfigureAwait(false);

        try
        {
            var turnId = await _turnRunner.RunAsync(
                workspaceRoot,
                binding.SessionId,
                envelope.Record.MessageId,
                envelope.Record.Text,
                async (startedTurnId, token) =>
                {
                    envelope = await _journal.UpdateAsync(
                        envelope,
                        ConversationDeliveryState.Running,
                        startedTurnId,
                        error: null,
                        _instanceId,
                        token).ConfigureAwait(false);
                    await _journal.WriteStatusAsync(
                        workspaceRoot,
                        binding.SessionId,
                        startedTurnId,
                        ConversationControlState.Running,
                        canSend: false,
                        error: null,
                        token).ConfigureAwait(false);
                },
                cancellationToken).ConfigureAwait(false);
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Completed,
                turnId,
                error: null,
                bridgeInstanceId: null,
                cancellationToken).ConfigureAwait(false);
            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                turnId,
                ConversationControlState.Ready,
                canSend: true,
                error: null,
                cancellationToken).ConfigureAwait(false);
            Wake(workspaceRoot);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested && envelope.Record.TurnId is null)
        {
            using var recoveryTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Queued,
                envelope.Record.TurnId,
                "The CAVE host stopped during delivery; this message will be recovered on restart.",
                bridgeInstanceId: null,
                recoveryTimeout.Token).ConfigureAwait(false);
            throw;
        }
        catch (CodexTaskWriterBusyException exception)
        {
            // App Server rejected thread/resume before turn/start, so no prompt was accepted and
            // returning the envelope to the durable queue cannot duplicate a Codex turn.
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Queued,
                turnId: null,
                exception.Message,
                bridgeInstanceId: null,
                cancellationToken).ConfigureAwait(false);
            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                binding.TurnId,
                ConversationControlState.Queued,
                canSend: false,
                exception.Message,
                cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            if (envelope.Record.State == ConversationDeliveryState.Completed)
                throw; // A later status update cannot undo the durable completion.

            System.Diagnostics.Trace.TraceError(
                "CAVE could not deliver browser message {0} to Codex task {1}: {2}",
                envelope.Record.MessageId,
                binding.SessionId,
                exception);
            var uncertain = exception as CodexTurnOutcomeUncertainException;
            if (uncertain is null && exception is OperationCanceledException && envelope.Record.TurnId is { } acceptedTurn)
                uncertain = new CodexTurnOutcomeUncertainException(acceptedTurn, exception);
            var error = uncertain?.Message ?? exception.Message;
            // The request/host token may already be canceled. Preserve the receipt independently
            // so a possible native acceptance is never turned back into a queued send.
            using var receiptDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Failed,
                uncertain?.TurnId ?? envelope.Record.TurnId,
                error,
                bridgeInstanceId: null,
                receiptDeadline.Token, outcomeUnconfirmed: uncertain is not null).ConfigureAwait(false);
            await WriteFailedStatusAsync(workspaceRoot, binding, error, receiptDeadline.Token)
                .ConfigureAwait(false);
        }
    }

    private Task WriteFailedStatusAsync(
        string workspaceRoot,
        CodexTaskBinding binding,
        string error,
        CancellationToken cancellationToken) =>
        _journal.WriteStatusAsync(
            workspaceRoot,
            binding.SessionId,
            binding.TurnId,
            ConversationControlState.Failed,
            canSend: true,
            error,
            cancellationToken);

    private void Wake(string workspaceRoot)
    {
        if (!_requestedRoots.TryAdd(workspaceRoot, 0)) return;
        if (_wake.CurrentCount == 0)
        {
            _wake.Release();
        }
    }

    /// <inheritdoc />
    public void Dispose()
    {
        _wake.Dispose();
    }
}
