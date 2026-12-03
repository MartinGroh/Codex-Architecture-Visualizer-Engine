using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Cave.Application;
using Cave.Infrastructure.Activity;
using Cave.Infrastructure.CodeGraph;
using Cave.Infrastructure.Codex;
using Cave.Infrastructure.Conversation;
using Cave.Infrastructure.Demo;
using Cave.Infrastructure.Git;
using Cave.Infrastructure.Live;
using Cave.Infrastructure.Sample;
using Cave.Infrastructure.SemanticWorkspace;
using Cave.Infrastructure.Workspaces;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Net.Http.Headers;

// Older MCP supervisors can launch the stable viewer from a different plugin's directory.
var packagedWebRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
var hasPackagedUi = File.Exists(Path.Combine(packagedWebRoot, "index.html"));
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = hasPackagedUi ? AppContext.BaseDirectory : null,
    WebRootPath = hasPackagedUi ? packagedWebRoot : null,
});

builder.Services.AddProblemDetails();
builder.Services.AddHealthChecks();
builder.Services.AddResponseCompression(options =>
{
    options.MimeTypes = ["text/html", "application/json"];
    options.Providers.Add<GzipCompressionProvider>();
});
builder.Services.Configure<GzipCompressionProviderOptions>(options => options.Level = CompressionLevel.Optimal);
builder.Services.ConfigureHttpJsonOptions(options =>
{
    var semanticOptions = SemanticWorkspaceJson.CreateOptions();
    foreach (var converter in semanticOptions.Converters)
    {
        options.SerializerOptions.Converters.Add(converter);
    }
});
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton(GitBaselineRequest.Upstream);
builder.Services.AddSingleton(services => new CodexAppServerHookStatus(
    builder.Environment.ContentRootPath, builder.Configuration["Cave:CodexCommand"],
    services.GetRequiredService<TimeProvider>()));

var demoMode = builder.Configuration.GetValue("Cave:DemoMode", false);
if (demoMode)
{
    builder.Services.AddSingleton<ISemanticIndex, DemoSemanticIndex>();
    builder.Services.AddSingleton<IGitDeltaProvider, DemoGitDeltaProvider>();
    builder.Services.AddSingleton<IAgentActivityStore, DemoAgentActivityStore>();
    builder.Services.AddSingleton<IAgentActivityHistoryStore>(services =>
        (IAgentActivityHistoryStore)services.GetRequiredService<IAgentActivityStore>());
    builder.Services.AddSingleton<IConversationStore, DemoConversationStore>();
    builder.Services.AddSingleton<ICodexAgentChatSource, DemoAgentChatSource>();
    builder.Services.AddSingleton<IConversationControl, DemoConversationControl>();
    builder.Services.AddSingleton<ICodexUsageProvider, DemoCodexUsageProvider>();
    builder.Services.AddSingleton<ICodexGoalProvider, DemoCodexGoalProvider>();
    builder.Services.AddSingleton(services => new DemoAgentTelemetry(services.GetRequiredService<TimeProvider>(),
        builder.Configuration["Cave:WorkspaceRoot"] ?? Path.Combine(builder.Environment.ContentRootPath, "demo-workspace")));
    builder.Services.AddSingleton<IAgentTelemetrySource>(services => services.GetRequiredService<DemoAgentTelemetry>());
    builder.Services.AddSingleton<IAgentTelemetryStore>(services => services.GetRequiredService<DemoAgentTelemetry>());
}
else
{
    builder.Services.AddSingleton<IGitDeltaProvider, NativeGitDeltaProvider>();
    builder.Services.AddSingleton<FileAgentActivityStore>();
    builder.Services.AddSingleton<IAgentActivityStore>(services =>
        services.GetRequiredService<FileAgentActivityStore>());
    builder.Services.AddSingleton<IAgentActivityHistoryStore>(services =>
        services.GetRequiredService<FileAgentActivityStore>());
    builder.Services.AddSingleton<ICodexTaskLocator>(services =>
        services.GetRequiredService<FileAgentActivityStore>());
    builder.Services.AddSingleton<IAgentTelemetrySource>(services => new CodexAppServerTelemetrySource(
        services.GetRequiredService<TimeProvider>(), builder.Configuration["Cave:CodexCommand"]));
    builder.Services.AddSingleton<IAgentTelemetryStore>(services => new FileAgentTelemetryStore(
        builder.Configuration["Cave:StatisticsRoot"] ?? FileAgentTelemetryStore.DefaultRoot, services.GetRequiredService<TimeProvider>()));
    builder.Services.AddSingleton<IConversationStore, FileConversationStore>();
    builder.Services.AddSingleton<ICodexAgentChatSource>(_ => new CodexAppServerAgentChatSource(builder.Configuration["Cave:CodexCommand"]));
    builder.Services.AddSingleton<ICodexGoalProvider>(services => new CodexAppServerGoalProvider(
        services.GetRequiredService<TimeProvider>(),
        builder.Configuration["Cave:CodexCommand"]));
    builder.Services.AddSingleton<ICodexUsageProvider>(services => new CodexAppServerUsageProvider(
        services.GetRequiredService<TimeProvider>(),
        builder.Configuration["Cave:CodexCommand"]));
    builder.Services.AddSingleton<ICodexTurnRunner>(services => new CodexAppServerTurnRunner(
        services.GetRequiredService<IConversationStore>(),
        services.GetRequiredService<TimeProvider>(),
        builder.Configuration["Cave:CodexCommand"]));
    builder.Services.AddSingleton<CodexConversationBridge>();
    builder.Services.AddSingleton<IConversationControl>(services =>
        services.GetRequiredService<CodexConversationBridge>());
    builder.Services.AddHostedService<ConversationBridgeHostedService>();

    var providerMode = builder.Configuration["Cave:SemanticProvider"] ?? "CodeGraph";
    if (providerMode.Equals("CodeGraph", StringComparison.OrdinalIgnoreCase))
    {
        builder.Services.AddSingleton<ISemanticIndex, CodeGraphSemanticIndex>();
    }
    else if (providerMode.Equals("Sample", StringComparison.OrdinalIgnoreCase))
    {
        builder.Services.AddSingleton<ISemanticIndex, SampleSemanticIndex>();
    }
    else
    {
        throw new InvalidOperationException(
            $"Unsupported CAVE semantic provider '{providerMode}'. Choose 'CodeGraph' or 'Sample'.");
    }
}

builder.Services.AddSingleton<GitDeltaService>();
builder.Services.AddSingleton<AgentTelemetryService>();
builder.Services.AddSingleton<AgentTelemetryHostedService>();
builder.Services.AddHostedService(services => services.GetRequiredService<AgentTelemetryHostedService>());
builder.Services.AddSingleton<CaveInfoService>();
builder.Services.AddSingleton<WorkspaceConversationService>();
builder.Services.AddSingleton<ArchitectureSnapshotService>();
builder.Services.AddSingleton(services => new WorkspaceToolCaptureDemand(services.GetRequiredService<TimeProvider>(), enabled: !demoMode));
builder.Services.AddSingleton<WorkspaceGraphMonitorFactory>();
builder.Services.AddSingleton<IWorkspaceCatalogStore>(services => new MachineWorkspaceCatalogStore(
    builder.Configuration["Cave:WorkspaceCatalogRoot"]
        ?? MachineWorkspaceCatalogStore.GetDefaultCatalogRoot(),
    services.GetRequiredService<TimeProvider>()));
builder.Services.AddSingleton<WorkspaceCatalogService>();
builder.Services.AddSingleton<WorkspaceActivityService>();
builder.Services.AddSingleton(services => new WorkspaceAgentChatService(
    services.GetRequiredService<WorkspaceActivityService>(),
    services.GetRequiredService<IConversationStore>(),
    services.GetRequiredService<ICodexAgentChatSource>(),
    services.GetRequiredService<TimeProvider>(),
    demoMode ? AgentFlowSourceMode.Demo : AgentFlowSourceMode.Live,
    demoMode ? null : services.GetRequiredService<ICodexTaskLocator>()));
builder.Services.AddSingleton(services => new WorkspaceAgentFlowService(
    services.GetRequiredService<WorkspaceActivityService>(),
    services.GetRequiredService<WorkspaceConversationService>(),
    demoMode ? AgentFlowSourceMode.Demo : AgentFlowSourceMode.Live));
builder.Services.AddSingleton<WorkspaceRecentActivityService>();
builder.Services.AddSingleton<WorkspaceGraphMonitorRegistry>();
builder.Services.AddSingleton<ISemanticWorkspaceStore, FileSemanticWorkspaceStore>();
builder.Services.AddSingleton<SemanticWorkspaceService>();

var app = builder.Build();
var browserSemanticActor = new Cave.Domain.SemanticActor(
    Cave.Domain.SemanticActorType.Human,
    "cave-browser",
    "CAVE browser user");
var catalogStore = app.Services.GetRequiredService<IWorkspaceCatalogStore>();
var configuredRoot = builder.Configuration["Cave:WorkspaceRoot"];
if (!string.IsNullOrWhiteSpace(configuredRoot))
{
    await catalogStore.RegisterAsync(configuredRoot, CancellationToken.None);
}

var browserFiles = new StaticFileOptions
{
    OnPrepareResponse = context =>
    {
        // On .NET 10 identity and 304 responses need the same cache key as the compressed index.
        if (context.File.Name.Equals("index.html", StringComparison.OrdinalIgnoreCase))
        {
            context.Context.Response.Headers.AppendCommaSeparatedValues(HeaderNames.Vary, HeaderNames.AcceptEncoding);
        }
    },
};
app.UseExceptionHandler();
// Keep default device feeds and private chat responses outside JSON compression.
app.UseWhen(context => !context.Request.Path.StartsWithSegments("/api") || AgentFlowEndpoints.IsBrowserProjection(context.Request),
    branch => branch.UseResponseCompression());
app.UseDefaultFiles();
app.UseStaticFiles(browserFiles);

var cpuSampleClock = Stopwatch.StartNew();
app.MapHealthChecks("/health");
app.MapGet(
    "/api/runtime",
    IResult (int? viewerProtocolVersion, bool? activity, HttpContext context) =>
    {
        var selected = viewerProtocolVersion ?? CaveRuntimeContract.LegacyViewerProtocolVersion;
        if (selected is not (CaveRuntimeContract.LegacyViewerProtocolVersion or CaveRuntimeContract.ViewerProtocolVersion))
            return Results.Problem("The requested CAVE viewer protocol is not supported.", statusCode: 400);

        var protocol = new CaveRuntimeInfo(selected, CaveRuntimeContract.ViewerProtocolVersion);
        if (activity != true) return Results.Ok(protocol);

        // This is an inspection of existing owners, with no catalog, graph, queue or native reads.
        context.Response.Headers.CacheControl = "no-store";
        var viewer = context.RequestServices.GetRequiredService<AgentTelemetryHostedService>().ReadDemandCounts();
        var delivering = context.RequestServices.GetService<CodexConversationBridge>()?.IsDelivering == true;
        return Results.Ok(new
        {
            protocol.ViewerProtocolVersion,
            protocol.LatestViewerProtocolVersion,
            Activity = new
            {
                Mode = delivering ? "ProcessingReply" : viewer.Machine || viewer.Workspaces > 0 ? "ServingViewer" : "Hibernating",
                MachineDemand = viewer.Machine,
                WorkspaceDemandCount = viewer.Workspaces,
                ProcessingReply = delivering,
            },
        });
    });
app.MapGet("/api/runtime/cpu", (HttpContext context) =>
{
    using var process = Process.GetCurrentProcess();
    context.Response.Headers.CacheControl = "no-store";
    // Reading counters does not create viewer demand or launch any sampler.
    return TypedResults.Ok(new
    {
        ProcessId = process.Id,
        StartedAtUtc = process.StartTime.ToUniversalTime(),
        ElapsedMs = cpuSampleClock.Elapsed.TotalMilliseconds,
        CpuTimeMs = process.TotalProcessorTime.TotalMilliseconds,
        LogicalProcessorCount = Environment.ProcessorCount,
    });
});
app.MapGet(
    "/api/info",
    async (CaveInfoService info, CancellationToken cancellationToken) =>
        TypedResults.Ok(await info.GetAsync(cancellationToken)));
app.MapGet(
    "/api/workspaces",
    async (bool? collectTelemetry, WorkspaceCatalogService catalog, AgentTelemetryHostedService telemetry,
        CancellationToken cancellationToken) =>
    {
        if (collectTelemetry == true) telemetry.Observe(null);
        return TypedResults.Ok(await catalog.GetOverviewAsync(cancellationToken));
    });
app.MapGet("/api/activity/capture", async (CodexAppServerHookStatus hooks, CancellationToken cancellationToken) =>
    TypedResults.Ok(demoMode ? new CaveHookCaptureStatus(CaveHookStatus.Demo, null, null)
        : await hooks.ReadAsync(cancellationToken)));
app.MapRecentActivity();
app.MapAgentFlow();
app.MapAgentFlowResources();
app.MapAgentChat();
app.MapAgentStatistics();
app.MapGet(
    "/api/activity",
    async (
        string? workspace,
        WorkspaceCatalogService catalog,
        WorkspaceActivityService activity,
        CancellationToken cancellationToken) =>
    {
        if (string.IsNullOrWhiteSpace(workspace))
        {
            return Results.Problem(statusCode: 400, title: "A workspace identifier is required.");
        }

        var entry = await catalog.FindAsync(workspace, cancellationToken);
        if (entry is null)
        {
            return Results.Problem(statusCode: 404, title: "The workspace is not registered.");
        }

        if (!Directory.Exists(entry.WorkspaceRoot))
        {
            return Results.Problem(statusCode: 410, title: "The workspace directory is unavailable.");
        }

        return Results.Ok(await activity.ReadAsync(entry, cancellationToken));
    });

app.MapPost(
    "/api/conversation/sharing",
    async (
        string? workspace,
        ConversationSharingRequest request,
        WorkspaceCatalogService catalog,
        IConversationStore conversations,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        await conversations.SetSharingAsync(
            resolution.Entry!.WorkspaceRoot,
            request.Enabled,
            cancellationToken);
        return Results.NoContent();
    });
app.MapPost(
    "/api/conversation/messages",
    async (
        string? workspace,
        ConversationSendRequest request,
        WorkspaceCatalogService catalog,
        IConversationControl conversationControl,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        try
        {
            var delivery = await conversationControl.QueueAsync(
                resolution.Entry!.WorkspaceRoot,
                request.ExpectedSessionId,
                request.Text,
                cancellationToken);
            return Results.Accepted(value: delivery);
        }
        catch (CodexTaskConflictException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "The Codex task binding changed.",
                detail: exception.Message);
        }
        catch (ArgumentException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status400BadRequest,
                title: "The conversation message is invalid.",
                detail: exception.Message);
        }
        catch (InvalidOperationException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "The conversation bridge is not ready.",
                detail: exception.Message);
        }
    });
app.MapPost(
    "/api/conversation/node-memos",
    async (
        string? workspace,
        NodeMemoRequest request,
        WorkspaceCatalogService catalog,
        IConversationControl conversationControl,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        try
        {
            var text = await conversationControl.RunNodeMemoAsync(
                resolution.Entry!.WorkspaceRoot,
                request.ExpectedSessionId,
                request.Text,
                cancellationToken);
            return Results.Ok(new NodeMemoResponse(text));
        }
        catch (CodexTaskConflictException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "The Codex task binding changed.",
                detail: exception.Message);
        }
        catch (ArgumentException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status400BadRequest,
                title: "The node question is invalid.",
                detail: exception.Message);
        }
        catch (InvalidOperationException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status502BadGateway,
                title: "The temporary Codex side chat failed.",
                detail: exception.Message);
        }
    });
app.MapGet(
    "/api/snapshot",
    async Task<IResult> (
        string? workspace,
        bool? revalidate,
        HttpContext context,
        WorkspaceCatalogService catalog,
        WorkspaceGraphMonitorRegistry registry,
        AgentTelemetryHostedService telemetry,
        WorkspaceToolCaptureDemand captureDemand,
        CancellationToken cancellationToken) =>
    {
        if (revalidate == true) context.Response.Headers.CacheControl = "no-store";
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null) return resolution.Error;

        var entry = resolution.Entry!;
        telemetry.Observe(entry.WorkspaceId);
        var session = revalidate == true
            ? await registry.GetRegisteredAsync(entry, cancellationToken)
            : await registry.GetOrCreateAsync(entry.WorkspaceRoot, cancellationToken);
        await captureDemand.RenewAsync(session.Monitor.WorkspaceRoot, cancellationToken);
        var update = await session.Monitor.GetCurrentAsync(cancellationToken);
        if (revalidate == true)
        {
            // A monitor restart can reuse a version. Hash its instance and version without disclosing the subscription identifier.
            var identity = FormattableString.Invariant($"{session.SubscriptionId}:{update.Version}");
            var validator = new EntityTagHeaderValue($"\"{Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identity)))}\"", isWeak: true);
            context.Response.GetTypedHeaders().ETag = validator;
            if (context.Request.GetTypedHeaders().IfNoneMatch.Any(candidate => candidate.Equals(EntityTagHeaderValue.Any)
                || candidate.Compare(validator, useStrongComparison: false)))
                return TypedResults.StatusCode(StatusCodes.Status304NotModified);
        }

        return TypedResults.Ok(update);
    });

app.MapGet(
    "/api/semantic-workspace",
    async (
        string? workspace,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        return resolution.Error
            ?? TypedResults.Ok(await semanticWorkspaces.GetAsync(
                resolution.Entry!.WorkspaceRoot,
                cancellationToken));
    });

app.MapPost(
    "/api/semantic-workspace/operations",
    async (
        string? workspace,
        SemanticWorkspaceBatch batch,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        return resolution.Error
            ?? TypedResults.Ok(await semanticWorkspaces.ApplyOperationsAsync(
                resolution.Entry!.WorkspaceRoot,
                batch,
                cancellationToken));
    });

app.MapPost(
    "/api/semantic-workspace/undo",
    async (
        string? workspace,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        return resolution.Error
            ?? TypedResults.Ok(await semanticWorkspaces.UndoAsync(
                resolution.Entry!.WorkspaceRoot,
                browserSemanticActor,
                cancellationToken));
    });

app.MapPost(
    "/api/semantic-workspace/redo",
    async (
        string? workspace,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        return resolution.Error
            ?? TypedResults.Ok(await semanticWorkspaces.RedoAsync(
                resolution.Entry!.WorkspaceRoot,
                browserSemanticActor,
                cancellationToken));
    });

app.MapGet(
    "/api/semantic-workspace/summary",
    async (
        string? workspace,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        var semanticWorkspace = await semanticWorkspaces.GetAsync(
            resolution.Entry!.WorkspaceRoot,
            cancellationToken);
        return TypedResults.Ok(SemanticWorkspaceReadModelService.GetWorkspaceSummary(semanticWorkspace));
    });

app.MapGet(
    "/api/semantic-workspace/diagrams/{diagramId}",
    async (
        string diagramId,
        string? workspace,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        var semanticWorkspace = await semanticWorkspaces.GetAsync(
            resolution.Entry!.WorkspaceRoot,
            cancellationToken);
        var diagram = SemanticWorkspaceReadModelService.FindDiagram(semanticWorkspace, diagramId);
        return diagram is null
            ? Results.NotFound()
            : TypedResults.Ok(diagram);
    });

app.MapGet(
    "/api/semantic-workspace/entities/{entityId}/context",
    async (
        string entityId,
        string? workspace,
        int? depth,
        int? maximumEntities,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        var acceptedDepth = depth ?? 1;
        var acceptedMaximum = maximumEntities
            ?? SemanticWorkspaceReadModelService.DefaultMaximumEntities;
        try
        {
            var semanticWorkspace = await semanticWorkspaces.GetAsync(
                resolution.Entry!.WorkspaceRoot,
                cancellationToken);
            var context = SemanticWorkspaceReadModelService.FindEntityContext(
                semanticWorkspace,
                entityId,
                acceptedDepth,
                acceptedMaximum);
            return context is null
                ? Results.NotFound()
                : TypedResults.Ok(context);
        }
        catch (ArgumentOutOfRangeException exception)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status400BadRequest,
                title: "The semantic context bounds are invalid.",
                detail: exception.Message);
        }
    });

app.MapGet(
    "/api/semantic-workspace/export",
    async (
        string? workspace,
        string? format,
        bool? includePresentation,
        WorkspaceCatalogService catalog,
        SemanticWorkspaceService semanticWorkspaces,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        var semanticWorkspace = await semanticWorkspaces.GetAsync(
            resolution.Entry!.WorkspaceRoot,
            cancellationToken);
        var acceptedIncludePresentation = includePresentation ?? false;
        if (string.IsNullOrWhiteSpace(format)
            || format.Equals("json", StringComparison.OrdinalIgnoreCase))
        {
            var json = SemanticWorkspaceExportService.ExportJson(
                semanticWorkspace,
                new SemanticWorkspaceExportOptions(acceptedIncludePresentation, WriteIndented: true));
            return TypedResults.Ok(new SemanticWorkspaceExportResponse(json));
        }

        if (format.Equals("markdown", StringComparison.OrdinalIgnoreCase)
            || format.Equals("md", StringComparison.OrdinalIgnoreCase))
        {
            return TypedResults.Ok(new SemanticWorkspaceExportResponse(
                SemanticWorkspaceExportService.ExportHumanReadable(semanticWorkspace)));
        }

        return Results.Problem(
            statusCode: StatusCodes.Status400BadRequest,
            title: "The semantic export format is unsupported.",
            detail: "Choose 'json' or 'markdown'.");
    });

app.MapGet(
    "/events",
    async (
        HttpContext context,
        string? workspace,
        WorkspaceCatalogService catalog,
        WorkspaceGraphMonitorRegistry registry,
        AgentTelemetryHostedService telemetry,
        WorkspaceToolCaptureDemand captureDemand,
        CancellationToken cancellationToken) =>
    {
        var resolution = await ResolveWorkspaceAsync(workspace, catalog, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        var entry = resolution.Entry!;
        var session = await registry.GetOrCreateAsync(entry.WorkspaceRoot, cancellationToken);
        await StreamArchitectureEventsAsync(context, session.Monitor, telemetry, captureDemand, entry.WorkspaceId, cancellationToken);
        return Results.Empty;
    });

app.MapFallbackToFile("index.html", browserFiles);

app.Run();

static async Task<WorkspaceResolution> ResolveWorkspaceAsync(
    string? workspaceId,
    WorkspaceCatalogService catalog,
    CancellationToken cancellationToken)
{
    if (string.IsNullOrWhiteSpace(workspaceId))
    {
        return new WorkspaceResolution(
            null,
            Results.Problem(
                statusCode: StatusCodes.Status400BadRequest,
                title: "A workspace selection is required.",
                detail: "Open a project from the CAVE workspace dashboard."));
    }

    var entry = await catalog.FindAsync(workspaceId, cancellationToken).ConfigureAwait(false);
    if (entry is null)
    {
        return new WorkspaceResolution(
            null,
            Results.Problem(
                statusCode: StatusCodes.Status404NotFound,
                title: "The workspace is not registered.",
                detail: "Return to the CAVE workspace dashboard and choose an available project."));
    }

    if (!Directory.Exists(entry.WorkspaceRoot))
    {
        return new WorkspaceResolution(
            null,
            Results.Problem(
                statusCode: StatusCodes.Status410Gone,
                title: "The workspace is unavailable.",
                detail: "The registered project directory no longer exists on this machine."));
    }

    return new WorkspaceResolution(entry, null);
}

static async Task StreamArchitectureEventsAsync(
    HttpContext context,
    WorkspaceGraphMonitor monitor,
    AgentTelemetryHostedService telemetry,
    WorkspaceToolCaptureDemand captureDemand,
    string workspaceId,
    CancellationToken cancellationToken)
{
    context.Response.ContentType = "text/event-stream";
    context.Response.Headers.CacheControl = "no-cache";
    context.Response.Headers.Append("X-Accel-Buffering", "no");

    var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);
    jsonOptions.Converters.Add(new JsonStringEnumConverter());
    var afterVersion = 0L;

    while (!cancellationToken.IsCancellationRequested)
    {
        telemetry.Observe(workspaceId);
        await captureDemand.RenewAsync(monitor.WorkspaceRoot, cancellationToken);
        var update = await monitor.WaitForUpdateAsync(
            afterVersion,
            TimeSpan.FromSeconds(20),
            cancellationToken);

        if (update.Version == afterVersion)
        {
            await context.Response.WriteAsync(": keep-alive\n\n", cancellationToken);
        }
        else
        {
            var payload = JsonSerializer.Serialize(update, jsonOptions);
            await context.Response.WriteAsync($"event: snapshot\ndata: {payload}\n\n", cancellationToken);
            afterVersion = update.Version;
        }

        await context.Response.Body.FlushAsync(cancellationToken);
    }
}

/// <summary>
/// Provides the host entry-point marker used by integration tests.
/// </summary>
public partial class Program;

internal sealed record WorkspaceResolution(
    WorkspaceCatalogEntry? Entry,
    IResult? Error);

internal sealed record ConversationSharingRequest(bool Enabled);

internal sealed record ConversationSendRequest(string ExpectedSessionId, string Text);

internal sealed record NodeMemoRequest(string ExpectedSessionId, string Text);

internal sealed record NodeMemoResponse(string Text);

internal sealed record SemanticWorkspaceExportResponse(string Text);
