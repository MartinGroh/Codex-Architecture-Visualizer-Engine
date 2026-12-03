using Cave.Application;
using Cave.Infrastructure.Activity;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.Net.Http.Headers;

/// <summary>Maps the bounded, workspace-selected Agent Flow Light read endpoint.</summary>
internal static class AgentFlowEndpoints
{
    private const string EndpointPath = "/api/agent-flow";
    private const string BrowserProjectionQuery = "preserveActiveAncestry";

    internal static bool IsBrowserProjection(HttpRequest request) =>
        HttpMethods.IsGet(request.Method)
        && request.Path.StartsWithSegments(EndpointPath, out var remaining)
        && (!remaining.HasValue || remaining == "/")
        && bool.TryParse(request.Query[BrowserProjectionQuery], out var enabled) && enabled;

    /// <summary>Adds the feed without acquiring semantic monitors or architecture projections.</summary>
    /// <param name="endpoints">The HTTP endpoint route builder.</param>
    /// <returns>The same builder for additional routes.</returns>
    public static IEndpointRouteBuilder MapAgentFlow(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet(EndpointPath, async Task<IResult> (
            string? workspace,
            [FromQuery(Name = BrowserProjectionQuery)] bool? preserveActiveAncestry,
            HttpResponse response,
            WorkspaceCatalogService catalog,
            WorkspaceAgentFlowService flow,
            AgentTelemetryHostedService telemetry,
            WorkspaceToolCaptureDemand captureDemand,
            CancellationToken cancellationToken) =>
        {
            response.Headers.CacheControl = "no-store";
            if (string.IsNullOrWhiteSpace(workspace))
            {
                return TypedResults.Problem(statusCode: StatusCodes.Status400BadRequest,
                    title: "A workspace identifier is required.");
            }

            var entry = await catalog.FindAsync(workspace, cancellationToken).ConfigureAwait(false);
            if (entry is null)
            {
                return TypedResults.Problem(statusCode: StatusCodes.Status404NotFound,
                    title: "The workspace is not registered.");
            }

            if (!Directory.Exists(entry.WorkspaceRoot))
            {
                return TypedResults.Problem(statusCode: StatusCodes.Status410Gone,
                    title: "The workspace directory is unavailable.");
            }

            var browserProjection = preserveActiveAncestry == true;
            if (browserProjection)
            {
                telemetry.Observe(entry.WorkspaceId);
                await captureDemand.RenewAsync(entry.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
                response.Headers.AppendCommaSeparatedValues(HeaderNames.Vary, HeaderNames.AcceptEncoding);
            }

            return TypedResults.Ok(await flow.ReadAsync(entry, cancellationToken, browserProjection).ConfigureAwait(false));
        });
        return endpoints;
    }
}
