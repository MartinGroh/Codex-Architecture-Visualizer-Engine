using System.IO.Compression;
using System.Text.Json;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Net.Http.Headers;
using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Workspaces;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.FileProviders;

namespace Cave.Tests;

/// <summary>
/// Verifies the composed ASP.NET Core host surface.
/// </summary>
/// <param name="factory">The in-memory CAVE host factory.</param>
public sealed class HostSnapshotTests(WebApplicationFactory<Program> factory)
    : IClassFixture<WebApplicationFactory<Program>>, IDisposable
{
    private readonly List<WebApplicationFactory<Program>> _ownedFactories = [];
    private readonly string _workspaceRoot = CreateWorkspaceRoot();
    private readonly string _catalogRoot = Path.Combine(
        Path.GetTempPath(),
        "cave-host-tests",
        Guid.NewGuid().ToString("N"));

    /// <summary>
    /// Verifies that the health endpoint reports a healthy host.
    /// </summary>
    [Fact]
    public async Task HealthEndpointIsHealthy()
    {
        using var client = CreateSampleFactory().CreateClient();

        using var response = await client.GetAsync("/health", CancellationToken.None);

        response.EnsureSuccessStatusCode();
    }

    /// <summary>
    /// Verifies that the browser shell negotiates gzip on HTTP while identity and conditional requests remain valid.
    /// </summary>
    [Theory]
    [InlineData("/")]
    [InlineData("/activity?view=follow")]
    public async Task BrowserIndexSupportsGzipAndConditionalRequests(string path)
    {
        var webRoot = Path.Combine(_workspaceRoot, "test-wwwroot");
        Directory.CreateDirectory(webRoot);
        var html = "<!doctype html><body>" + new string('x', 16_384) + "</body>";
        await File.WriteAllTextAsync(Path.Combine(webRoot, "index.html"), html, CancellationToken.None);
        using var testFiles = new PhysicalFileProvider(webRoot);
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder => builder.ConfigureServices((context, _) =>
            context.HostingEnvironment.WebRootFileProvider = testFiles));
        using var client = customizedFactory.CreateClient();

        using var identity = await client.GetAsync(path, CancellationToken.None);
        identity.EnsureSuccessStatusCode();
        Assert.Empty(identity.Content.Headers.ContentEncoding);
        Assert.Contains("Accept-Encoding", identity.Headers.Vary);
        Assert.Equal(html, await identity.Content.ReadAsStringAsync(CancellationToken.None));

        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.AcceptEncoding.ParseAdd("gzip");
        using var compressed = await client.SendAsync(request, CancellationToken.None);
        compressed.EnsureSuccessStatusCode();
        Assert.Equal("gzip", Assert.Single(compressed.Content.Headers.ContentEncoding));
        Assert.Contains("Accept-Encoding", compressed.Headers.Vary);
        Assert.NotNull(compressed.Headers.ETag);
        var wireBytes = await compressed.Content.ReadAsByteArrayAsync(CancellationToken.None);
        Assert.True(wireBytes.Length < html.Length);
        using var gzip = new GZipStream(new MemoryStream(wireBytes), CompressionMode.Decompress);
        using var decoded = new StreamReader(gzip);
        Assert.Equal(html, await decoded.ReadToEndAsync(CancellationToken.None));

        using var cachedRequest = new HttpRequestMessage(HttpMethod.Get, path);
        cachedRequest.Headers.AcceptEncoding.ParseAdd("gzip");
        cachedRequest.Headers.IfNoneMatch.Add(compressed.Headers.ETag);
        using var cached = await client.SendAsync(cachedRequest, CancellationToken.None);
        Assert.Equal(System.Net.HttpStatusCode.NotModified, cached.StatusCode);
        Assert.Contains("Accept-Encoding", cached.Headers.Vary);

        using var apiRequest = new HttpRequestMessage(HttpMethod.Get, "/api/runtime");
        apiRequest.Headers.AcceptEncoding.ParseAdd("gzip");
        using var api = await client.SendAsync(apiRequest, CancellationToken.None);
        api.EnsureSuccessStatusCode();
        Assert.Empty(api.Content.Headers.ContentEncoding);
    }

    /// <summary>
    /// Verifies that MCP launchers can reject stale or incompatible machine viewers.
    /// </summary>
    [Fact]
    public async Task RuntimeEndpointPublishesViewerCompatibility()
    {
        using var client = CreateSampleFactory().CreateClient();

        using var response = await client.GetAsync("/api/runtime?viewerProtocolVersion=3", CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));

        Assert.Equal(
            Cave.Application.CaveRuntimeContract.ViewerProtocolVersion,
            payload.RootElement.GetProperty("viewerProtocolVersion").GetInt32());
    }

    /// <summary>
    /// Verifies old task-owned supervisors reuse the retained protocol-2 surface after an update.
    /// </summary>
    [Theory]
    [InlineData("/api/runtime")]
    [InlineData("/api/runtime?viewerProtocolVersion=2")]
    public async Task RuntimeEndpointPreservesLegacySupervisors(string requestPath)
    {
        using var client = CreateSampleFactory().CreateClient();
        using var response = await client.GetAsync(requestPath, CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));
        Assert.Equal(2, payload.RootElement.GetProperty("viewerProtocolVersion").GetInt32());
        Assert.Equal(3, payload.RootElement.GetProperty("latestViewerProtocolVersion").GetInt32());
        Assert.False(payload.RootElement.TryGetProperty("activity", out _));
    }

    /// <summary>CPU samples are uncached counters for the host process only.</summary>
    [Fact]
    public async Task CpuEndpointPublishesLocalProcessCounters()
    {
        using var client = CreateSampleFactory().CreateClient();
        const string runtime = "/api/runtime?viewerProtocolVersion=3&activity=true";
        using var firstResponse = await client.GetAsync("/api/runtime/cpu", CancellationToken.None);
        using var secondResponse = await client.GetAsync("/api/runtime/cpu", CancellationToken.None);
        firstResponse.EnsureSuccessStatusCode();
        secondResponse.EnsureSuccessStatusCode();
        using var first = JsonDocument.Parse(await firstResponse.Content.ReadAsStreamAsync(CancellationToken.None));
        using var second = JsonDocument.Parse(await secondResponse.Content.ReadAsStreamAsync(CancellationToken.None));

        using var state = await client.GetFromJsonAsync<JsonDocument>(runtime, CancellationToken.None);
        Assert.Equal("Hibernating", state!.RootElement.GetProperty("activity").GetProperty("mode").GetString());
        Assert.True(firstResponse.Headers.CacheControl?.NoStore);
        Assert.Equal(Environment.ProcessId, second.RootElement.GetProperty("processId").GetInt32());
        Assert.Equal(Environment.ProcessorCount, second.RootElement.GetProperty("logicalProcessorCount").GetInt32());
        Assert.Equal(first.RootElement.GetProperty("startedAtUtc").GetDateTime(), second.RootElement.GetProperty("startedAtUtc").GetDateTime());
        Assert.InRange(first.RootElement.GetProperty("elapsedMs").GetDouble(), 0, second.RootElement.GetProperty("elapsedMs").GetDouble());
        Assert.InRange(first.RootElement.GetProperty("cpuTimeMs").GetDouble(), 0, second.RootElement.GetProperty("cpuTimeMs").GetDouble());
    }

    /// <summary>Runtime diagnostics inspect the current demand without activating the graph or native collection.</summary>
    [Fact]
    public async Task RuntimeDemandIsDormantUntilScopedViewerRequest()
    {
        using var client = CreateSampleFactory().CreateClient();
        const string runtime = "/api/runtime?viewerProtocolVersion=3&activity=true";
        using var first = await client.GetAsync(runtime, CancellationToken.None);
        first.EnsureSuccessStatusCode();
        Assert.True(first.Headers.CacheControl?.NoStore);
        using var sleeping = await first.Content.ReadFromJsonAsync<JsonDocument>(CancellationToken.None);
        var sleepingActivity = sleeping!.RootElement.GetProperty("activity");
        Assert.Equal("Hibernating", sleepingActivity.GetProperty("mode").GetString());
        Assert.Equal(0, sleepingActivity.GetProperty("workspaceDemandCount").GetInt32());

        var workspace = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        using var flow = await client.GetAsync($"/api/agent-flow?workspace={workspace}&preserveActiveAncestry=true", CancellationToken.None);
        flow.EnsureSuccessStatusCode();
        using var visible = await client.GetFromJsonAsync<JsonDocument>(runtime, CancellationToken.None);
        var activity = visible!.RootElement.GetProperty("activity");
        Assert.Equal("ServingViewer", activity.GetProperty("mode").GetString());
        Assert.Equal(1, activity.GetProperty("workspaceDemandCount").GetInt32());
        Assert.False(activity.GetProperty("machineDemand").GetBoolean());
        Assert.False(activity.GetProperty("processingReply").GetBoolean());
    }

    /// <summary>Only a scoped live viewer publishes a bounded lease for future tool events.</summary>
    [Fact]
    public async Task BrowserToolCaptureDemandIsScopedAndCoalesced()
    {
        var host = CreateSampleFactory();
        using var client = host.CreateClient();
        var sibling = Path.Combine(_workspaceRoot, "sibling");
        Directory.CreateDirectory(Path.Combine(sibling, ".codegraph"));
        await File.WriteAllTextAsync(Path.Combine(sibling, ".codegraph", "codegraph.db"), "", CancellationToken.None);
        await host.Services.GetRequiredService<IWorkspaceCatalogStore>().RegisterAsync(sibling, CancellationToken.None);
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        const string file = ".cave/activity/viewer-demand.json";
        var leasePath = Path.Combine(_workspaceRoot, file);
        using (var health = await client.GetAsync("/health", CancellationToken.None)) health.EnsureSuccessStatusCode();
        using (var overview = await client.GetAsync("/api/workspaces?collectTelemetry=true", CancellationToken.None)) overview.EnsureSuccessStatusCode();
        using (var device = await client.GetAsync($"/api/agent-flow?workspace={workspaceId}", CancellationToken.None)) device.EnsureSuccessStatusCode();
        Assert.False(File.Exists(leasePath));
        Assert.False(File.Exists(Path.Combine(sibling, file)));

        var route = $"/api/agent-flow?workspace={workspaceId}&preserveActiveAncestry=true";
        using (var follow = await client.GetAsync(route, CancellationToken.None)) follow.EnsureSuccessStatusCode();
        var lease = await File.ReadAllTextAsync(leasePath, CancellationToken.None);
        using var fields = JsonDocument.Parse(lease);
        var issue = fields.RootElement.GetProperty("issuedAtUtc").GetDateTimeOffset();
        var expiry = fields.RootElement.GetProperty("expiresAtUtc").GetDateTimeOffset();
        Assert.Equal(1, fields.RootElement.GetProperty("schemaVersion").GetInt32());
        Assert.Equal(TimeSpan.FromSeconds(35), expiry - issue);
        using (var repeat = await client.GetAsync(route, CancellationToken.None)) repeat.EnsureSuccessStatusCode();
        Assert.Equal(lease, await File.ReadAllTextAsync(leasePath, CancellationToken.None));
        Assert.False(File.Exists(Path.Combine(sibling, file)));
        Assert.False(Directory.Exists(Path.Combine(_workspaceRoot, ".cave", "activity", "inbox")));
    }

    /// <summary>Snapshot reads and subscriptions publish detail demand for their own workspace.</summary>
    [Fact]
    public async Task BrowserGraphReadsPublishToolCaptureDemandForTheirWorkspace()
    {
        using var host = CreateSampleFactory();
        using var client = host.CreateClient();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = deadline.Token;
        var sibling = Path.Combine(_workspaceRoot, "stream");
        Directory.CreateDirectory(Path.Combine(sibling, ".codegraph"));
        await File.WriteAllTextAsync(Path.Combine(sibling, ".codegraph", "codegraph.db"), "", token);
        var streamEntry = await host.Services.GetRequiredService<IWorkspaceCatalogStore>().RegisterAsync(sibling, token);
        var snapshotId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        const string marker = ".cave/activity/viewer-demand.json";

        using var snapshot = await client.GetAsync($"/api/snapshot?workspace={snapshotId}&revalidate=true", token);
        snapshot.EnsureSuccessStatusCode();
        Assert.True(File.Exists(Path.Combine(_workspaceRoot, marker)));
        Assert.False(File.Exists(Path.Combine(sibling, marker)));

        using var events = await client.GetAsync($"/events?workspace={streamEntry.WorkspaceId}", HttpCompletionOption.ResponseHeadersRead, token);
        events.EnsureSuccessStatusCode();
        Assert.Equal("text/event-stream", events.Content.Headers.ContentType?.MediaType);
        Assert.True(File.Exists(Path.Combine(sibling, marker)));
    }

    /// <summary>
    /// Verifies unsupported protocols fail explicitly without claiming compatibility.
    /// </summary>
    [Theory]
    [InlineData(1)]
    [InlineData(4)]
    public async Task RuntimeEndpointRejectsUnsupportedProtocol(int requestedProtocol)
    {
        using var client = CreateSampleFactory().CreateClient();
        using var response = await client.GetAsync($"/api/runtime?viewerProtocolVersion={requestedProtocol}", CancellationToken.None);
        Assert.Equal(System.Net.HttpStatusCode.BadRequest, response.StatusCode);
    }

    /// <summary>
    /// Verifies that the read-only information endpoint exposes usage through the application port.
    /// </summary>
    [Fact]
    public async Task InfoEndpointPublishesCodexUsage()
    {
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder =>
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<ICodexUsageProvider>();
                services.AddSingleton<ICodexUsageProvider>(new StubUsageProvider());
            }));
        using var client = customizedFactory.CreateClient();

        using var response = await client.GetAsync("/api/info", CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));

        Assert.Equal("Ready", payload.RootElement.GetProperty("usage").GetProperty("status").GetString());
        Assert.Equal(
            1234,
            payload.RootElement.GetProperty("usage").GetProperty("summary").GetProperty("lifetimeTokens").GetInt64());
    }

    /// <summary>
    /// Verifies that the trusted-network browser can opt a selected workspace into conversation sharing.
    /// </summary>
    [Fact]
    public async Task ConversationSharingEndpointControlsSelectedWorkspace()
    {
        using var client = CreateSampleFactory().CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);

        using var infoPost = await client.PostAsync("/api/info", content: null, CancellationToken.None);
        using var conversationPost = await client.PostAsJsonAsync(
            $"/api/conversation/sharing?workspace={workspaceId}",
            new { enabled = true },
            CancellationToken.None);

        Assert.False(infoPost.IsSuccessStatusCode);
        Assert.Equal(System.Net.HttpStatusCode.NoContent, conversationPost.StatusCode);

        var conversation = await new Cave.Infrastructure.Conversation.FileConversationStore()
            .ReadAsync(_workspaceRoot, CancellationToken.None);
        Assert.True(conversation.SharingEnabled);
    }

    /// <summary>
    /// Verifies that browser chat preserves the workspace and exact Codex task identity at the HTTP boundary.
    /// </summary>
    [Fact]
    public async Task ConversationMessageEndpointQueuesAgainstExactTask()
    {
        var control = new StubConversationControl();
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder =>
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IConversationControl>();
                services.AddSingleton<IConversationControl>(control);
            }));
        using var client = customizedFactory.CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);

        using var response = await client.PostAsJsonAsync(
            $"/api/conversation/messages?workspace={workspaceId}",
            new { expectedSessionId = "session-exact", text = "Continue from the browser" },
            CancellationToken.None);

        Assert.Equal(System.Net.HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal(Path.GetFullPath(_workspaceRoot), control.WorkspaceRoot);
        Assert.Equal("session-exact", control.ExpectedSessionId);
        Assert.Equal("Continue from the browser", control.Text);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));
        Assert.Equal("Queued", payload.RootElement.GetProperty("state").GetString());
    }

    /// <summary>Opaque chat replies resolve only observed main tasks on the selected workspace.</summary>
    [Fact]
    public async Task AgentChatReplyEndpointResolvesOnlyTheSelectedObservedTask()
    {
        const string firstChat = "first-chat";
        const string secondChat = "second-chat";
        var journal = Path.Combine(_workspaceRoot, ".cave", "activity", "inbox");
        Directory.CreateDirectory(journal);
        foreach (var (id, offset) in new[] { (firstChat, -2), (secondChat, -1) })
        {
            var occurredAtUtc = DateTimeOffset.UtcNow.AddSeconds(offset);
            await File.WriteAllTextAsync(Path.Combine(journal, $"{occurredAtUtc:yyyyMMddHHmmssfffffff}-{id}.json"),
                JsonSerializer.Serialize(new
                {
                    schemaVersion = 1,
                    eventId = id,
                    kind = "UserPromptSubmit",
                    sessionId = id,
                    turnId = "turn",
                    occurredAtUtc,
                    paths = Array.Empty<string>(),
                }));
        }

        var control = new StubConversationControl(firstChat);
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder =>
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IConversationControl>();
                services.AddSingleton<IConversationControl>(control);
            }));
        using var client = customizedFactory.CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        var endpoint = $"/api/agent-chat/messages?workspace={workspaceId}&task=";
        await customizedFactory.Services.GetRequiredService<IConversationStore>()
            .SetSharingAsync(_workspaceRoot, true, CancellationToken.None);

        using var missing = await client.PostAsJsonAsync(endpoint + AgentDisplayNames.PublicId("session:unobserved"),
            new { text = "Do not send" });
        Assert.Equal(System.Net.HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Null(control.ExpectedSessionId);
        using var response = await client.PostAsJsonAsync(endpoint + AgentDisplayNames.PublicId("session:" + firstChat),
            new { text = "Reply to the first chat" });
        Assert.Equal(System.Net.HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal(firstChat, control.ExpectedSessionId);
        Assert.Equal("Reply to the first chat", control.Text);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync());
        Assert.False(payload.RootElement.TryGetProperty("sessionId", out _));
    }

    /// <summary>A compose validator rechecks the current exact response before omitting its body.</summary>
    [Fact]
    public async Task AgentChatValidatorChecksReplyEligibilityPublicationAndSharing()
    {
        const string firstChat = "first-chat";
        const string secondChat = "second-chat";
        var control = new StubConversationControl(firstChat);
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder =>
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IConversationControl>();
                services.AddSingleton<IConversationControl>(control);
                services.RemoveAll<ICodexAgentChatSource>();
                services.AddSingleton<ICodexAgentChatSource, UnavailableNativeChatSource>();
            }));
        using var client = customizedFactory.CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        string ChatUrl(string session) => $"/api/agent-chat?workspace={workspaceId}&task={AgentDisplayNames.PublicId($"session:{session}")}";
        var store = customizedFactory.Services.GetRequiredService<IConversationStore>();
        await store.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);

        var inbox = Path.Combine(_workspaceRoot, ".cave", "activity", "inbox");
        Directory.CreateDirectory(inbox);
        var occurredAtUtc = DateTimeOffset.UtcNow;
        foreach (var session in new[] { firstChat, secondChat })
        {
            await File.WriteAllTextAsync(Path.Combine(inbox, $"{occurredAtUtc:yyyyMMddHHmmssfffffff}-{session}.json"),
                JsonSerializer.Serialize(new { schemaVersion = 1, eventId = session, kind = "UserPromptSubmit",
                    sessionId = session, turnId = "turn", occurredAtUtc, paths = Array.Empty<string>() }));
        }

        Task Publish(string id, string text) => store.UpsertAsync(_workspaceRoot,
            new ConversationMessage(id, firstChat, "turn", null, null, false, ConversationRole.Assistant,
                ConversationMessageKind.Final, text, false, false, DateTimeOffset.UtcNow), CancellationToken.None);
        await Publish("first", "Initial published reply");

        async Task<HttpResponseMessage> Check(string session, EntityTagHeaderValue tag, string query = "&compose=true")
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, ChatUrl(session) + query);
            request.Headers.IfNoneMatch.Add(tag);
            return await client.SendAsync(request);
        }

        using var first = await client.GetAsync(ChatUrl(firstChat) + "&compose=true");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.True(first.Headers.CacheControl?.NoStore);
        Assert.NotNull(first.Headers.ETag);
        Assert.Contains("Initial published reply", await first.Content.ReadAsStringAsync());
        var ownerChecks = control.OwnerChecks;
        using var same = await Check(firstChat, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.NotModified, same.StatusCode);
        Assert.Equal(first.Headers.ETag, same.Headers.ETag);
        Assert.True(same.Headers.CacheControl?.NoStore);
        Assert.Empty(await same.Content.ReadAsByteArrayAsync());
        Assert.Equal(ownerChecks + 1, control.OwnerChecks);

        using var sibling = await Check(secondChat, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, sibling.StatusCode);
        Assert.NotEqual(first.Headers.ETag, sibling.Headers.ETag);
        Assert.DoesNotContain("Initial published reply", await sibling.Content.ReadAsStringAsync());
        using var missing = await Check("unobserved", first.Headers.ETag);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        using var embedded = await Check(firstChat, first.Headers.ETag, query: "");
        Assert.Equal(HttpStatusCode.OK, embedded.StatusCode);
        Assert.Null(embedded.Headers.ETag);

        const string revalidate = "&revalidate=true";
        var composeChecks = control.OwnerChecks;
        using var wall = await Check(firstChat, first.Headers.ETag, revalidate);
        Assert.Equal(HttpStatusCode.OK, wall.StatusCode);
        Assert.NotNull(wall.Headers.ETag);
        Assert.NotEqual(first.Headers.ETag, wall.Headers.ETag);
        Assert.Equal(await embedded.Content.ReadAsByteArrayAsync(), await wall.Content.ReadAsByteArrayAsync());
        using var unchangedWall = await Check(firstChat, wall.Headers.ETag, revalidate);
        Assert.Equal(HttpStatusCode.NotModified, unchangedWall.StatusCode);
        Assert.Equal(wall.Headers.ETag, unchangedWall.Headers.ETag);
        Assert.True(unchangedWall.Headers.CacheControl?.NoStore);
        Assert.Empty(await unchangedWall.Content.ReadAsByteArrayAsync());
        Assert.Equal(composeChecks, control.OwnerChecks);

        control.OwnedSessionId = null;
        using var ownerGone = await Check(firstChat, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, ownerGone.StatusCode);
        Assert.NotNull(ownerGone.Headers.ETag);
        Assert.NotEqual(first.Headers.ETag, ownerGone.Headers.ETag);
        using (var payload = JsonDocument.Parse(await ownerGone.Content.ReadAsStringAsync()))
            Assert.False(payload.RootElement.GetProperty("replies").GetProperty("canQueue").GetBoolean());

        await Publish("second", "Changed published reply");
        using var changed = await Check(firstChat, ownerGone.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        Assert.NotNull(changed.Headers.ETag);
        Assert.Contains("Changed published reply", await changed.Content.ReadAsStringAsync());
        using var changedWall = await Check(firstChat, wall.Headers.ETag, revalidate);
        Assert.Equal(HttpStatusCode.OK, changedWall.StatusCode);
        Assert.NotNull(changedWall.Headers.ETag);
        Assert.NotEqual(wall.Headers.ETag, changedWall.Headers.ETag);
        Assert.Contains("Changed published reply", await changedWall.Content.ReadAsStringAsync());
        await store.SetSharingAsync(_workspaceRoot, false, CancellationToken.None);
        using var revoked = await Check(firstChat, changed.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
        Assert.Null(revoked.Headers.ETag);
        Assert.True(revoked.Headers.CacheControl?.NoStore);
        using (var payload = JsonDocument.Parse(await revoked.Content.ReadAsStringAsync()))
        {
            Assert.Equal("Private", payload.RootElement.GetProperty("sharing").GetString());
            Assert.Equal(0, payload.RootElement.GetProperty("agents").GetArrayLength());
        }
        using var revokedWall = await Check(firstChat, changedWall.Headers.ETag, revalidate);
        Assert.Equal(HttpStatusCode.OK, revokedWall.StatusCode);
        Assert.Null(revokedWall.Headers.ETag);
        Assert.True(revokedWall.Headers.CacheControl?.NoStore);
        Assert.DoesNotContain("Changed published reply", await revokedWall.Content.ReadAsStringAsync());
        await store.SetSharingAsync(_workspaceRoot, true, CancellationToken.None);
        using var renewed = await Check(firstChat, changed.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, renewed.StatusCode);
        Assert.NotEqual(changed.Headers.ETag, renewed.Headers.ETag);
        Assert.DoesNotContain("Changed published reply", await renewed.Content.ReadAsStringAsync());
        using var renewedWall = await Check(firstChat, changedWall.Headers.ETag, revalidate);
        Assert.Equal(HttpStatusCode.OK, renewedWall.StatusCode);
        Assert.NotEqual(changedWall.Headers.ETag, renewedWall.Headers.ETag);
    }

    /// <summary>
    /// Verifies that a node question preserves workspace and task identity and returns only its modal answer.
    /// </summary>
    [Fact]
    public async Task NodeMemoEndpointRunsTemporarySideChatAgainstExactTask()
    {
        var control = new StubConversationControl();
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder =>
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IConversationControl>();
                services.AddSingleton<IConversationControl>(control);
            }));
        using var client = customizedFactory.CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);

        using var response = await client.PostAsJsonAsync(
            $"/api/conversation/node-memos?workspace={workspaceId}",
            new { expectedSessionId = "session-exact", text = "Explain Cave.Application" },
            CancellationToken.None);

        response.EnsureSuccessStatusCode();
        Assert.Equal(Path.GetFullPath(_workspaceRoot), control.WorkspaceRoot);
        Assert.Equal("session-exact", control.ExpectedSessionId);
        Assert.Equal("Explain Cave.Application", control.Text);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));
        Assert.Equal("Temporary memo answer.", payload.RootElement.GetProperty("text").GetString());
    }

    /// <summary>
    /// Verifies that the standalone root can discover the configured project through the machine catalog.
    /// </summary>
    [Fact]
    public async Task WorkspaceEndpointListsConfiguredProject()
    {
        using var client = CreateSampleFactory().CreateClient();

        using var response = await client.GetAsync("/api/workspaces", CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));
        var workspace = Assert.Single(payload.RootElement.GetProperty("workspaces").EnumerateArray());

        Assert.Equal(Environment.MachineName, payload.RootElement.GetProperty("hostName").GetString());
        Assert.Equal(
            MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot),
            workspace.GetProperty("workspaceId").GetString());
        Assert.True(workspace.GetProperty("isAvailable").GetBoolean());
    }

    /// <summary>
    /// Verifies recent activity returns hook metadata and declared evidence without journal payloads.
    /// </summary>
    [Fact]
    public async Task RecentActivityEndpointPublishesSafeHookEventAndWorkspaceBinding()
    {
        var occurredAtUtc = DateTimeOffset.UtcNow;
        var activityDirectory = Cave.Infrastructure.Activity.FileAgentActivityStore.GetActivityDirectory(_workspaceRoot);
        Directory.CreateDirectory(activityDirectory);
        var fileTimestamp = occurredAtUtc.UtcDateTime.ToString("yyyyMMddHHmmssffffff", CultureInfo.InvariantCulture);
        var journalEvent = new
        {
            schemaVersion = 1,
            eventId = "recent-event-1",
            kind = "PreToolUse",
            occurredAtUtc,
            sessionId = "session-1",
            turnId = "turn-1",
            agentId = "agent-1",
            agentType = "implementation",
            isSubagent = false,
            toolName = "apply_patch",
            phase = "Editing",
            summary = "private prompt text must not be returned",
            paths = new[] { "private/file/path.cs" },
        };
        await File.WriteAllTextAsync(
            Path.Combine(activityDirectory, $"{fileTimestamp}-recent-event-1.json"),
            JsonSerializer.Serialize(journalEvent));
        await new Cave.Infrastructure.Activity.FileAgentActivityStore(TimeProvider.System).AppendScopeAsync(
            _workspaceRoot,
            new AgentScopeDeclaration(
                "agent-declared",
                "implementation",
                IsSubagent: false,
                AgentWorkState.Active,
                "another private prompt must not be returned",
                [],
                [],
                [],
                []),
            CancellationToken.None);

        using var client = CreateSampleFactory().CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        using var response = await client.GetAsync(
            $"/api/recent-activity?minutes=15&workspace={workspaceId}",
            CancellationToken.None);

        response.EnsureSuccessStatusCode();
        var responseText = await response.Content.ReadAsStringAsync(CancellationToken.None);
        using var payload = JsonDocument.Parse(responseText);
        var root = payload.RootElement;
        var workspace = Assert.Single(root.GetProperty("registeredWorkspaces").EnumerateArray());
        var activityEvents = root.GetProperty("events").EnumerateArray().ToArray();
        Assert.Equal(2, activityEvents.Length);
        var activityEvent = activityEvents.Single(item => item.GetProperty("eventId").GetString() == "recent-event-1");
        var declaredEvent = activityEvents.Single(item => item.GetProperty("action").GetString() == "Scope declared");

        Assert.Equal(1, root.GetProperty("schemaVersion").GetInt32());
        Assert.Equal("workspace", root.GetProperty("scope").GetProperty("kind").GetString());
        Assert.Equal(workspaceId, workspace.GetProperty("workspaceId").GetString());
        Assert.Equal(_workspaceRoot, workspace.GetProperty("rootPath").GetString());
        Assert.Equal("recent-event-1", activityEvent.GetProperty("eventId").GetString());
        Assert.Equal("Started apply_patch", activityEvent.GetProperty("action").GetString());
        Assert.Equal("Editing", activityEvent.GetProperty("phase").GetString());
        Assert.Equal("observed", activityEvent.GetProperty("evidence").GetString());
        Assert.Equal(workspaceId,
            Assert.Single(activityEvent.GetProperty("memberships").EnumerateArray())
                .GetProperty("workspaceId").GetString());
        Assert.Equal("declared", declaredEvent.GetProperty("evidence").GetString());
        Assert.DoesNotContain("private prompt text", responseText, StringComparison.Ordinal);
        Assert.DoesNotContain("another private prompt", responseText, StringComparison.Ordinal);
        Assert.DoesNotContain("private/file/path.cs", responseText, StringComparison.Ordinal);
        Assert.False(activityEvent.TryGetProperty("summary", out _));
    }

    /// <summary>
    /// Verifies the VPN-oriented read-only catalog no longer issues an authentication challenge.
    /// </summary>
    [Fact]
    public async Task WorkspaceEndpointDoesNotRequireLanToken()
    {
        using var client = CreateSampleFactory().CreateClient();

        using var response = await client.GetAsync("/api/workspaces", CancellationToken.None);

        response.EnsureSuccessStatusCode();
        Assert.False(response.Headers.Contains("WWW-Authenticate"));
    }

    /// <summary>
    /// Verifies that a published machine host does not treat an installation ancestor as a project.
    /// </summary>
    [Fact]
    public async Task WorkspaceEndpointDoesNotInferAProjectFromHostLocation()
    {
        using var customizedFactory = factory.WithWebHostBuilder(builder => builder
            .UseSetting("Cave:SemanticProvider", "Sample")
            .UseSetting("Cave:WorkspaceCatalogRoot", Path.Combine(_catalogRoot, "unscoped")));
        using var client = customizedFactory.CreateClient();

        using var response = await client.GetAsync("/api/workspaces", CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));

        Assert.Empty(payload.RootElement.GetProperty("workspaces").EnumerateArray());
    }

    /// <summary>
    /// Verifies that browser graph requests cannot silently select an arbitrary default workspace.
    /// </summary>
    [Fact]
    public async Task SnapshotEndpointRequiresWorkspaceSelection()
    {
        using var client = CreateSampleFactory().CreateClient();

        using var response = await client.GetAsync("/api/snapshot", CancellationToken.None);

        Assert.Equal(System.Net.HttpStatusCode.BadRequest, response.StatusCode);
    }

    /// <summary>
    /// Verifies that browser snapshot validators belong to the exact monitor and never record a workspace open.
    /// </summary>
    [Fact]
    public async Task BrowserSnapshotRevalidationUsesMonitorIdentityWithoutRefreshingRegistration()
    {
        var host = CreateSampleFactory();
        using var client = host.CreateClient();
        var siblingRoot = Path.Combine(_workspaceRoot, "sibling");
        Directory.CreateDirectory(Path.Combine(siblingRoot, ".codegraph"));
        await File.WriteAllTextAsync(Path.Combine(siblingRoot, ".codegraph", "codegraph.db"), "", CancellationToken.None);
        var store = host.Services.GetRequiredService<IWorkspaceCatalogStore>();
        var siblingEntry = await store.RegisterAsync(siblingRoot, CancellationToken.None);
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        var recordPath = Path.Combine(_catalogRoot, $"{workspaceId}.json");
        var record = await File.ReadAllTextAsync(recordPath, CancellationToken.None);
        var lastWriteUtc = File.GetLastWriteTimeUtc(recordPath);

        async Task<HttpResponseMessage> Read(HttpClient caller, string workspace, EntityTagHeaderValue? validator = null,
            bool revalidate = true)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get,
                $"/api/snapshot?workspace={workspace}" + (revalidate ? "&revalidate=true" : ""));
            if (validator is not null) request.Headers.IfNoneMatch.Add(validator);
            return await caller.SendAsync(request, CancellationToken.None);
        }

        using var first = await Read(client, workspaceId);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.True(first.Headers.CacheControl?.NoStore);
        Assert.NotNull(first.Headers.ETag);
        using var unchanged = await Read(client, workspaceId, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.NotModified, unchanged.StatusCode);
        Assert.True(unchanged.Headers.CacheControl?.NoStore);
        Assert.Equal(first.Headers.ETag, unchanged.Headers.ETag);
        Assert.Empty(await unchanged.Content.ReadAsByteArrayAsync(CancellationToken.None));
        Assert.Equal(record, await File.ReadAllTextAsync(recordPath, CancellationToken.None));
        Assert.Equal(lastWriteUtc, File.GetLastWriteTimeUtc(recordPath));

        using var sibling = await Read(client, siblingEntry.WorkspaceId, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, sibling.StatusCode);
        Assert.NotEqual(first.Headers.ETag, sibling.Headers.ETag);
        using var unknown = await Read(client, "unregistered", first.Headers.ETag);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.True(unknown.Headers.CacheControl?.NoStore);
        Assert.Null(unknown.Headers.ETag);

        using var restarted = CreateSampleFactory().CreateClient();
        using var afterRestart = await Read(restarted, workspaceId, first.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, afterRestart.StatusCode);
        Assert.NotEqual(first.Headers.ETag, afterRestart.Headers.ETag);
        using var initialBody = JsonDocument.Parse(await first.Content.ReadAsStreamAsync(CancellationToken.None));
        using var restartedBody = JsonDocument.Parse(await afterRestart.Content.ReadAsStreamAsync(CancellationToken.None));
        Assert.Equal(initialBody.RootElement.GetProperty("version").GetInt64(),
            restartedBody.RootElement.GetProperty("version").GetInt64());

        using var normalOpen = await Read(client, workspaceId, first.Headers.ETag, revalidate: false);
        Assert.Equal(HttpStatusCode.OK, normalOpen.StatusCode);
        Assert.Null(normalOpen.Headers.ETag);
    }

    /// <summary>
    /// Verifies that a Git evidence failure leaves the architecture and activity HTTP snapshot available.
    /// </summary>
    [Fact]
    public async Task SnapshotEndpointPreservesArchitectureWhenGitIsUnavailable()
    {
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder => builder
            .ConfigureTestServices(services =>
            {
                services.RemoveAll<IGitDeltaProvider>();
                services.AddSingleton<IGitDeltaProvider>(new UnavailableGitDeltaProvider());
            }));
        using var client = customizedFactory.CreateClient();
        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);

        using var response = await client.GetAsync(
            $"/api/snapshot?workspace={workspaceId}", CancellationToken.None);

        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));
        var snapshot = payload.RootElement.GetProperty("snapshot");
        Assert.NotEmpty(snapshot.GetProperty("graph").GetProperty("nodes").EnumerateArray());
        Assert.Equal("Unavailable", snapshot.GetProperty("git").GetProperty("status").GetString());
        Assert.Contains("preview-update.log", snapshot.GetProperty("git").GetProperty("error").GetString());
        Assert.Equal("Unobserved", snapshot.GetProperty("activity").GetProperty("sourceStatus").GetString());
    }

    /// <summary>
    /// Verifies that the acceptance snapshot is explicit about its non-live sample source.
    /// </summary>
    [Fact]
    public async Task SnapshotEndpointLabelsSampleEvidence()
    {
        // CONSTRAINT: GitHub pull-request checkouts are detached and have no upstream.
        // This host-composition test explicitly compares with HEAD; production still requires its configured baseline.
        using var customizedFactory = CreateSampleFactory().WithWebHostBuilder(builder => builder
            .ConfigureTestServices(services =>
            {
                services.RemoveAll<GitBaselineRequest>();
                services.AddSingleton(new GitBaselineRequest(GitBaselineKind.Head, null));
            }));
        using var client = customizedFactory.CreateClient();

        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        using var response = await client.GetAsync(
            $"/api/snapshot?workspace={workspaceId}",
            CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(CancellationToken.None));

        var snapshot = payload.RootElement.GetProperty("snapshot");
        var metadata = snapshot.GetProperty("metadata");
        Assert.Equal("Sample", metadata.GetProperty("sourceKind").GetString());
        Assert.False(metadata.GetProperty("isLive").GetBoolean());
        Assert.Equal(1, payload.RootElement.GetProperty("version").GetInt64());
        Assert.Equal(9, snapshot.GetProperty("graph").GetProperty("nodes").GetArrayLength());
        var git = snapshot.GetProperty("git");
        Assert.Equal("Ready", git.GetProperty("status").GetString());
        Assert.Equal("Head", git.GetProperty("baseline").GetProperty("kind").GetString());
        Assert.False(string.IsNullOrWhiteSpace(
            git.GetProperty("baseline").GetProperty("resolvedSha").GetString()));
    }

    /// <summary>
    /// Verifies that explicit demo mode replaces every potentially private evidence source.
    /// </summary>
    [Fact]
    public async Task DemoModePublishesOnlySyntheticEvidence()
    {
        using var customizedFactory = factory.WithWebHostBuilder(builder => builder
            .UseSetting("Cave:DemoMode", "true")
            .UseSetting("Cave:WorkspaceRoot", _workspaceRoot)
            .UseSetting("Cave:WorkspaceCatalogRoot", Path.Combine(_catalogRoot, "demo")));
        using var client = customizedFactory.CreateClient();

        var workspaceId = MachineWorkspaceCatalogStore.CreateWorkspaceId(_workspaceRoot);
        using var snapshotResponse = await client.GetAsync(
            $"/api/snapshot?workspace={workspaceId}",
            CancellationToken.None);
        snapshotResponse.EnsureSuccessStatusCode();
        using var snapshotPayload = JsonDocument.Parse(
            await snapshotResponse.Content.ReadAsStreamAsync(CancellationToken.None));
        var snapshot = snapshotPayload.RootElement.GetProperty("snapshot");

        Assert.Equal("cave-demo-1", snapshot.GetProperty("metadata").GetProperty("providerId").GetString());
        Assert.Equal(22, snapshot.GetProperty("graph").GetProperty("nodes").GetArrayLength());
        Assert.Equal(4, snapshot.GetProperty("activity").GetProperty("agents").GetArrayLength());
        Assert.True(snapshot.GetProperty("conversation").GetProperty("sharingEnabled").GetBoolean());
        Assert.Equal(2, snapshot.GetProperty("conversation").GetProperty("messages").GetArrayLength());
        Assert.Equal("feature/semantic-focus", snapshot.GetProperty("git").GetProperty("worktree").GetProperty("branch").GetString());

        using var infoResponse = await client.GetAsync("/api/info", CancellationToken.None);
        infoResponse.EnsureSuccessStatusCode();
        using var infoPayload = JsonDocument.Parse(
            await infoResponse.Content.ReadAsStreamAsync(CancellationToken.None));
        Assert.Equal(
            8_420_000,
            infoPayload.RootElement.GetProperty("usage").GetProperty("summary").GetProperty("lifetimeTokens").GetInt64());
    }

    private WebApplicationFactory<Program> CreateSampleFactory()
    {
        var ownedFactory = factory.WithWebHostBuilder(builder => builder
            .UseSetting("Cave:SemanticProvider", "Sample")
            .UseSetting("Cave:WorkspaceRoot", _workspaceRoot)
            .UseSetting("Cave:WorkspaceCatalogRoot", _catalogRoot));
        _ownedFactories.Add(ownedFactory);
        return ownedFactory;
    }

    /// <inheritdoc />
    public void Dispose()
    {
        foreach (var ownedFactory in _ownedFactories)
        {
            ownedFactory.Dispose();
        }

        if (Directory.Exists(_catalogRoot))
        {
            Directory.Delete(_catalogRoot, recursive: true);
        }

        if (Directory.Exists(_workspaceRoot))
        {
            Directory.Delete(_workspaceRoot, recursive: true);
        }
    }

    private static string CreateWorkspaceRoot()
    {
        var workspaceRoot = Path.Combine(
            AppContext.BaseDirectory,
            "workspace-fixtures",
            Guid.NewGuid().ToString("N"),
            "Workspace");
        var codeGraphRoot = Path.Combine(workspaceRoot, ".codegraph");
        Directory.CreateDirectory(codeGraphRoot);
        File.WriteAllBytes(Path.Combine(codeGraphRoot, "codegraph.db"), []);
        return workspaceRoot;
    }

    private sealed class UnavailableGitDeltaProvider : IGitDeltaProvider
    {
        /// <inheritdoc />
        public Task<GitDeltaResult> ReadAsync(
            string workspaceRoot, GitBaselineRequest baseline, CancellationToken cancellationToken) =>
            Task.FromException<GitDeltaResult>(new GitDeltaUnavailableException(
                "Git cannot read untracked file 'preview-update.log'.", new IOException("The log is locked.")));
    }

    private sealed class StubUsageProvider : ICodexUsageProvider
    {
        public Task<CodexUsageSnapshot> GetAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new CodexUsageSnapshot(
                CodexUsageStatus.Ready,
                new CodexUsageSummary(1234, 100, 60, 2, 5),
                [new CodexDailyUsage(new DateOnly(2026, 8, 19), 100)],
                [],
                new DateTimeOffset(2026, 8, 19, 18, 0, 0, TimeSpan.Zero),
                null));
    }

    private sealed class StubConversationControl(string? ownedSessionId = null) : IConversationControl
    {
        public string? OwnedSessionId { get; set; } = ownedSessionId;
        public int OwnerChecks { get; private set; }

        public Task<bool> HasRecentChatOwnerAsync(string workspaceRoot, string sessionId, CancellationToken cancellationToken)
        {
            OwnerChecks++;
            return Task.FromResult(sessionId == OwnedSessionId);
        }

        public Task SteerChatAsync(string root, string sessionId, string? text, string? messageId, CancellationToken token) =>
            throw new NotSupportedException();

        public Task<ConversationDelivery> QueueChatAsync(string root, string sessionId, string text, CancellationToken token) =>
            QueueAsync(root, sessionId, text, token);

        public string? WorkspaceRoot { get; private set; }

        public string? ExpectedSessionId { get; private set; }

        public string? Text { get; private set; }

        public Task<ConversationDelivery> QueueAsync(
            string workspaceRoot,
            string expectedSessionId,
            string text,
            CancellationToken cancellationToken)
        {
            WorkspaceRoot = workspaceRoot;
            ExpectedSessionId = expectedSessionId;
            Text = text;
            var now = DateTimeOffset.UtcNow;
            return Task.FromResult(new ConversationDelivery(
                "message-1",
                expectedSessionId,
                TurnId: null,
                ConversationDeliveryState.Queued,
                now,
                now,
                Error: null));
        }

        public Task<string> RunNodeMemoAsync(
            string workspaceRoot,
            string expectedSessionId,
            string text,
            CancellationToken cancellationToken)
        {
            WorkspaceRoot = workspaceRoot;
            ExpectedSessionId = expectedSessionId;
            Text = text;
            return Task.FromResult("Temporary memo answer.");
        }
    }

    private sealed class UnavailableNativeChatSource : ICodexAgentChatSource
    {
        public Task<CodexAgentChatBatch> ReadAsync(string rootThreadId, IReadOnlyCollection<string> candidateThreadIds,
            DateTimeOffset sharedSinceUtc, CancellationToken cancellationToken) =>
            Task.FromResult(new CodexAgentChatBatch(rootThreadId, CodexAgentChatStatus.Unavailable, []));
    }
}
