using Cave.Domain;

namespace Cave.Application;

/// <summary>
/// Resolves the exact Codex task currently associated with a workspace.
/// </summary>
public interface ICodexTaskLocator
{
    /// <summary>
    /// Resolves the latest main-agent task identity from authoritative hook evidence.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="cancellationToken">Signals that the read should stop.</param>
    /// <returns>The exact task binding, or <see langword="null"/> when none has been observed.</returns>
    Task<CodexTaskBinding?> ResolveAsync(string workspaceRoot, CancellationToken cancellationToken);

    /// <summary>Resolves one observed main task independently of other tasks in the same workspace.</summary>
    Task<CodexTaskBinding?> ResolveExactAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken);
}

/// <summary>
/// Queues trusted-network browser messages for the exact Codex task bound to a workspace.
/// </summary>
public interface IConversationControl
{
    /// <summary>Checks whether CAVE currently owns a steerable turn for the exact chat.</summary>
    bool CanSteerChat(string workspaceRoot, string sessionId) => false;

    /// <summary>Checks for a recent, exact owner turn that can claim a queued reply through its Stop hook.</summary>
    Task<bool> HasRecentChatOwnerAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken) =>
        Task.FromResult(false);

    /// <summary>Queues a message to a chat whose exact task identity was resolved from observed evidence.</summary>
    Task<ConversationDelivery> QueueChatAsync(string workspaceRoot, string sessionId, string text, CancellationToken cancellationToken);

    /// <summary>Checks whether the exact active owner has reported support for opt-in reply pickup.</summary>
    Task<bool> CanPickUpChatReplyAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken) =>
        Task.FromResult(false);

    /// <summary>Queues a reply with an invitation to the current exact owner to pick it up at a safe point.</summary>
    Task<ConversationDelivery> QueueActivePickupAsync(string workspaceRoot, string sessionId, string text,
        CancellationToken cancellationToken) => throw new CodexTaskConflictException("Active reply pickup is unavailable for this chat.");

    /// <summary>Steers the current owned turn with a fresh draft or a queued delivery.</summary>
    Task SteerChatAsync(string workspaceRoot, string sessionId, string? text, string? messageId, CancellationToken cancellationToken);

    /// <summary>
    /// Durably queues a browser message after verifying the expected task identity.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="expectedSessionId">The exact task identity last rendered by the browser.</param>
    /// <param name="text">The user message.</param>
    /// <param name="cancellationToken">Signals that the queue operation should stop.</param>
    /// <returns>The durable delivery receipt.</returns>
    Task<ConversationDelivery> QueueAsync(
        string workspaceRoot,
        string expectedSessionId,
        string text,
        CancellationToken cancellationToken);

    /// <summary>
    /// Runs one node-scoped question in an ephemeral fork of the exact bound Codex task.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="expectedSessionId">The exact task identity last rendered by the browser.</param>
    /// <param name="text">The bounded node-evidence prompt.</param>
    /// <param name="cancellationToken">Signals that the temporary side chat should stop.</param>
    /// <returns>The final assistant text produced by the temporary side chat.</returns>
    Task<string> RunNodeMemoAsync(
        string workspaceRoot,
        string expectedSessionId,
        string text,
        CancellationToken cancellationToken);
}

/// <summary>
/// Runs one queued prompt on an exact Codex task and publishes public response messages.
/// </summary>
public interface ICodexTurnRunner
{
    /// <summary>Gets the active turn this runner owns for the exact workspace and session.</summary>
    string? GetOwnedTurnId(string workspaceRoot, string sessionId);

    /// <summary>Sends additional user input to the expected active turn on its owning connection.</summary>
    Task SteerAsync(string workspaceRoot, string sessionId, string expectedTurnId, string messageId,
        string text, CancellationToken cancellationToken);

    /// <summary>
    /// Resumes the exact task, starts one turn, and streams public assistant messages.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="sessionId">The exact Codex task/session identifier.</param>
    /// <param name="clientMessageId">The stable browser message identifier.</param>
    /// <param name="text">The user prompt.</param>
    /// <param name="turnStarted">Persists the created turn identifier before streaming continues.</param>
    /// <param name="cancellationToken">Signals that the turn should stop.</param>
    /// <returns>The completed Codex turn identifier.</returns>
    Task<string> RunAsync(
        string workspaceRoot,
        string sessionId,
        string clientMessageId,
        string text,
        Func<string, CancellationToken, Task> turnStarted,
        CancellationToken cancellationToken);

    /// <summary>
    /// Forks the exact task in memory, runs one isolated turn, and returns its final response.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="sessionId">The exact Codex task/session identifier to fork.</param>
    /// <param name="text">The isolated prompt.</param>
    /// <param name="cancellationToken">Signals that the temporary side chat should stop.</param>
    /// <returns>The final assistant response without publishing it to the shared conversation.</returns>
    Task<string> RunEphemeralAsync(
        string workspaceRoot,
        string sessionId,
        string text,
        CancellationToken cancellationToken);
}

/// <summary>
/// Identifies the exact Codex task and whether another owner is currently running it.
/// </summary>
/// <param name="SessionId">The exact Codex thread/session identifier.</param>
/// <param name="TurnId">The latest observed turn identifier.</param>
/// <param name="IsActive">Whether the latest observed owner event is non-terminal, even if old.</param>
/// <param name="ObservedAtUtc">When the binding was last observed.</param>
/// <param name="SupportsActivePickup">Whether this turn supplied a callback from a hook that supports active pickup.</param>
public sealed record CodexTaskBinding(
    string SessionId,
    string? TurnId,
    bool IsActive,
    DateTimeOffset ObservedAtUtc,
    bool SupportsActivePickup = false)
{
    /// <summary>The durable reason recorded when a queued reply is waiting on the exact active owner.</summary>
    public const string ActiveOwnerWait = "Waiting for the current Codex turn to finish.";

    /// <summary>Recognizes the active-owner reason in both current and previously recorded replies.</summary>
    public static bool IsActiveOwnerWait(string? diagnostic) => diagnostic?.Trim() is ActiveOwnerWait
        or "Waiting for the desktop-owned Codex turn to finish.";

    /// <summary>Whether an exact owner was recently observed in a known turn. This is a liveness check only.</summary>
    public bool HasRecentOwnerTurn(DateTimeOffset now) => IsActive && TurnId is { Length: > 0 }
        && now - ObservedAtUtc <= TimeSpan.FromMinutes(5);
}

/// <summary>
/// Raised when a browser request no longer targets the exact task bound to the workspace.
/// </summary>
public sealed class CodexTaskConflictException : InvalidOperationException
{
    /// <summary>Initializes a task identity conflict.</summary>
    /// <param name="message">The operator-facing diagnostic.</param>
    public CodexTaskConflictException(string message)
        : base(message)
    {
    }
}

/// <summary>
/// Raised before a browser prompt is accepted when another Codex client still owns the task writer.
/// </summary>
/// <remarks>
/// This condition is safe to retry because the App Server rejected task resume before CAVE sent
/// <c>turn/start</c>.
/// </remarks>
public sealed class CodexTaskWriterBusyException : InvalidOperationException
{
    /// <summary>Initializes a transient task-writer ownership conflict.</summary>
    /// <param name="message">The operator-facing diagnostic.</param>
    public CodexTaskWriterBusyException(string message)
        : base(message)
    {
    }
}

/// <summary>Native submission began, but its exact outcome could not be verified.</summary>
public sealed class CodexTurnOutcomeUncertainException : IOException
{
    /// <summary>Initializes an uncertainty that requires checking the chat before retrying.</summary>
    /// <param name="turnId">The exact turn confirmed by Codex, if a confirmation arrived.</param>
    /// <param name="cause">The transport or persistence failure after submission began.</param>
    public CodexTurnOutcomeUncertainException(string? turnId, Exception cause)
        : base(turnId is null
            ? "CAVE could not confirm whether Codex accepted this reply. Open the chat in Codex and check before sending it again."
            : "Codex accepted this reply, but CAVE could not confirm how the turn ended. Open the chat in Codex and check before sending it again.", cause)
    {
        TurnId = turnId;
    }

    /// <summary>The exact confirmed native turn, when available.</summary>
    public string? TurnId { get; }
}
