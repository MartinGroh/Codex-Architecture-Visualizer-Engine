using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Cave.Application;
using Cave.Domain;

namespace Cave.Infrastructure.Conversation;

internal sealed partial class ConversationControlJournal
{
    internal const string ActivePickupOwner = "codex-active-pickup";
    private static readonly TimeSpan ActivePickupLifetime = TimeSpan.FromMinutes(2);
    private const string UnconfirmedPickup = "Codex claimed this reply but did not confirm receipt. Check the exact chat before sending again.";

    private static string PickupIdentity(string sessionId, string turnId) => Digest(sessionId + "\0" + turnId);

    private static string Digest(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static string TicketPath(string root, string key) =>
        Path.Combine(root, ControlDirectory, "active-pickup", key + ".json");

    private async Task<bool> PickupSharingIsCurrentAsync(string root, ActivePickupIntent intent, CancellationToken cancellationToken)
    {
        var sharing = await (conversations ?? new FileConversationStore(timeProvider)).ReadSharingAsync(root, cancellationToken)
            .ConfigureAwait(false);
        return sharing.Enabled && sharing.AgentChatPeriod?.Id == intent.PeriodId;
    }

    private static Task WritePickupTicketAsync(string root, string path, DeliveryRecord record, ActivePickupIntent intent,
        CancellationToken cancellationToken) =>
        WriteRecordAsync(TicketPath(root, PickupIdentity(record.SessionId, intent.TurnId)),
            new PickupTicket(1, record.SessionId, intent.TurnId, record.MessageId, Path.GetFileName(path),
                record.QueuedAtUtc + ActivePickupLifetime, null), cancellationToken);

    internal async Task<ActiveReplyPickupResult?> RedeemPickupAsync(string workspaceRoot, string token, bool confirm,
        ICodexTaskLocator locator, CancellationToken cancellationToken)
    {
        if (OperatingSystem.IsMacOS() || string.IsNullOrEmpty(workspaceRoot) || !Path.IsPathFullyQualified(workspaceRoot)
            || !Directory.Exists(workspaceRoot) || token?.Length != 129 || !PickupTokenPattern().IsMatch(token)) return null;

        var root = CanonicalizeRoot(workspaceRoot);
        var key = token[..64];
        var ticketPath = TicketPath(root, key);
        if (!File.Exists(ticketPath)) return null;

        await using var queueLock = await AcquireQueueLockAsync(root, cancellationToken).ConfigureAwait(false);
        var ticket = await ReadRecordAsync<PickupTicket>(ticketPath, cancellationToken).ConfigureAwait(false);
        var now = timeProvider.GetUtcNow();
        if (ticket is not { SchemaVersion: 1, TokenHash.Length: 64, SessionId.Length: > 0, TurnId.Length: > 0 } || ticket.ExpiresAtUtc <= now
            || ticket.ExpiresAtUtc > now + ActivePickupLifetime
            || PickupIdentity(ticket.SessionId, ticket.TurnId) != key
            || !PickupFilenamePattern().IsMatch(ticket.OutboxFile ?? "")
            || !CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(ticket.TokenHash),
                Encoding.ASCII.GetBytes(Digest(token[65..])))) return null;

        var path = Path.Combine(GetOutboxDirectory(root), ticket.OutboxFile!);
        var record = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
        if (record is not { SchemaVersion: 1, Pickup: { } intent }
            || record.MessageId != ticket.MessageId || record.SessionId != ticket.SessionId || intent.TurnId != ticket.TurnId
            || !await PickupSharingIsCurrentAsync(root, intent, cancellationToken).ConfigureAwait(false))
            return null;

        if (confirm && record is { State: ConversationDeliveryState.Completed, BridgeInstanceId: ActivePickupOwner })
            return new(true, null);
        if (confirm ? record is not { State: ConversationDeliveryState.Running, BridgeInstanceId: ActivePickupOwner }
            : record.State != ConversationDeliveryState.Queued) return null;

        var binding = await locator.ResolveExactAsync(root, ticket.SessionId, cancellationToken).ConfigureAwait(false);
        if (binding is not { IsActive: true, SupportsActivePickup: true }
            || binding.SessionId != ticket.SessionId || binding.TurnId != ticket.TurnId
            || binding.ObservedAtUtc > now || !binding.HasRecentOwnerTurn(now)) return null;

        if (confirm)
        {
            // Use the durable claim time so a crash before the receipt write can retry confirmation
            // without appending another public copy. Confirmation never returns the message again.
            var store = conversations ?? new FileConversationStore(timeProvider);
            await store.UpsertAsync(root, new ConversationMessage("browser-" + record.MessageId, record.SessionId,
                ticket.TurnId, null, null, false, ConversationRole.User, ConversationMessageKind.Prompt,
                record.Text, false, false, record.UpdatedAtUtc), cancellationToken).ConfigureAwait(false);
        }

        await WriteRecordAsync(path, record with
        {
            State = confirm ? ConversationDeliveryState.Completed : ConversationDeliveryState.Running,
            TurnId = ticket.TurnId,
            UpdatedAtUtc = now,
            Error = null,
            BridgeInstanceId = ActivePickupOwner,
        }, cancellationToken).ConfigureAwait(false);
        return new(confirm, confirm ? null : record.Text);
    }

    private async Task ExpirePickupClaimAsync(string root, string path, CancellationToken cancellationToken)
    {
        await using var queueLock = await AcquireQueueLockAsync(root, cancellationToken).ConfigureAwait(false);
        var current = await ReadRecordAsync<DeliveryRecord>(path, cancellationToken).ConfigureAwait(false);
        var now = timeProvider.GetUtcNow();
        if (current is not { State: ConversationDeliveryState.Running, BridgeInstanceId: ActivePickupOwner }
            || now - current.UpdatedAtUtc < ActivePickupLifetime) return;

        await WriteRecordAsync(path, current with
        {
            State = ConversationDeliveryState.Failed,
            UpdatedAtUtc = now,
            Error = UnconfirmedPickup,
            OutcomeUnconfirmed = true,
        }, cancellationToken).ConfigureAwait(false);
    }

    [GeneratedRegex("^[0-9a-f]{64}\\.[0-9a-f]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex PickupTokenPattern();

    [GeneratedRegex("^[0-9]{21}-[0-9a-f]{32}\\.json$", RegexOptions.CultureInvariant)]
    private static partial Regex PickupFilenamePattern();

    internal sealed record ActivePickupIntent(string TurnId, Guid PeriodId);

    private sealed record PickupTicket(int SchemaVersion, string SessionId, string TurnId, string MessageId,
        string? OutboxFile, DateTimeOffset ExpiresAtUtc, string? TokenHash);
}
