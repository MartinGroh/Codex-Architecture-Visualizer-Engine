using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Cave.Application;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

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
            string? workspace, string? task, bool? compose, bool? revalidate, HttpContext context, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, IConversationControl control, IOptions<JsonOptions> json,
            CancellationToken cancellationToken) =>
        {
            if (string.IsNullOrWhiteSpace(workspace) || !ValidOpaqueId(task))
                return TypedResults.Problem(statusCode: 400, title: "A workspace and task identifier are required.");
            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot))
                return TypedResults.NotFound();
            var result = await chats.ReadAsync(entry, task!, cancellationToken, includeComposeState: compose == true);
            if (result is null) return TypedResults.NotFound();
            if (result.Sharing == AgentChatSharing.Private) return TypedResults.Ok(result);

            if (compose == true)
                result = result with { Replies = await chats.ReadReplyAvailabilityAsync(entry, task!, control, cancellationToken) };
            else if (revalidate != true)
                return TypedResults.Ok(result);

            // Validate the authorized representation, including the sharing period and any requested reply state.
            var payload = JsonSerializer.SerializeToUtf8Bytes(result, json.Value.SerializerOptions);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            hash.AppendData(Encoding.UTF8.GetBytes($"{entry.WorkspaceId}\n{task}"));
            hash.AppendData(payload);
            var validator = new EntityTagHeaderValue($"\"{Convert.ToHexString(hash.GetHashAndReset())}\"");
            context.Response.GetTypedHeaders().ETag = validator;
            if (context.Request.GetTypedHeaders().IfNoneMatch.Any(candidate => candidate.Equals(EntityTagHeaderValue.Any)
                || candidate.Compare(validator, useStrongComparison: false)))
                return TypedResults.StatusCode(StatusCodes.Status304NotModified);
            return TypedResults.Bytes(payload, "application/json; charset=utf-8");
        });
        group.MapGet("/directory", async Task<IResult> (
            string? workspace, bool? includeUpdates, WorkspaceCatalogService catalog,
            WorkspaceAgentChatService chats, CancellationToken cancellationToken) =>
        {
            if (workspace is null)
            {
                var projects = await catalog.ReadAvailableProjectsAsync(cancellationToken);
                return TypedResults.Ok(await chats.ListIdentitiesAsync(projects, true, cancellationToken, includeUpdates == true));
            }

            var entry = await catalog.FindAsync(workspace, cancellationToken);
            if (entry is null || !Directory.Exists(entry.WorkspaceRoot)) return TypedResults.NotFound();
            return TypedResults.Ok(await chats.ListIdentitiesAsync([entry], false, cancellationToken, includeUpdates == true));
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
                var receipt = await chats.QueueReplyAsync(entry, task!, request.Text, control, cancellationToken, request.PickupWhileWorking);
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
                        : exception.Message,
                    extensions: exception is IOException or TimeoutException
                        ? new Dictionary<string, object?> { ["deliveryUncertain"] = true }
                        : null);
            }
        });
        return endpoints;
    }

    private static bool ValidOpaqueId(string? value) => value is { Length: 64 } && value.All(Uri.IsHexDigit);

    private sealed record ReplyRequest(string Text, bool PickupWhileWorking = false);
    private sealed record SteerRequest(string? Text, string? MessageId);
}
