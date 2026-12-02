using Cave.Application;
using Cave.Domain;

namespace Cave.Infrastructure.Conversation;

/// <summary>
/// Durably queues trusted-network browser messages and serially runs them on the exact observed Codex task.
/// </summary>
public sealed class CodexConversationBridge : IConversationControl, IDisposable
{
    private static readonly TimeSpan ScanInterval = TimeSpan.FromSeconds(1);
    // Idle reconciliation discovers cross-process hooks; browser submissions wake the semaphore immediately.
    private static readonly TimeSpan IdleScanInterval = TimeSpan.FromSeconds(15);
    private const int MaxMessageLength = 32_768;
    private readonly IWorkspaceCatalogStore _catalogStore;
    private readonly ICodexTaskLocator _taskLocator;
    private readonly IConversationStore _conversationStore;
    private readonly ICodexTurnRunner _turnRunner;
    private readonly ConversationControlJournal _journal;
    private readonly SemaphoreSlim _wake = new(0, 1);
    private readonly string _instanceId = Guid.NewGuid().ToString("N");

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
        _journal = new ConversationControlJournal(timeProvider);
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

    private async Task<ConversationDelivery> QueueCoreAsync(
        string workspaceRoot, string expectedSessionId, string text, bool explicitChat, CancellationToken cancellationToken)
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

        var envelope = await _journal.QueueSingleFlightAsync(
            workspaceRoot,
            binding.SessionId,
            normalizedText,
            cancellationToken, allowBehindRunning: explicitChat).ConfigureAwait(false);
        if (envelope.Record.State == ConversationDeliveryState.Completed)
        {
            return ToDelivery(envelope.Record);
        }

        if (!explicitChat)
        {
            await _journal.WriteStatusAsync(
                workspaceRoot, binding.SessionId, binding.TurnId, ConversationControlState.Queued,
                canSend: false, error: null, cancellationToken).ConfigureAwait(false);
        }
        Wake();
        return ToDelivery(envelope.Record);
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
            Wake();
            throw;
        }
        catch (Exception exception) when (exception is IOException or TimeoutException or InvalidOperationException or OperationCanceledException)
        {
            const string error = "CAVE could not confirm whether Codex accepted the steer. Check the chat before submitting it again.";
            await _journal.UpdateAsync(claim, ConversationDeliveryState.Failed, turnId, error, null, CancellationToken.None)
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
        while (!stoppingToken.IsCancellationRequested)
        {
            var interval = ScanInterval;
            try
            {
                interval = await ScanAsync(stoppingToken).ConfigureAwait(false) ? ScanInterval : IdleScanInterval;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception exception)
            {
                System.Diagnostics.Trace.TraceError(
                    "The CAVE conversation bridge scan failed: {0}",
                    exception);
            }

            try
            {
                using var timer = new CancellationTokenSource(interval);
                using var linked = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken, timer.Token);
                await _wake.WaitAsync(linked.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (OperationCanceledException) when (!stoppingToken.IsCancellationRequested)
            {
            }
        }
    }

    private async Task<bool> ScanAsync(CancellationToken cancellationToken)
    {
        var catalog = await _catalogStore.ReadAsync(cancellationToken).ConfigureAwait(false);
        var needsAttention = false;
        foreach (var workspace in catalog.Entries.Where(item => Directory.Exists(item.WorkspaceRoot)))
        {
            cancellationToken.ThrowIfCancellationRequested();
            needsAttention |= await ProcessWorkspaceAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        }
        return needsAttention;
    }

    private async Task<bool> ProcessWorkspaceAsync(string workspaceRoot, CancellationToken cancellationToken)
    {
        var pending = await ConversationControlJournal.ReadPendingAsync(
                workspaceRoot,
                _instanceId,
                cancellationToken)
            .ConfigureAwait(false);
        var binding = await (pending.Count == 0
                ? _taskLocator.ResolveForReconciliationAsync(workspaceRoot, cancellationToken)
                : _taskLocator.ResolveAsync(workspaceRoot, cancellationToken))
            .ConfigureAwait(false);
        if (binding is null)
        {
            if (pending.Count == 0)
            {
                // No hook-bound task and no recoverable work means there is nothing to persist.
                // This also keeps read-only/catalog-only workspaces free of bridge churn.
                return false;
            }

            await _journal.WriteStatusAsync(
                workspaceRoot,
                sessionId: null,
                turnId: null,
                ConversationControlState.Unavailable,
                canSend: false,
                "No exact Codex task has been observed for this workspace yet.",
                cancellationToken).ConfigureAwait(false);
            return true;
        }

        if (pending.Count == 0)
        {
            if (await ConversationControlJournal.IsOwnerHookDeliveryRunningAsync(
                    workspaceRoot,
                    binding.SessionId,
                    cancellationToken)
                .ConfigureAwait(false))
            {
                return true;
            }

            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                binding.TurnId,
                ConversationControlState.Ready,
                canSend: true,
                error: null,
                cancellationToken).ConfigureAwait(false);
            return binding.IsActive;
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
                return true;
            }
            // An active desktop-owned chat can wait for its own Stop hook while a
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
            Wake();
            return true;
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
                cancellationToken).ConfigureAwait(false);
            await WriteFailedStatusAsync(workspaceRoot, binding, envelope.Record.Error!, cancellationToken)
                .ConfigureAwait(false);
            return true;
        }

        if (binding.IsActive)
        {
            await _journal.WriteStatusAsync(
                workspaceRoot,
                binding.SessionId,
                binding.TurnId,
                ConversationControlState.Queued,
                canSend: false,
                "Waiting for the desktop-owned Codex turn to finish.",
                cancellationToken).ConfigureAwait(false);
            return true;
        }

        await RunDeliveryAsync(workspaceRoot, binding, envelope, cancellationToken).ConfigureAwait(false);
        return true;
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
            // It is already entering the exact desktop-owned task and must not be replayed.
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
            Wake();
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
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
            System.Diagnostics.Trace.TraceError(
                "CAVE could not deliver browser message {0} to Codex task {1}: {2}",
                envelope.Record.MessageId,
                binding.SessionId,
                exception);
            envelope = await _journal.UpdateAsync(
                envelope,
                ConversationDeliveryState.Failed,
                envelope.Record.TurnId,
                exception.Message,
                bridgeInstanceId: null,
                cancellationToken).ConfigureAwait(false);
            await WriteFailedStatusAsync(workspaceRoot, binding, exception.Message, cancellationToken)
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

    private void Wake()
    {
        if (_wake.CurrentCount == 0)
        {
            _wake.Release();
        }
    }

    private static ConversationDelivery ToDelivery(ConversationControlJournal.DeliveryRecord record) => new(
        record.MessageId,
        record.SessionId,
        record.TurnId,
        record.State,
        record.QueuedAtUtc,
        record.UpdatedAtUtc,
        record.Error);

    /// <inheritdoc />
    public void Dispose()
    {
        _wake.Dispose();
    }
}
