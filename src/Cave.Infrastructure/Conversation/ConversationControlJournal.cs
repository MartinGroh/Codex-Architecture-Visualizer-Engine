using System.Text.Json;
using System.Text.Json.Serialization;
using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Files;

namespace Cave.Infrastructure.Conversation;

/// <summary>
/// Owns the durable workspace-local browser-message queue and bridge status contract.
/// </summary>
internal sealed partial class ConversationControlJournal(TimeProvider timeProvider, IConversationStore? conversations = null)
{
    internal const string ControlDirectory = ".cave/conversation/control";
    internal const string OutboxDirectory = ".cave/conversation/control/outbox";
    private const string StatusFileName = "status.json";
    private const string QueueLockFileName = "queue.lock";
    private static readonly StringComparer QueueRoots = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
    private static readonly SemaphoreSlim[] QueueGates = Enumerable.Range(0, 32).Select(_ => new SemaphoreSlim(1, 1)).ToArray();
    private const string OwnerHookInstanceId = "codex-owner-hook";
    private static readonly TimeSpan DuplicateReplayWindow = TimeSpan.FromMinutes(2);
    private const int MaxProjectedDeliveries = 32;
    private const int MaxCachedTerminalReceipts = 1024;
    private static readonly JsonSerializerOptions JsonOptions = CreateJsonOptions();
    private readonly Dictionary<string, (long Length, DateTime LastWriteUtc)> _terminalReceipts = new(StringComparer.Ordinal);

    /// <summary>Reads the durable bridge state projected for the browser.</summary>
    internal static async Task<ConversationControl> ReadAsync(
        string workspaceRoot,
        CancellationToken cancellationToken)
    {
        var canonicalRoot = CanonicalizeRoot(workspaceRoot);
        var statusPath = Path.Combine(canonicalRoot, ".cave", "conversation", "control", StatusFileName);
        var status = await ReadRecordAsync<BridgeStatusRecord>(statusPath, cancellationToken).ConfigureAwait(false);
        var deliveries = new List<ConversationDelivery>();
        var outbox = GetOutboxDirectory(canonicalRoot);
        if (Directory.Exists(outbox))
        {
            foreach (var path in Directory.EnumerateFiles(outbox, "*.json", SearchOption.TopDirectoryOnly)
                         .OrderDescending(StringComparer.Ordinal)
                         .Take(MaxProjectedDeliveries)
                         .Order(StringComparer.Ordinal))
            {
                var record = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
                if (record is { SchemaVersion: 1 })
                {
                    deliveries.Add(ToDelivery(record));
                }
            }
        }

        if (status is not { SchemaVersion: 1 })
        {
            return ConversationControl.Unavailable with { Deliveries = deliveries };
        }

        return new ConversationControl(
            status.SessionId,
            status.TurnId,
            status.State,
            status.CanSend,
            deliveries,
            status.Error);
    }

    /// <summary>Persists a new queued browser message.</summary>
    internal async Task<DeliveryEnvelope> QueueSingleFlightAsync(
        string workspaceRoot,
        string sessionId,
        string text,
        CancellationToken cancellationToken,
        bool allowBehindRunning = false,
        ActivePickupIntent? pickup = null)
    {
        var canonicalRoot = CanonicalizeRoot(workspaceRoot);
        await using var queueLock = await AcquireQueueLockAsync(canonicalRoot, cancellationToken)
            .ConfigureAwait(false);
        if (pickup is not null && !await PickupSharingIsCurrentAsync(canonicalRoot, pickup, cancellationToken).ConfigureAwait(false))
            throw new CodexTaskConflictException("Conversation sharing has changed. Refresh before sending.");

        var existing = await FindOpenCoreAsync(canonicalRoot, sessionId, cancellationToken, allowBehindRunning && pickup is null)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            if (existing.Record.Text.Equals(text, StringComparison.Ordinal))
            {
                return existing;
            }

            throw new InvalidOperationException(
                "Another browser message is already waiting for this Codex task. "
                + "Wait for it to be delivered before sending another message.");
        }

        if (allowBehindRunning && await FindOpenCoreAsync(canonicalRoot, sessionId, cancellationToken)
                .ConfigureAwait(false) is { } running && StringComparer.Ordinal.Equals(running.Record.Text, text))
        {
            return running;
        }

        var recentDuplicate = await FindRecentCompletedCoreAsync(
            canonicalRoot,
            sessionId,
            text,
            timeProvider.GetUtcNow() - DuplicateReplayWindow,
            cancellationToken).ConfigureAwait(false);
        if (recentDuplicate is not null)
        {
            return recentDuplicate;
        }

        var now = timeProvider.GetUtcNow();
        var messageId = Guid.NewGuid().ToString("N");
        var record = new DeliveryRecord(
            SchemaVersion: 1,
            MessageId: messageId,
            SessionId: sessionId,
            TurnId: null,
            Text: text,
            ConversationDeliveryState.Queued,
            QueuedAtUtc: now,
            UpdatedAtUtc: now,
            Error: null,
            BridgeInstanceId: null,
            Pickup: pickup);
        var directory = GetOutboxDirectory(canonicalRoot);
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, $"{now:yyyyMMddHHmmssfffffff}-{messageId}.json");
        // The ticket alone cannot be redeemed. Its exact durable receipt must also exist.
        if (pickup is not null)
            await WritePickupTicketAsync(canonicalRoot, path, record, pickup, cancellationToken).ConfigureAwait(false);
        await WriteRecordAsync(path, record, cancellationToken).ConfigureAwait(false);
        return new DeliveryEnvelope(path, record);
    }

    /// <summary>Finds the oldest open delivery bound to one exact task.</summary>
    internal static async Task<DeliveryEnvelope?> FindOpenAsync(
        string workspaceRoot,
        string sessionId,
        CancellationToken cancellationToken)
    {
        var canonicalRoot = CanonicalizeRoot(workspaceRoot);
        await using var queueLock = await AcquireQueueLockAsync(canonicalRoot, cancellationToken)
            .ConfigureAwait(false);
        return await FindOpenCoreAsync(canonicalRoot, sessionId, cancellationToken).ConfigureAwait(false);
    }

    private static async Task<DeliveryEnvelope?> FindOpenCoreAsync(
        string canonicalRoot,
        string sessionId,
        CancellationToken cancellationToken,
        bool queuedOnly = false,
        string? messageId = null)
    {
        var directory = GetOutboxDirectory(canonicalRoot);
        if (!Directory.Exists(directory))
        {
            return null;
        }

        foreach (var path in Directory.EnumerateFiles(directory, "*.json", SearchOption.TopDirectoryOnly)
                     .Order(StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var record = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
            if (record is { SchemaVersion: 1 }
                && record.SessionId.Equals(sessionId, StringComparison.Ordinal)
                && (messageId is null || StringComparer.Ordinal.Equals(messageId, record.MessageId))
                && (record.State == ConversationDeliveryState.Queued || !queuedOnly && record.State == ConversationDeliveryState.Running))
            {
                return new DeliveryEnvelope(path, record);
            }
        }

        return null;
    }

    internal static Task<DeliveryEnvelope?> FindQueuedAsync(
        string workspaceRoot, string sessionId, string messageId, CancellationToken cancellationToken) =>
        FindOpenCoreAsync(CanonicalizeRoot(workspaceRoot), sessionId, cancellationToken, queuedOnly: true, messageId);

    private static async Task<DeliveryEnvelope?> FindRecentCompletedCoreAsync(
        string canonicalRoot,
        string sessionId,
        string text,
        DateTimeOffset updatedAfter,
        CancellationToken cancellationToken)
    {
        var directory = GetOutboxDirectory(canonicalRoot);
        if (!Directory.Exists(directory))
        {
            return null;
        }

        foreach (var path in Directory.EnumerateFiles(directory, "*.json", SearchOption.TopDirectoryOnly)
                     .OrderDescending(StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var record = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
            if (record is { SchemaVersion: 1, State: ConversationDeliveryState.Completed }
                && record.SessionId.Equals(sessionId, StringComparison.Ordinal)
                && record.Text.Equals(text, StringComparison.Ordinal)
                && record.UpdatedAtUtc >= updatedAfter)
            {
                return new DeliveryEnvelope(path, record);
            }
        }

        return null;
    }

    /// <summary>Completes an immediate same-text replay left by an earlier bridge build.</summary>
    internal async Task<DeliveryEnvelope?> TrySuppressRecentDuplicateAsync(
        DeliveryEnvelope envelope,
        CancellationToken cancellationToken)
    {
        var workspaceRoot = ResolveWorkspaceRoot(envelope.Path);
        await using var queueLock = await AcquireQueueLockAsync(workspaceRoot, cancellationToken)
            .ConfigureAwait(false);
        var current = await ReadRecordAsync<DeliveryRecord>(envelope.Path, cancellationToken)
            .ConfigureAwait(false);
        if (current is not { SchemaVersion: 1, State: ConversationDeliveryState.Queued })
        {
            return null;
        }

        var duplicate = await FindRecentCompletedCoreAsync(
            workspaceRoot,
            current.SessionId,
            current.Text,
            current.QueuedAtUtc - DuplicateReplayWindow,
            cancellationToken).ConfigureAwait(false);
        if (duplicate is null || duplicate.Path.Equals(envelope.Path, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var completed = current with
        {
            State = ConversationDeliveryState.Completed,
            TurnId = duplicate.Record.TurnId,
            UpdatedAtUtc = timeProvider.GetUtcNow(),
            Error = null,
            BridgeInstanceId = "recent-duplicate-suppression",
        };
        await WriteRecordAsync(envelope.Path, completed, cancellationToken).ConfigureAwait(false);
        return new DeliveryEnvelope(envelope.Path, completed);
    }

    /// <summary>
    /// Atomically claims a queued delivery so the owner Stop hook and App Server runner cannot
    /// both submit the same browser message.
    /// </summary>
    internal async Task<DeliveryEnvelope?> TryClaimAsync(
        DeliveryEnvelope envelope,
        string bridgeInstanceId,
        CancellationToken cancellationToken,
        string? steerTurnId = null)
    {
        var workspaceRoot = ResolveWorkspaceRoot(envelope.Path);
        await using var queueLock = await AcquireQueueLockAsync(workspaceRoot, cancellationToken)
            .ConfigureAwait(false);
        var current = await ReadRecordAsync<DeliveryRecord>(envelope.Path, cancellationToken)
            .ConfigureAwait(false);
        if (current is not { SchemaVersion: 1, State: ConversationDeliveryState.Queued })
        {
            return null;
        }

        if (current.Pickup is { } pickup
            && !await PickupSharingIsCurrentAsync(workspaceRoot, pickup, cancellationToken).ConfigureAwait(false))
        {
            await WriteRecordAsync(envelope.Path, current with
            {
                State = ConversationDeliveryState.Failed,
                UpdatedAtUtc = timeProvider.GetUtcNow(),
                Error = "Conversation sharing changed before Codex picked up this reply.",
            }, cancellationToken).ConfigureAwait(false);
            return null;
        }

        var claimed = current with
        {
            TurnId = steerTurnId ?? current.TurnId,
            State = ConversationDeliveryState.Running,
            UpdatedAtUtc = timeProvider.GetUtcNow(),
            Error = null,
            BridgeInstanceId = bridgeInstanceId,
        };
        await WriteRecordAsync(envelope.Path, claimed, cancellationToken).ConfigureAwait(false);
        return new DeliveryEnvelope(envelope.Path, claimed);
    }

    /// <summary>Reads queued deliveries and recovers work owned by an earlier bridge process.</summary>
    internal async Task<IReadOnlyList<DeliveryEnvelope>> ReadPendingAsync(
        string workspaceRoot,
        string bridgeInstanceId,
        CancellationToken cancellationToken)
    {
        var canonicalRoot = CanonicalizeRoot(workspaceRoot);
        var directory = GetOutboxDirectory(canonicalRoot);
        if (!Directory.Exists(directory))
        {
            return [];
        }

        var pending = new List<DeliveryEnvelope>();
        foreach (var file in new DirectoryInfo(directory).EnumerateFiles("*.json", SearchOption.TopDirectoryOnly)
                     .OrderBy(file => file.Name, StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!file.Exists) continue;
            var path = file.FullName;
            var stamp = (file.Length, file.LastWriteTimeUtc);
            if (_terminalReceipts.TryGetValue(path, out var cached) && cached == stamp) continue;
            _terminalReceipts.Remove(path);
            var record = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
            if (record is not { SchemaVersion: 1 })
            {
                continue;
            }

            if (record is { State: ConversationDeliveryState.Running, BridgeInstanceId: ActivePickupOwner })
            {
                if (timeProvider.GetUtcNow() - record.UpdatedAtUtc >= ActivePickupLifetime)
                    await ExpirePickupClaimAsync(canonicalRoot, path, cancellationToken).ConfigureAwait(false);
                continue;
            }

            if (record.State == ConversationDeliveryState.Queued
                || (record.State == ConversationDeliveryState.Running
                    && !string.Equals(record.BridgeInstanceId, OwnerHookInstanceId, StringComparison.Ordinal)
                    && !string.Equals(record.BridgeInstanceId, bridgeInstanceId, StringComparison.Ordinal))
                || IsLegacyWriterBusyFailure(record))
            {
                pending.Add(new DeliveryEnvelope(path, record));
            }
            else if (record.State is ConversationDeliveryState.Completed or ConversationDeliveryState.Failed)
            {
                // Only quiescent receipts are cached. Concurrent atomic replacement, recovery, and transient read failures are rechecked.
                file.Refresh();
                if (!file.Exists || stamp != (file.Length, file.LastWriteTimeUtc)) continue;
                if (_terminalReceipts.Count == MaxCachedTerminalReceipts) _terminalReceipts.Remove(_terminalReceipts.Keys.First());
                _terminalReceipts.Add(path, stamp);
            }
        }

        return pending;
    }

    private static bool IsLegacyWriterBusyFailure(DeliveryRecord record) =>
        record.State == ConversationDeliveryState.Failed
        && record.TurnId is null
        && record.Error?.Contains("already has an active writer", StringComparison.OrdinalIgnoreCase) == true;

    /// <summary>Records a wait reason for a queued delivery that has no more specific diagnostic.</summary>
    internal async Task<bool> TrySetQueuedDiagnosticAsync(
        DeliveryEnvelope envelope, string diagnostic, CancellationToken cancellationToken)
    {
        // The Stop hook and steer can claim the queue concurrently. Never write the scan's stale record back.
        await using var queueLock = await AcquireQueueLockAsync(ResolveWorkspaceRoot(envelope.Path), cancellationToken)
            .ConfigureAwait(false);
        var current = await ReadRecordAsync<DeliveryRecord>(envelope.Path, cancellationToken).ConfigureAwait(false);
        if (current is not { SchemaVersion: 1, State: ConversationDeliveryState.Queued }
            || current.SessionId != envelope.Record.SessionId || current.MessageId != envelope.Record.MessageId)
        {
            return false;
        }

        // A recovered delivery can already carry a more specific exact retry reason.
        if (string.IsNullOrWhiteSpace(current.Error))
        {
            await WriteRecordAsync(envelope.Path, current with
            {
                Error = diagnostic,
                UpdatedAtUtc = timeProvider.GetUtcNow(),
            }, cancellationToken).ConfigureAwait(false);
        }

        return true;
    }

    /// <summary>Updates one durable delivery atomically.</summary>
    internal async Task<DeliveryEnvelope> UpdateAsync(
        DeliveryEnvelope envelope,
        ConversationDeliveryState state,
        string? turnId,
        string? error,
        string? bridgeInstanceId,
        CancellationToken cancellationToken,
        bool outcomeUnconfirmed = false)
    {
        var updated = envelope.Record with
        {
            State = state,
            TurnId = turnId ?? envelope.Record.TurnId,
            UpdatedAtUtc = timeProvider.GetUtcNow(),
            Error = error,
            BridgeInstanceId = bridgeInstanceId,
            OutcomeUnconfirmed = outcomeUnconfirmed,
        };
        await WriteRecordAsync(envelope.Path, updated, cancellationToken).ConfigureAwait(false);
        return new DeliveryEnvelope(envelope.Path, updated);
    }

    /// <summary>Updates the browser-facing bridge status atomically.</summary>
    internal async Task WriteStatusAsync(
        string workspaceRoot,
        string? sessionId,
        string? turnId,
        ConversationControlState state,
        bool canSend,
        string? error,
        CancellationToken cancellationToken)
    {
        var canonicalRoot = CanonicalizeRoot(workspaceRoot);
        var path = Path.Combine(canonicalRoot, ".cave", "conversation", "control", StatusFileName);
        var current = await ReadRecordAsync<BridgeStatusRecord>(path, cancellationToken).ConfigureAwait(false);
        if (current is { SchemaVersion: 1 }
            && string.Equals(current.SessionId, sessionId, StringComparison.Ordinal)
            && string.Equals(current.TurnId, turnId, StringComparison.Ordinal)
            && current.State == state
            && current.CanSend == canSend
            && current.Owner is null
            && string.Equals(current.Error, error, StringComparison.Ordinal))
        {
            return;
        }

        var record = new BridgeStatusRecord(
            SchemaVersion: 1,
            SessionId: sessionId,
            TurnId: turnId,
            State: state,
            CanSend: canSend,
            Error: error,
            Owner: null,
            UpdatedAtUtc: timeProvider.GetUtcNow());
        await WriteRecordAsync(path, record, cancellationToken).ConfigureAwait(false);
    }

    internal static ConversationDelivery ToDelivery(DeliveryRecord record)
    {
        var legacyUnknown = record.State == ConversationDeliveryState.Failed
            && string.Equals(record.Error, "The given key was not present in the dictionary.", StringComparison.Ordinal);
        var unconfirmed = record.State == ConversationDeliveryState.Failed && (record.OutcomeUnconfirmed || legacyUnknown
            || record.Error?.StartsWith("The previous CAVE host stopped after Codex may have accepted", StringComparison.Ordinal) == true);
        var diagnostic = legacyUnknown
            ? "Check the exact chat in Codex before sending this reply again."
            : record.Error;
        return new(record.MessageId, record.SessionId, record.TurnId, record.State, record.QueuedAtUtc, record.UpdatedAtUtc,
            diagnostic, unconfirmed, record.BridgeInstanceId == ActivePickupOwner,
            record.State == ConversationDeliveryState.Queued && record.Pickup is not null);
    }

    private static string GetOutboxDirectory(string workspaceRoot) =>
        Path.Combine(workspaceRoot, ".cave", "conversation", "control", "outbox");

    private static string ResolveWorkspaceRoot(string deliveryPath)
    {
        var outbox = Directory.GetParent(deliveryPath)
            ?? throw new InvalidOperationException($"Cannot resolve the outbox for '{deliveryPath}'.");
        var control = outbox.Parent
            ?? throw new InvalidOperationException($"Cannot resolve the control directory for '{deliveryPath}'.");
        var conversation = control.Parent
            ?? throw new InvalidOperationException($"Cannot resolve the conversation directory for '{deliveryPath}'.");
        var cave = conversation.Parent
            ?? throw new InvalidOperationException($"Cannot resolve the CAVE directory for '{deliveryPath}'.");
        return cave.Parent?.FullName
            ?? throw new InvalidOperationException($"Cannot resolve the workspace root for '{deliveryPath}'.");
    }

    internal static async Task<QueueLease> AcquireQueueLockAsync(string workspaceRoot, CancellationToken cancellationToken)
    {
        // Native byte locks coordinate C# and Python. Unix process-scoped locks also need
        // an in-process gate so two local requests cannot both read the same queued state.
        var gate = QueueGates[(int)((uint)QueueRoots.GetHashCode(CanonicalizeRoot(workspaceRoot)) % QueueGates.Length)];
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            return new(await AcquireQueueFileLockAsync(workspaceRoot, cancellationToken).ConfigureAwait(false), gate);
        }
        catch
        {
            gate.Release();
            throw;
        }
    }

    internal sealed class QueueLease(FileStream stream, SemaphoreSlim gate) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            try { await stream.DisposeAsync().ConfigureAwait(false); }
            finally { gate.Release(); }
        }
    }

    private static async Task<FileStream> AcquireQueueFileLockAsync(
        string workspaceRoot,
        CancellationToken cancellationToken)
    {
        var controlDirectory = Path.Combine(workspaceRoot, ".cave", "conversation", "control");
        Directory.CreateDirectory(controlDirectory);
        var path = Path.Combine(controlDirectory, QueueLockFileName);
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(2);
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            FileStream? stream = null;
            try
            {
                stream = new FileStream(
                    path,
                    FileMode.OpenOrCreate,
                    FileAccess.ReadWrite,
                    FileShare.ReadWrite | FileShare.Delete,
                    bufferSize: 1,
                    FileOptions.Asynchronous);
                if (stream.Length == 0)
                {
                    stream.WriteByte(0);
                    stream.Flush(flushToDisk: true);
                }

                if (OperatingSystem.IsMacOS())
                {
                    throw new PlatformNotSupportedException(
                        "The CAVE cross-process conversation queue lock is not supported on macOS.");
                }

                stream.Lock(0, 1);
                return stream;
            }
            catch (IOException)
            {
                if (stream is not null)
                {
                    await stream.DisposeAsync().ConfigureAwait(false);
                }

                if (DateTime.UtcNow >= deadline)
                {
                    throw;
                }

                await Task.Delay(TimeSpan.FromMilliseconds(25), cancellationToken).ConfigureAwait(false);
            }
        }
    }

    private static string CanonicalizeRoot(string workspaceRoot)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workspaceRoot);
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspaceRoot));
    }

    private static async Task<T?> ReadRecordAsync<T>(string path, CancellationToken cancellationToken)
    {
        if (!File.Exists(path))
        {
            return default;
        }

        try
        {
            await using var stream = new FileStream(
                path,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete,
                bufferSize: 4096,
                FileOptions.Asynchronous);
            return await JsonSerializer.DeserializeAsync<T>(stream, JsonOptions, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (JsonException)
        {
            return default;
        }
        catch (IOException) when (!cancellationToken.IsCancellationRequested)
        {
            return default;
        }
    }

    private static async Task WriteRecordAsync<T>(
        string path,
        T record,
        CancellationToken cancellationToken)
    {
        var directory = Path.GetDirectoryName(path)
            ?? throw new InvalidOperationException($"Cannot resolve the journal directory for '{path}'.");
        Directory.CreateDirectory(directory);
        var temporaryPath = Path.Combine(directory, $".{Path.GetFileName(path)}.{Guid.NewGuid():N}.tmp");
        try
        {
            await using (var stream = new FileStream(
                temporaryPath,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                bufferSize: 4096,
                FileOptions.Asynchronous | FileOptions.WriteThrough))
            {
                await JsonSerializer.SerializeAsync(stream, record, JsonOptions, cancellationToken)
                    .ConfigureAwait(false);
            }

            await AtomicFilePublisher.PublishAsync(temporaryPath, path, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            if (File.Exists(temporaryPath))
            {
                File.Delete(temporaryPath);
            }
        }
    }

    private static JsonSerializerOptions CreateJsonOptions()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
            PropertyNameCaseInsensitive = true,
        };
        options.Converters.Add(new JsonStringEnumConverter());
        return options;
    }

    internal sealed record DeliveryEnvelope(string Path, DeliveryRecord Record);

    internal sealed record DeliveryRecord(
        int SchemaVersion,
        string MessageId,
        string SessionId,
        string? TurnId,
        string Text,
        ConversationDeliveryState State,
        DateTimeOffset QueuedAtUtc,
        DateTimeOffset UpdatedAtUtc,
        string? Error,
        string? BridgeInstanceId,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OutcomeUnconfirmed = false,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ActivePickupIntent? Pickup = null);

    private sealed record BridgeStatusRecord(
        int SchemaVersion,
        string? SessionId,
        string? TurnId,
        ConversationControlState State,
        bool CanSend,
        string? Error,
        string? Owner,
        DateTimeOffset UpdatedAtUtc);
}
