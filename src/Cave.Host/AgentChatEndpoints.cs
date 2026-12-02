using Cave.Application;

/// <summary>Maps exact-task published conversation and shared raster reads.</summary>
internal static class AgentChatEndpoints
{
    /// <summary>Registers the scoped, non-cacheable agent chat endpoints.</summary>
    public static IEndpointRouteBuilder MapAgentChat(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/agent-chat");
        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            context.HttpContext.Response.Headers.XContentTypeOptions = "nosniff";
            return await next(context);
        });
        group.MapGet("", async Task<IResult> (
            string? workspace, string? task, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, CancellationToken cancellationToken) =>
        {
            if (string.IsNullOrWhiteSpace(workspace) || !ValidOpaqueId(task))
                return TypedResults.Problem(statusCode: 400, title: "A workspace and task identifier are required.");
            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot))
                return TypedResults.NotFound();
            var result = await chats.ReadAsync(entry, task!, cancellationToken);
            return result is not null ? TypedResults.Ok(result) : TypedResults.NotFound();
        });
        group.MapGet("/artifacts", async Task<IResult> (
            string? workspace, string? task, string? artifact, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, CancellationToken cancellationToken) =>
        {
            if (string.IsNullOrWhiteSpace(workspace) || !ValidOpaqueId(task) || !ValidOpaqueId(artifact))
                return TypedResults.Problem(statusCode: 400, title: "Workspace, task, and artifact identifiers are required.");
            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot))
                return TypedResults.NotFound();
            var image = await chats.ReadArtifactAsync(entry, task!, artifact!, cancellationToken);
            return image is not null ? TypedResults.Bytes(image.Bytes, image.ContentType) : TypedResults.NotFound();
        });
        group.MapPost("/messages", async Task<IResult> (
            string? workspace, string? task, ReplyRequest request, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, IConversationControl control, CancellationToken cancellationToken) =>
        {
            if (string.IsNullOrWhiteSpace(workspace) || !ValidOpaqueId(task))
                return TypedResults.Problem(statusCode: 400, title: "A workspace and task identifier are required.");
            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot)) return TypedResults.NotFound();
            try
            {
                var receipt = await chats.QueueReplyAsync(entry, task!, request.Text, control, cancellationToken);
                return receipt is null
                    ? TypedResults.NotFound()
                    : Results.Accepted(value: new { receipt.MessageId, receipt.State });
            }
            catch (ArgumentException exception)
            {
                return TypedResults.Problem(statusCode: 400, title: "The chat message is invalid.", detail: exception.Message);
            }
            catch (InvalidOperationException exception)
            {
                return TypedResults.Problem(statusCode: 409, title: "The chat cannot accept a message.", detail: exception.Message);
            }
        });
        group.MapPost("/steer", async Task<IResult> (
            string? workspace, string? task, SteerRequest request, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, IConversationControl control, CancellationToken cancellationToken) =>
        {
            var hasDraft = !string.IsNullOrWhiteSpace(request.Text);
            var hasQueuedMessage = request.MessageId is not null;
            if (string.IsNullOrWhiteSpace(workspace) || !ValidOpaqueId(task) || hasDraft == hasQueuedMessage
                || (hasQueuedMessage && !Guid.TryParseExact(request.MessageId, "N", out _)))
                return TypedResults.Problem(statusCode: 400, title: "Choose one draft or queued message to steer the selected chat.");
            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot)) return TypedResults.NotFound();
            try
            {
                var accepted = await chats.SteerReplyAsync(entry, task!, request.Text, request.MessageId, control, cancellationToken);
                return accepted ? TypedResults.NoContent() : TypedResults.NotFound();
            }
            catch (ArgumentException exception)
            {
                return TypedResults.Problem(statusCode: 400, title: "The steer message is invalid.", detail: exception.Message);
            }
            catch (Exception exception) when (exception is InvalidOperationException or IOException or TimeoutException)
            {
                return TypedResults.Problem(statusCode: 409, title: "CAVE could not steer this turn.",
                    detail: exception is IOException
                        ? "CAVE could not confirm whether Codex accepted the steer. Check the chat before submitting it again."
                        : exception.Message);
            }
        });
        return endpoints;
    }

    private static bool ValidOpaqueId(string? value) => value is { Length: 64 } && value.All(Uri.IsHexDigit);

    private sealed record ReplyRequest(string Text);
    private sealed record SteerRequest(string? Text, string? MessageId);
}
