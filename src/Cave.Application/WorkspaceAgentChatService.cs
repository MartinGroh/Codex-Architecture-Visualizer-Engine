using System.Globalization;
using Cave.Domain;
using System.Text.Json.Serialization;

namespace Cave.Application;

/// <summary>Projects shared, published conversation for one observed task tree and authorizes its inline artifacts.</summary>
/// <param name="activity">The canonical workspace activity reader used to bind tasks.</param>
/// <param name="conversations">The public conversation journal and sharing authority.</param>
/// <param name="source">The exact-task native chat source.</param>
/// <param name="clock">The clock for activity and cache lifetimes.</param>
/// <param name="sourceMode">Whether the composition uses real or synthetic sources.</param>
/// <param name="taskLocator">The live exact owner evidence, absent in the demo.</param>
public sealed class WorkspaceAgentChatService(
    WorkspaceActivityService activity,
    IConversationStore conversations,
    ICodexAgentChatSource source,
    TimeProvider clock,
    AgentFlowSourceMode sourceMode,
    ICodexTaskLocator? taskLocator)
{
    private const int MaximumEntries = 512;
    private const int MaximumCachedTasks = 6;
    private const int MaximumImageBytesPerTask = 8 * 1024 * 1024;
    private const int MaximumDirectoryTitleCharacters = 72;
    private const int MaximumDirectoryUpdateCharacters = 180;
    private static readonly TimeSpan RecentDirectoryWindow = TimeSpan.FromHours(2);
    private readonly Dictionary<ScopeKey, TaskRead> _reads = [];
    private static readonly StringComparer DirectoryComparer = OperatingSystem.IsWindows()
        ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    /// <summary>Finds exact native identities and observed routes, with optional bounded updates from the current shared journal.</summary>
    public async Task<AgentChatDirectory> ListIdentitiesAsync(IReadOnlyList<WorkspaceCatalogEntry> projects,
        bool includeParentDirectories, CancellationToken cancellationToken, bool includeUpdates = false)
    {
        var roots = projects.Select(project => Path.TrimEndingDirectorySeparator(project.WorkspaceRoot))
            .ToHashSet(DirectoryComparer);
        // A parent directory may contain native tasks that deliberately declared a child workspace.
        var selected = ChatDirectories(roots).Take(64).ToArray();
        var chats = await source.ListAsync(selected, cancellationToken).ConfigureAwait(false);
        var allowed = selected.ToHashSet(DirectoryComparer);
        var cutoff = clock.GetUtcNow() - RecentDirectoryWindow;
        var recent = (chats ?? [])
            .Where(chat => chat.UpdatedAtUtc >= cutoff && allowed.Contains(chat.WorkingDirectory))
            .OrderByDescending(chat => chat.UpdatedAtUtc)
            .DistinctBy(chat => chat.ThreadId, StringComparer.Ordinal)
            .ToArray();
        var exactIds = recent.Select(chat => $"session:{chat.ThreadId}").ToHashSet(StringComparer.Ordinal);
        var capturedProjects = await Task.WhenAll(projects
            .Where(project => allowed.Contains(Path.TrimEndingDirectorySeparator(project.WorkspaceRoot)))
            .Select(async project => (Project: project, Activity: await activity
                .ReadEvidenceAsync(project.WorkspaceRoot, cancellationToken).ConfigureAwait(false)))).ConfigureAwait(false);
        var declarations = capturedProjects.SelectMany(item => item.Activity.Agents)
            .Where(agent => !agent.IsSubagent && agent.HasDeclaredScope && exactIds.Contains(agent.AgentId))
            .ToLookup(agent => agent.AgentId, StringComparer.Ordinal);
        var labels = declarations.ToDictionary(group => group.Key, group => group
            .Select(DeclaredLabel).OfType<string>()
            .Distinct(StringComparer.Ordinal)
            .Take(2).ToArray(), StringComparer.Ordinal);
        var observed = capturedProjects.SelectMany(item => item.Activity.Agents
                .Where(agent => !agent.IsSubagent && agent.HasObservedActivity && exactIds.Contains(agent.AgentId))
                .Select(agent => (item.Project, agent.AgentId)))
            .ToLookup(item => item.AgentId, item => item.Project, StringComparer.Ordinal);
        var items = recent.Select(chat =>
        {
            var agentId = $"session:{chat.ThreadId}";
            var candidates = observed[agentId].DistinctBy(project => project.WorkspaceId).ToArray();
            // A confirmed native cwd wins. Parent-started tasks require a single observed project
            // unless the browser explicitly selected one. Scope declarations cannot choose a route.
            var project = candidates.FirstOrDefault(candidate => DirectoryComparer.Equals(
                Path.TrimEndingDirectorySeparator(candidate.WorkspaceRoot), chat.WorkingDirectory))
                ?? (candidates is [var only] ? only : null);
            var route = project is null ? null : new AgentChatRoute(project.WorkspaceId, AgentDisplayNames.PublicId(agentId));
            return new
            {
                InFilter = includeParentDirectories || roots.Contains(chat.WorkingDirectory)
                    || declarations.Contains(agentId) || candidates.Length > 0,
                Identity = new AgentChatIdentity(chat.ThreadId, Path.GetFileName(chat.WorkingDirectory),
                    labels.GetValueOrDefault(agentId) is [var label] ? label : null, chat.UpdatedAtUtc, route),
            };
        }).ToArray();
        var nativeRoutes = items.Where(item => item.InFilter).Select(item => item.Identity.CaveRoute)
            .OfType<AgentChatRoute>().ToHashSet();
        var captured = await Task.WhenAll(capturedProjects.Select(async item =>
        {
            AgentChatRoute Route(AgentActivity agent) => new(item.Project.WorkspaceId, AgentDisplayNames.PublicId(agent.AgentId));
            var candidates = item.Activity.Agents.Where(agent => !agent.IsSubagent && agent.HasObservedActivity
                && Guid.TryParseExact(ThreadId(agent.AgentId), "D", out _)
                && (agent.UpdatedAtUtc >= cutoff || (includeUpdates && nativeRoutes.Contains(Route(agent))))
                && (includeUpdates || !exactIds.Contains(agent.AgentId))).ToArray();
            if (candidates.Length == 0) return DirectoryProject.Empty;
            var root = item.Project.WorkspaceRoot;
            var sharing = await conversations.ReadSharingAsync(root, cancellationToken).ConfigureAwait(false);
            if (!sharing.Enabled) return DirectoryProject.Empty;
            var journal = await conversations.ReadAsync(root, cancellationToken).ConfigureAwait(false);
            if (!journal.SharingEnabled) return DirectoryProject.Empty;
            var sharedMessages = RecentRootPublications(journal, cutoff, sharing.AgentChatPeriod)
                .ToLookup(message => message.SessionId!, StringComparer.Ordinal);
            var retained = candidates.Where(agent => !exactIds.Contains(agent.AgentId) && sharedMessages.Contains(ThreadId(agent.AgentId)))
                .Select(agent => new AgentChatCapture(Route(agent),
                    Path.GetFileName(Path.TrimEndingDirectorySeparator(root)),
                    agent.HasDeclaredScope ? DeclaredLabel(agent) : null, agent.UpdatedAtUtc,
                    CapturedPromptTitle(sharedMessages[ThreadId(agent.AgentId)]))).ToArray();
            var updates = includeUpdates ? candidates.Select(agent =>
            {
                var sessionId = ThreadId(agent.AgentId);
                // A proven current native row can carry an actionable receipt without widening publication retention.
                var recentActivity = agent.UpdatedAtUtc >= cutoff;
                var publications = recentActivity ? sharedMessages[sessionId] : [];
                var publication = LatestPublication(publications);
                var delivery = SharedDeliveries(journal, sessionId, sharing.AgentChatPeriod).MaxBy(delivery => delivery.UpdatedAtUtc);
                var failedAt = delivery?.State == ConversationDeliveryState.Failed && delivery.UpdatedAtUtc >= cutoff
                    ? delivery.UpdatedAtUtc : (DateTimeOffset?)null;
                var pending = delivery is { State: ConversationDeliveryState.Queued or ConversationDeliveryState.Running }
                    ? delivery.State : (ConversationDeliveryState?)null;
                return new AgentChatDirectoryUpdate(Route(agent), publication?.Role,
                    publication is null ? null : BoundDirectoryText(publication.Text, MaximumDirectoryUpdateCharacters),
                    publication?.OccurredAtUtc, failedAt, CapturedPromptTitle(publications),
                    publication is null ? null : AgentDisplayNames.PublicId(publication.EventId), pending,
                    failedAt is not null && delivery?.OutcomeUnconfirmed == true);
            }).Where(update => update.Text is not null || update.FailedAtUtc is not null || update.PendingReplyState is not null).ToArray() : [];
            return await conversations.ReadSharingAsync(root, cancellationToken).ConfigureAwait(false) == sharing
                ? new DirectoryProject(retained, updates) : DirectoryProject.Empty;
        })).ConfigureAwait(false);
        return new(chats is not null, items.Where(item => item.InFilter).Select(item => item.Identity).ToArray(),
            captured.SelectMany(project => project.Captures).GroupBy(row => row.Route.TaskId, StringComparer.Ordinal)
                .Where(group => group.Count() == 1).Select(group => group.Single())
                .OrderByDescending(row => row.UpdatedAtUtc).Take(64).ToArray(),
            includeUpdates ? captured.SelectMany(project => project.Updates)
                .OrderByDescending(update => update.PendingReplyState is not null)
                .ThenByDescending(update => update.FailedAtUtc is { } failed
                    && (update.OccurredAtUtc is null || failed > update.OccurredAtUtc) ? failed : update.OccurredAtUtc)
                .Take(64).ToArray() : null);
    }

    private sealed record DirectoryProject(AgentChatCapture[] Captures, AgentChatDirectoryUpdate[] Updates)
    {
        internal static readonly DirectoryProject Empty = new([], []);
    }

    private static IEnumerable<string> ChatDirectories(IEnumerable<string> roots) =>
        roots.Concat(roots.Select(Path.GetDirectoryName).OfType<string>()).Distinct(DirectoryComparer);

    private static string? DeclaredLabel(AgentActivity agent)
    {
        var label = agent.AgentType.Trim();
        return label is { Length: > 0 and <= 64 } && label.ToLowerInvariant() is not ("agent" or "main" or "main agent" or "codex")
            ? label : null;
    }

    private static string? CapturedPromptTitle(IEnumerable<ConversationMessage> messages)
    {
        var prompt = messages.Where(message => message.Kind == ConversationMessageKind.Prompt
                && message.Role == ConversationRole.User && !string.IsNullOrWhiteSpace(message.Text))
            .OrderBy(message => message.OccurredAtUtc).ThenBy(message => message.EventId, StringComparer.Ordinal).FirstOrDefault();
        return prompt is null ? null : BoundDirectoryText(prompt.Text, MaximumDirectoryTitleCharacters);
    }

    private static ConversationMessage? LatestPublication(IEnumerable<ConversationMessage> messages) =>
        messages.Where(message => !string.IsNullOrWhiteSpace(message.Text)).OrderByDescending(message => message.OccurredAtUtc)
            .ThenByDescending(message => AgentDisplayNames.PublicId(message.EventId), StringComparer.Ordinal).FirstOrDefault();

    private static IEnumerable<ConversationMessage> RecentRootPublications(ConversationOverlay journal,
        DateTimeOffset cutoff, AgentChatSharingPeriod? period) =>
        journal.Messages.Where(message => !message.IsSubagent && !message.IsStreaming && message.SessionId is not null
            && message.OccurredAtUtc >= cutoff && (period is null || message.OccurredAtUtc >= period.StartedAtUtc));

    private static IEnumerable<ConversationDelivery> SharedDeliveries(ConversationOverlay journal, string sessionId,
        AgentChatSharingPeriod? period) => journal.Control.Deliveries.Where(delivery => delivery.SessionId == sessionId
            && (period is null || delivery.QueuedAtUtc >= period.StartedAtUtc));

    private static string BoundDirectoryText(string text, int limit)
    {
        var title = string.Join(' ', text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (title.Length <= limit) return title;
        var end = 0;
        while (end < limit - 1)
        {
            var next = end + StringInfo.GetNextTextElementLength(title.AsSpan(end));
            if (next >= limit) break;
            end = next;
        }
        return title[..end] + "…";
    }

    /// <summary>Queues a reply to an opaque observed chat using the existing exact-session delivery bridge.</summary>
    public async Task<ConversationDelivery?> QueueReplyAsync(WorkspaceCatalogEntry workspace, string taskId,
        string text, IConversationControl control, CancellationToken cancellationToken, bool pickupWhileWorking = false)
    {
        var scope = await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false);
        if (scope is null) return null;
        if (!(await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false)).Enabled
            || !(await CheckReplyTargetAsync(workspace, scope.ThreadId, control, cancellationToken).ConfigureAwait(false)).CanQueue)
            throw new CodexTaskConflictException("This captured chat cannot currently receive replies in CAVE.");
        return pickupWhileWorking
            ? await control.QueueActivePickupAsync(workspace.WorkspaceRoot, scope.ThreadId, text, cancellationToken).ConfigureAwait(false)
            : await control.QueueChatAsync(workspace.WorkspaceRoot, scope.ThreadId, text, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Steers the exact observed chat, returning false when the task is unavailable.</summary>
    public async Task<bool> SteerReplyAsync(WorkspaceCatalogEntry workspace, string taskId,
        string? text, string? messageId, IConversationControl control, CancellationToken cancellationToken)
    {
        var scope = await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false);
        if (scope is null) return false;
        await control.SteerChatAsync(workspace.WorkspaceRoot, scope.ThreadId, text, messageId, cancellationToken)
            .ConfigureAwait(false);
        return true;
    }

    /// <summary>Returns a bounded snapshot for the exact observed root, or null for an unknown task.</summary>
    /// <param name="workspace">The selected workspace that must own the observed root.</param>
    /// <param name="taskId">The opaque public identity of the exact root.</param>
    /// <param name="cancellationToken">Cancellation of the scoped read.</param>
    /// <param name="includeComposeState">Whether the browser needs the exact label and shared delivery status.</param>
    public async Task<AgentChatSnapshot?> ReadAsync(WorkspaceCatalogEntry workspace, string taskId, CancellationToken cancellationToken,
        bool includeComposeState = false)
    {
        var scope = await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false);
        if (scope is null) return null;
        var compose = includeComposeState ? ComposeState(scope, taskId) : null;
        AgentChatSnapshot Private() => Empty(AgentChatSharing.Private) with { Compose = compose };
        var sharing = await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        if (!sharing.Enabled) return Private();
        var period = sharing.AgentChatPeriod;
        var observed = scope.Agents.ToDictionary(agent => ThreadId(agent.AgentId), StringComparer.Ordinal);
        var observedParents = observed.ToDictionary(pair => pair.Key, pair => ThreadId(pair.Value.ParentAgentId), StringComparer.Ordinal);
        var observedMembers = Descendants(scope.ThreadId, observedParents);
        var journal = await conversations.ReadAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        var sharedCompose = compose is null ? null : compose with
        {
            Deliveries = await ReadDeliveryStatusesAsync(workspace.WorkspaceRoot, scope.ThreadId, journal, period, cancellationToken)
                .ConfigureAwait(false),
        };

        if (period is null)
        {
            var current = await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
            if (current != sharing || !journal.SharingEnabled) return Private();
            return Project(scope, observed, observedParents, observedMembers, journal, null, null, out _) with { Compose = sharedCompose };
        }

        var key = new ScopeKey(workspace.WorkspaceId, scope.ThreadId, period.Id);
        var read = GetRead(key, acquire: true);
        if (read is null)
        {
            var current = await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
            return current == sharing && journal.SharingEnabled
                ? Project(scope, observed, observedParents, observedMembers, journal, null, period, out _) with { Compose = sharedCompose }
                : Private();
        }

        var entered = false;
        try
        {
            await read.Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            entered = true;
            if (await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false) != sharing)
            {
                return Private();
            }

            var native = read.Batch;
            if (native is null || clock.GetUtcNow() - read.ObservedAtUtc >= TimeSpan.FromSeconds(2))
            {
                native = await source.ReadAsync(scope.ThreadId, observedMembers, period.StartedAtUtc, cancellationToken)
                    .ConfigureAwait(false);
                if (!StringComparer.Ordinal.Equals(native.RootThreadId, scope.ThreadId))
                {
                    native = new(scope.ThreadId, CodexAgentChatStatus.Unavailable, []);
                }
                if (await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false) is not { } currentScope
                    || currentScope.ThreadId != scope.ThreadId)
                {
                    DropRead(key);
                    return null;
                }
            }

            if (!journal.SharingEnabled
                || await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false) != sharing)
            {
                DropRead(key);
                return Private();
            }

            if (!ReferenceEquals(native, read.Batch))
            {
                read.Batch = native;
                read.ObservedAtUtc = clock.GetUtcNow();
            }
            var snapshot = Project(scope, observed, observedParents, observedMembers, journal, native, period, out var artifacts);
            lock (_reads)
            {
                var previous = read.Artifacts;
                foreach (var item in previous)
                {
                    artifacts.TryAdd(item.Key, item.Value);
                }
                BoundArtifacts(artifacts);
                read.Artifacts = artifacts;
            }
            return snapshot with { Compose = sharedCompose };
        }
        finally
        {
            if (entered) read.Gate.Release();
            lock (_reads) read.Readers--;
        }
    }

    private async Task<AgentChatDeliveryStatus[]> ReadDeliveryStatusesAsync(string workspaceRoot, string sessionId,
        ConversationOverlay journal, AgentChatSharingPeriod? period, CancellationToken cancellationToken)
    {
        static bool WaitingForOwner(ConversationDelivery delivery) => delivery.State == ConversationDeliveryState.Queued
            && CodexTaskBinding.IsActiveOwnerWait(delivery.Error);

        var deliveries = SharedDeliveries(journal, sessionId, period).ToArray();
        CodexTaskBinding? owner = null;
        if (taskLocator is not null && deliveries.Any(WaitingForOwner))
        {
            var exact = await taskLocator.ResolveExactAsync(workspaceRoot, sessionId, cancellationToken).ConfigureAwait(false);
            if (exact?.SessionId == sessionId) owner = exact;
        }

        var wait = new AgentChatOwnerWait(owner?.ObservedAtUtc);
        var reason = owner?.HasRecentOwnerTurn(clock.GetUtcNow()) == true ? CodexTaskBinding.ActiveOwnerWait
            : "Waiting for Codex to confirm that this chat is available.";
        return deliveries.Select(delivery => WaitingForOwner(delivery)
            ? new AgentChatDeliveryStatus(delivery.MessageId, delivery.State, reason, wait,
                ActivePickupRequested: delivery.ActivePickupRequested)
            : new AgentChatDeliveryStatus(delivery.MessageId, delivery.State, delivery.Error,
                OutcomeUnconfirmed: delivery.OutcomeUnconfirmed, ActivePickup: delivery.ActivePickup,
                ActivePickupRequested: delivery.ActivePickupRequested)).ToArray();
    }

    /// <summary>Checks reply eligibility for a shared chat whose exact public snapshot was just resolved.</summary>
    public async Task<AgentChatReplyAvailability> ReadReplyAvailabilityAsync(WorkspaceCatalogEntry workspace, string taskId,
        IConversationControl control, CancellationToken cancellationToken)
    {
        if (sourceMode == AgentFlowSourceMode.Demo) return new(false, false);
        var sharing = await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        if (!sharing.Enabled) return new(false, false);
        var scope = await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false);
        if (scope is null) return new(false, false);
        var capability = await CheckReplyTargetAsync(workspace, scope.ThreadId, control, cancellationToken).ConfigureAwait(false);
        return await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false) == sharing
            ? capability with { CanPickUpWhileWorking = sharing.AgentChatPeriod is not null && capability.CanPickUpWhileWorking }
            : new(false, false);
    }

    private async Task<AgentChatReplyAvailability> CheckReplyTargetAsync(WorkspaceCatalogEntry workspace, string threadId,
        IConversationControl control, CancellationToken cancellationToken)
    {
        if (control.CanSteerChat(workspace.WorkspaceRoot, threadId)) return new(true, true);
        if (await control.HasRecentChatOwnerAsync(workspace.WorkspaceRoot, threadId, cancellationToken).ConfigureAwait(false))
            return new(true, control.CanSteerChat(workspace.WorkspaceRoot, threadId),
                await control.CanPickUpChatReplyAsync(workspace.WorkspaceRoot, threadId, cancellationToken).ConfigureAwait(false));
        var directory = ChatDirectories([Path.TrimEndingDirectorySeparator(workspace.WorkspaceRoot)]).ToArray();
        var native = await source.ListAsync(directory, cancellationToken).ConfigureAwait(false);
        var canQueue = native?.Any(chat => chat.ThreadId == threadId && chat.CanReceiveInput
            && directory.Contains(chat.WorkingDirectory, DirectoryComparer)) == true;
        return new(canQueue, control.CanSteerChat(workspace.WorkspaceRoot, threadId));
    }

    /// <summary>Reads a previously projected inline image while its task and sharing period are still authorized.</summary>
    public async Task<AgentChatArtifactPayload?> ReadArtifactAsync(
        WorkspaceCatalogEntry workspace, string taskId, string artifactId, CancellationToken cancellationToken)
    {
        var sharing = await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        if (!sharing.Enabled || sharing.AgentChatPeriod is not { } period) return null;
        var scope = await ResolveAsync(workspace, taskId, cancellationToken).ConfigureAwait(false);
        if (scope is null) return null;
        var read = GetRead(new ScopeKey(workspace.WorkspaceId, scope.ThreadId, period.Id), acquire: false);
        AgentChatArtifactPayload? artifact;
        lock (_reads)
        {
            artifact = read?.Artifacts.GetValueOrDefault(artifactId);
        }
        return artifact is not null
            && await conversations.ReadSharingAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false) == sharing
            ? artifact : null;
    }

    private async Task<TaskScope?> ResolveAsync(WorkspaceCatalogEntry workspace, string taskId, CancellationToken cancellationToken)
    {
        var evidence = await activity.ReadEvidenceAsync(workspace.WorkspaceRoot, cancellationToken).ConfigureAwait(false);
        var agents = evidence.Agents.Where(agent => agent.HasObservedActivity
            && AgentTelemetryIdentity.IsNative(ThreadId(agent.AgentId)))
            .GroupBy(agent => ThreadId(agent.AgentId), StringComparer.Ordinal)
            .Select(group => group.OrderBy(agent => agent.IsSubagent).ThenByDescending(agent => agent.UpdatedAtUtc).First())
            .ToArray();
        // An exact, retained hook binding remains usable after its UI activity lease expires.
        // The conversation store and delivery bridge still validate sharing and exact ownership.
        var root = agents.FirstOrDefault(agent => !agent.IsSubagent
            && StringComparer.Ordinal.Equals(AgentDisplayNames.PublicId(agent.AgentId), taskId));
        return root is null ? null : new(ThreadId(root.AgentId), agents, root);
    }

    private static AgentChatComposeState ComposeState(TaskScope scope, string taskId)
    {
        var label = DeclaredLabel(scope.Root);
        if (label is not null && scope.Agents.Any(other => !other.IsSubagent && other.AgentId != scope.Root.AgentId
            && StringComparer.Ordinal.Equals(DeclaredLabel(other), label)))
        {
            label += " · " + taskId[..8];
        }
        return new(label, scope.Root.StartedAtUtc, scope.Root.State == AgentWorkState.Active, []);
    }

    private AgentChatSnapshot Project(
        TaskScope scope, Dictionary<string, AgentActivity> observed, Dictionary<string, string> observedParents,
        HashSet<string> observedMembers,
        ConversationOverlay journal, CodexAgentChatBatch? native, AgentChatSharingPeriod? period,
        out Dictionary<string, AgentChatArtifactPayload> artifacts)
    {
        artifacts = new(StringComparer.Ordinal);
        var threads = (native?.Threads ?? []).ToDictionary(thread => thread.ThreadId, StringComparer.Ordinal);
        var verified = Descendants(scope.ThreadId,
            threads.ToDictionary(pair => pair.Key, pair => pair.Value.ParentThreadId ?? "", StringComparer.Ordinal));
        var members = observedMembers.Concat(verified).Distinct(StringComparer.Ordinal).ToArray();

        string PublicId(string threadId) =>
            AgentDisplayNames.PublicId(observed.GetValueOrDefault(threadId)?.AgentId ?? threadId);

        var messages = new List<(string ThreadId, AgentChatMessage Message)>();
        foreach (var threadId in members)
        {
            var entries = verified.Contains(threadId) && period is not null
                ? threads.GetValueOrDefault(threadId)?.Entries.Where(entry => entry.PublishedAtUtc >= period.StartedAtUtc).ToArray() ?? []
                : [];
            var nativeBoundaries = entries
                .Where(entry => !entry.IsQuestion && entry.Kind is ConversationMessageKind.Prompt or ConversationMessageKind.Final)
                .Select(entry => (entry.TurnId, entry.Kind)).ToHashSet();
            var nativeItems = entries.Select(entry => $"appserver:assistant:{entry.ItemId}").ToHashSet(StringComparer.Ordinal);
            foreach (var entry in entries)
            {
                var id = AgentDisplayNames.PublicId($"{threadId}\0{entry.TurnId}\0{entry.ItemId}");
                var images = new List<AgentChatArtifact>();
                foreach (var image in entry.Images)
                {
                    var artifactId = AgentDisplayNames.PublicId($"{period!.Id:N}:{id}:{images.Count}");
                    var kind = image.ContentType;
                    if (kind is ("image/png" or "image/jpeg" or "image/webp")
                        && image.Bytes is { Length: > 0 and <= MaximumImageBytesPerTask } bytes)
                    {
                        artifacts[artifactId] = new(kind, bytes);
                    }
                    else
                    {
                        kind = null;
                    }
                    images.Add(new(artifactId, kind));
                }
                messages.Add((threadId, new(id, entry.Role, entry.Kind, entry.PublishedAtUtc, entry.Text, entry.IsTruncated,
                    images, entry.IsQuestion, entry.NativeOrder)));
            }

            foreach (var item in journal.Messages)
            {
                var matches = item.IsSubagent
                    ? threadId == item.AgentId && item.SessionId == scope.ThreadId
                    : threadId == scope.ThreadId && item.SessionId == scope.ThreadId;
                if (!matches || nativeItems.Contains(item.EventId) || (period is not null && item.OccurredAtUtc < period.StartedAtUtc)
                    || nativeBoundaries.Contains((item.TurnId ?? "", item.Kind))) continue;
                messages.Add((threadId, new(AgentDisplayNames.PublicId(item.EventId), item.Role, item.Kind,
                    item.OccurredAtUtc, item.Text, item.IsTruncated, [])));
            }
        }

        var retained = messages.OrderByDescending(pair => pair.Message.OccurredAtUtc)
            .ThenByDescending(pair => pair.Message.NativeOrder)
            .ThenByDescending(pair => pair.Message.Id, StringComparer.Ordinal)
            .Take(MaximumEntries).Reverse().ToLookup(pair => pair.ThreadId, pair => pair.Message, StringComparer.Ordinal);
        var retainedImageIds = retained.SelectMany(lane => lane)
            .SelectMany(message => message.Artifacts).Select(artifact => artifact.Id).ToHashSet(StringComparer.Ordinal);
        foreach (var imageId in artifacts.Keys.Where(id => !retainedImageIds.Contains(id)).ToArray())
            artifacts.Remove(imageId);
        BoundArtifacts(artifacts);
        var availableArtifacts = artifacts.Keys.ToHashSet(StringComparer.Ordinal);
        var agents = members.OrderByDescending(id => id == scope.ThreadId)
            .ThenBy(id => observed.GetValueOrDefault(id)?.StartedAtUtc)
            .ThenBy(id => id, StringComparer.Ordinal)
            .Select(id =>
            {
                var row = observed.GetValueOrDefault(id);
                var thread = verified.Contains(id) ? threads.GetValueOrDefault(id) : null;
                var parent = id == scope.ThreadId ? null : thread?.ParentThreadId ?? observedParents.GetValueOrDefault(id);
                var publications = retained[id].Select(message => message with
                {
                    Artifacts = message.Artifacts.Select(artifact => availableArtifacts.Contains(artifact.Id)
                        ? artifact : artifact with { ContentType = null }).ToArray()
                }).ToArray();
                return new AgentChatLane(PublicId(id), parent is not null ? PublicId(parent) : null,
                    row?.DisplayName ?? AgentDisplayNames.Get(row?.AgentId ?? id, id != scope.ThreadId),
                    row?.StartedAtUtc, thread?.Status ?? CodexAgentChatStatus.Unavailable, publications);
            }).ToArray();
        var rootPublications = RecentRootPublications(journal, clock.GetUtcNow() - RecentDirectoryWindow, period)
            .Where(message => message.SessionId == scope.ThreadId).ToArray();
        var shownPublication = FindShownPublication(LatestPublication(rootPublications), agents[0].Messages,
            threads.GetValueOrDefault(scope.ThreadId));
        return new(period is null ? AgentChatSharing.Legacy : AgentChatSharing.Shared, period?.Id.ToString("N"),
            sourceMode, native?.Status ?? CodexAgentChatStatus.Unavailable, agents,
            SharedPromptTitle: CapturedPromptTitle(rootPublications), LatestPublication: shownPublication);
    }

    private static AgentChatShownPublication? FindShownPublication(ConversationMessage? publication,
        IReadOnlyList<AgentChatMessage> messages, CodexAgentChatThread? native)
    {
        if (publication is null) return null;
        var publicationId = AgentDisplayNames.PublicId(publication.EventId);
        if (messages.Any(message => message.Id == publicationId))
            return new(publicationId, publication.OccurredAtUtc, publicationId);
        if (native is null) return null;

        // Native history can replace the exact hook boundary. Acknowledge only a single retained substitute.
        var substitutes = native.Entries.Where(entry => entry.Role == publication.Role && entry.Kind == publication.Kind
                && (publication.EventId == $"appserver:assistant:{entry.ItemId}"
                    || publication.Kind is ConversationMessageKind.Prompt or ConversationMessageKind.Final
                        && publication.TurnId == entry.TurnId))
            .Select(entry => AgentDisplayNames.PublicId($"{native.ThreadId}\0{entry.TurnId}\0{entry.ItemId}"))
            .Where(id => messages.Any(message => message.Id == id)).Take(2).ToArray();
        return substitutes is [var messageId] ? new(publicationId, publication.OccurredAtUtc, messageId) : null;
    }

    private AgentChatSnapshot Empty(AgentChatSharing sharing) =>
        new(sharing, null, sourceMode, CodexAgentChatStatus.Unavailable, []);

    private static HashSet<string> Descendants(string root, Dictionary<string, string> parents)
    {
        var members = new HashSet<string>(StringComparer.Ordinal) { root };
        while (true)
        {
            var size = members.Count;
            foreach (var (id, parent) in parents)
            {
                if (members.Contains(parent)) members.Add(id);
            }
            if (members.Count == size) return members;
        }
    }

    private static string ThreadId(string? id) =>
        id?.StartsWith("scope:", StringComparison.Ordinal) == true ? ""
        : id?.StartsWith("session:", StringComparison.Ordinal) == true ? id[8..] : id ?? "";

    private TaskRead? GetRead(ScopeKey key, bool acquire)
    {
        lock (_reads)
        {
            var now = clock.GetUtcNow();
            foreach (var stale in _reads.Where(pair => pair.Value.Readers == 0
                && now - pair.Value.LastAccess > TimeSpan.FromMinutes(2)).Select(pair => pair.Key).ToArray())
                _reads.Remove(stale);
            if (!_reads.TryGetValue(key, out var read))
            {
                if (!acquire) return null;
                if (_reads.Count >= MaximumCachedTasks)
                {
                    var oldest = _reads.Where(pair => pair.Value.Readers == 0)
                        .OrderBy(pair => pair.Value.LastAccess).FirstOrDefault();
                    if (oldest.Key is null) return null;
                    _reads.Remove(oldest.Key);
                }
                read = new TaskRead();
                _reads.Add(key, read);
            }
            read.LastAccess = now;
            if (acquire) read.Readers++;
            return read;
        }
    }

    private void DropRead(ScopeKey key)
    {
        lock (_reads) _reads.Remove(key);
    }

    private static void BoundArtifacts(Dictionary<string, AgentChatArtifactPayload> artifacts)
    {
        var remaining = MaximumImageBytesPerTask;
        foreach (var artifact in artifacts.ToArray())
        {
            if (artifact.Value.Bytes.Length <= remaining) remaining -= artifact.Value.Bytes.Length;
            else artifacts.Remove(artifact.Key);
        }
    }

    private sealed record TaskScope(string ThreadId, AgentActivity[] Agents, AgentActivity Root);
    private sealed record ScopeKey(string WorkspaceId, string ThreadId, Guid PeriodId);

    private sealed class TaskRead
    {
        public SemaphoreSlim Gate { get; } = new(1, 1);
        public int Readers { get; set; }
        public DateTimeOffset LastAccess { get; set; }
        public DateTimeOffset ObservedAtUtc { get; set; }
        public CodexAgentChatBatch? Batch { get; set; }
        public Dictionary<string, AgentChatArtifactPayload> Artifacts { get; set; } = new(StringComparer.Ordinal);
    }
}

/// <summary>Describes the workspace's current permission to show agent chat.</summary>
public enum AgentChatSharing
{
    /// <summary>Chat is private.</summary>
    Private,
    /// <summary>Only existing, opt-in hook messages are shared.</summary>
    Legacy,
    /// <summary>Published native history is shared for the current period.</summary>
    Shared,
}

/// <summary>A bounded conversation snapshot for one observed task tree.</summary>
/// <param name="Sharing">The current workspace sharing decision.</param>
/// <param name="PeriodId">The revocable sharing-period identity, when native history is enabled.</param>
/// <param name="SourceMode">Whether the view uses live or explicit synthetic evidence.</param>
/// <param name="Status">Availability of published history for this batch.</param>
/// <param name="Agents">Correlated agent lanes with published messages.</param>
/// <param name="Replies">Current reply capability when requested by the Chats composer.</param>
/// <param name="SharedPromptTitle">A bounded title from the selected task's recent shared journal.</param>
/// <param name="Compose">Exact chat presentation and delivery state for the browser composer.</param>
/// <param name="LatestPublication">The latest shared journal publication when its exact message is in this batch.</param>
public sealed record AgentChatSnapshot(AgentChatSharing Sharing, string? PeriodId, AgentFlowSourceMode SourceMode,
    CodexAgentChatStatus Status, IReadOnlyList<AgentChatLane> Agents, AgentChatReplyAvailability? Replies = null,
    string? SharedPromptTitle = null, AgentChatComposeState? Compose = null, AgentChatShownPublication? LatestPublication = null);

/// <summary>Relates a shared directory update to the exact rendered message in the task.</summary>
/// <param name="PublicationId">The opaque publication key shared with the directory.</param>
/// <param name="OccurredAtUtc">The journal publication time.</param>
/// <param name="MessageId">The exact retained message that represents the publication in this batch.</param>
public sealed record AgentChatShownPublication(string PublicationId, DateTimeOffset OccurredAtUtc, string MessageId);

/// <summary>Exact chat presentation and reply status independent of the project graph.</summary>
/// <param name="Label">The public exact activity label, when distinct from the generic role.</param>
/// <param name="StartedAtUtc">The observed start time of the chat.</param>
/// <param name="Active">Whether the exact task currently has observed active work.</param>
/// <param name="Deliveries">Delivery state for the exact shared task, without native thread identity.</param>
public sealed record AgentChatComposeState(string? Label, DateTimeOffset StartedAtUtc, bool Active,
    IReadOnlyList<AgentChatDeliveryStatus> Deliveries);

/// <summary>A public status for one reply in the exact open chat.</summary>
/// <param name="MessageId">The opaque message identifier returned by submission.</param>
/// <param name="State">The current state recorded by the reply bridge.</param>
/// <param name="Error">The published wait or failure reason, when recorded.</param>
/// <param name="OwnerWait">Hook evidence for a queued owner wait, when that is the recorded reason.</param>
/// <param name="OutcomeUnconfirmed">Whether Codex may have accepted the exact reply.</param>
/// <param name="ActivePickup">Whether the native owner claimed this reply through the active MCP inbox.</param>
/// <param name="ActivePickupRequested">Whether the sender offered the still-queued reply to the current owner.</param>
public sealed record AgentChatDeliveryStatus(string MessageId, ConversationDeliveryState State, string? Error,
    AgentChatOwnerWait? OwnerWait = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OutcomeUnconfirmed = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ActivePickup = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ActivePickupRequested = false);

/// <summary>Describes the strongest exact owner evidence behind a queued reply's wait.</summary>
/// <param name="ObservedAtUtc">The last exact owner event, absent if the binding could not be confirmed.</param>
public sealed record AgentChatOwnerWait(DateTimeOffset? ObservedAtUtc);

/// <summary>Published chat and identity for an agent belonging to the selected task.</summary>
/// <param name="Id">The opaque agent correlation key.</param>
/// <param name="ParentId">The opaque immediate parent key, when known.</param>
/// <param name="DisplayName">The stable presentation label.</param>
/// <param name="StartedAtUtc">The first observed lifecycle time, when available.</param>
/// <param name="Status">Availability of the agent's published history.</param>
/// <param name="Messages">Public messages ordered by publication time.</param>
public sealed record AgentChatLane(string Id, string? ParentId, string DisplayName, DateTimeOffset? StartedAtUtc,
    CodexAgentChatStatus Status, IReadOnlyList<AgentChatMessage> Messages);

/// <summary>A single published conversation entry and its inline artifact references.</summary>
/// <param name="Id">The opaque stable item identity.</param>
/// <param name="Role">The public author role.</param>
/// <param name="Kind">The source's public message phase.</param>
/// <param name="OccurredAtUtc">The publication time.</param>
/// <param name="Text">The bounded public Markdown text.</param>
/// <param name="IsTruncated">Whether the source bounded the text.</param>
/// <param name="Artifacts">Attached raster references.</param>
/// <param name="IsQuestion">Whether a matching native user-input reply confirms the assistant asked a question.</param>
/// <param name="NativeOrder">The order from older Codex history when this timestamp represents a turn start.</param>
public sealed record AgentChatMessage(string Id, ConversationRole Role, ConversationMessageKind Kind,
    DateTimeOffset OccurredAtUtc, string Text, bool IsTruncated, IReadOnlyList<AgentChatArtifact> Artifacts,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool IsQuestion = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? NativeOrder = null);

/// <summary>References a shared image without publishing its path or bytes in the chat feed.</summary>
/// <param name="Id">The opaque image identity bound to the current sharing period.</param>
/// <param name="ContentType">The validated raster media type, or null for an unavailable image.</param>
public sealed record AgentChatArtifact(string Id, string? ContentType);

/// <summary>Represents authorized inline raster media returned by the image endpoint.</summary>
/// <param name="ContentType">The validated raster media type.</param>
/// <param name="Bytes">The bounded inline image payload.</param>
public sealed record AgentChatArtifactPayload(string ContentType, byte[] Bytes);

/// <summary>Recent identities and native directory availability, without conversation content.</summary>
/// <param name="Available">Whether the bounded native directory was read.</param>
/// <param name="Chats">Identity-only rows from the requested working directories.</param>
/// <param name="Captured">Recent shared hook conversations without a native directory match.</param>
/// <param name="Updates">Bounded, currently shared updates requested by the Follow view.</param>
public sealed record AgentChatDirectory(bool Available, IReadOnlyList<AgentChatIdentity> Chats,
    IReadOnlyList<AgentChatCapture> Captured, IReadOnlyList<AgentChatDirectoryUpdate>? Updates = null);

/// <summary>Shares a bounded journal excerpt and exact reply status without fetching native transcript history.</summary>
/// <param name="Route">The exact workspace and task associated with the journal entry.</param>
/// <param name="Role">The publication author, or null for a delivery status only.</param>
/// <param name="Text">The bounded shared journal excerpt.</param>
/// <param name="OccurredAtUtc">The shared publication time.</param>
/// <param name="FailedAtUtc">The time of the latest exact failed delivery, when still eligible.</param>
/// <param name="SharedPromptTitle">A bounded title from this exact task's first eligible shared prompt.</param>
/// <param name="PublicationId">The opaque key for the eligible shared publication, when present.</param>
/// <param name="PendingReplyState">The current queued or running receipt state for this exact shared task, when present.</param>
/// <param name="OutcomeUnconfirmed">Whether the dated receipt describes a possibly accepted reply.</param>
public sealed record AgentChatDirectoryUpdate(AgentChatRoute Route, ConversationRole? Role, string? Text,
    DateTimeOffset? OccurredAtUtc, DateTimeOffset? FailedAtUtc, string? SharedPromptTitle = null, string? PublicationId = null,
    ConversationDeliveryState? PendingReplyState = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OutcomeUnconfirmed = false);

/// <summary>Recent public capture metadata navigable by its existing workspace and task keys.</summary>
/// <param name="Route">The existing exact workspace and public task keys.</param>
/// <param name="WorkspaceName">The captured conversation's workspace label.</param>
/// <param name="DeclaredLabel">The deliberately declared label, when available.</param>
/// <param name="UpdatedAtUtc">The timestamp of the latest observed activity.</param>
/// <param name="SharedPromptTitle">A bounded label from this exact task's first eligible public prompt.</param>
public sealed record AgentChatCapture(AgentChatRoute Route, string WorkspaceName, string? DeclaredLabel,
    DateTimeOffset UpdatedAtUtc, string? SharedPromptTitle);

/// <summary>Current reply availability for an exact shared task.</summary>
public sealed record AgentChatReplyAvailability(bool CanQueue, bool CanSteer,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool CanPickUpWhileWorking = false);

/// <summary>An exact native chat that can be opened in Codex.</summary>
/// <param name="ThreadId">The native thread ID.</param>
/// <param name="DirectoryName">The chat's starting directory label.</param>
/// <param name="DeclaredLabel">A deliberately declared exact label when the evidence agrees.</param>
/// <param name="UpdatedAtUtc">When the native metadata was last updated.</param>
/// <param name="CaveRoute">An exact observed workspace link, when one can be selected unambiguously.</param>
public sealed record AgentChatIdentity(string ThreadId, string DirectoryName, string? DeclaredLabel,
    DateTimeOffset UpdatedAtUtc, AgentChatRoute? CaveRoute);

/// <summary>Provides opaque navigation keys for the existing observed chat endpoint.</summary>
/// <param name="WorkspaceId">The workspace where this exact task was observed.</param>
/// <param name="TaskId">The opaque exact task key for that workspace.</param>
public sealed record AgentChatRoute(string WorkspaceId, string TaskId);
