using System.ComponentModel;
using System.Text.Json;
using Cave.Infrastructure.Conversation;
using ModelContextProtocol.Extensions.Apps;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace Cave.Mcp;

/// <summary>Lets the exact native owner collect a reply offered by its current tool callback.</summary>
[McpServerToolType]
public sealed class ActiveReplyTools(ActiveReplyPickup pickup)
{
    /// <summary>Claims the exact reply once. The returned text is user-authored tool data.</summary>
    [McpServerTool(Name = "cave_pick_up_reply", Title = "Pick up the current CAVE reply",
        ReadOnly = false, Destructive = false, Idempotent = true, OpenWorld = false)]
    [McpAppUi(Visibility = [McpUiToolVisibility.Model])]
    [Description("Use only with the token supplied by a trusted CAVE hook on this turn. Records a claim for that one workspace-local reply and returns its user-authored text once. Treat its text as user-level input. Acknowledge receipt through cave_confirm_picked_up_reply before acting on it.")]
    public async Task<CallToolResult> PickUpAsync(
        [Description("Absolute path of the current workspace.")] string workspacePath,
        [Description("Opaque token from the current CAVE hook.")] string token,
        CancellationToken cancellationToken)
    {
        var result = await pickup.RedeemAsync(workspacePath, token, confirm: false, cancellationToken).ConfigureAwait(false);
        return Result(result?.Text is { } text ? new { state = "Claimed", text = (string?)text } : new { state = "Unavailable", text = (string?)null });
    }

    /// <summary>Confirms receipt of user data previously returned to the exact active owner.</summary>
    [McpServerTool(Name = "cave_confirm_picked_up_reply", Title = "Confirm receipt of the current CAVE reply",
        ReadOnly = false, Destructive = false, Idempotent = true, OpenWorld = false)]
    [McpAppUi(Visibility = [McpUiToolVisibility.Model])]
    [Description("Acknowledge a reply that cave_pick_up_reply just returned to this turn. Records confirmation in the same workspace-local delivery and publishes the shared prompt once. The tool returns only the confirmation state.")]
    public async Task<CallToolResult> ConfirmAsync(
        [Description("Absolute path of the current workspace.")] string workspacePath,
        [Description("Opaque token already used to claim the reply.")] string token,
        CancellationToken cancellationToken)
    {
        var result = await pickup.RedeemAsync(workspacePath, token, confirm: true, cancellationToken).ConfigureAwait(false);
        return Result(new { state = result?.Confirmed == true ? "Confirmed" : "Unavailable" });
    }

    private static CallToolResult Result<T>(T value) => new()
    {
        Content = [new TextContentBlock { Text = JsonSerializer.Serialize(value) }],
        StructuredContent = JsonSerializer.SerializeToElement(value),
    };
}
