using Cave.Application;

namespace Cave.Infrastructure.Conversation;

/// <summary>Redeems a native callback's exact reply invitation through the owning MCP tool.</summary>
public sealed class ActiveReplyPickup(TimeProvider clock, IConversationStore conversations, ICodexTaskLocator locator)
{
    private readonly ConversationControlJournal _journal = new(clock, conversations);

    /// <summary>Claims a reply once, or confirms a previous claim without reading its text again.</summary>
    public Task<ActiveReplyPickupResult?> RedeemAsync(string workspaceRoot, string token, bool confirm,
        CancellationToken cancellationToken) =>
        _journal.RedeemPickupAsync(workspaceRoot, token, confirm, locator, cancellationToken);
}

/// <summary>The observable outcome of one exact MCP inbox action.</summary>
/// <param name="Confirmed">Whether the active owner confirmed receipt.</param>
/// <param name="Text">The user-authored text, returned only at the first claim.</param>
public sealed record ActiveReplyPickupResult(bool Confirmed, string? Text);
