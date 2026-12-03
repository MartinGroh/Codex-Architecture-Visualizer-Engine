using System.Collections.Concurrent;
using Cave.Application;

namespace Cave.Infrastructure.Live;

/// <summary>
/// Owns one live graph monitor per canonical workspace for the lifetime of a composition root.
/// </summary>
/// <param name="monitorFactory">The live monitor factory.</param>
/// <param name="catalogStore">The machine-local workspace catalog refreshed when a workspace is opened.</param>
public sealed class WorkspaceGraphMonitorRegistry(
    WorkspaceGraphMonitorFactory monitorFactory,
    IWorkspaceCatalogStore catalogStore) : IAsyncDisposable
{
    private readonly object _lifecycleGate = new();
    private readonly CancellationTokenSource _stopping = new();
    private readonly Dictionary<string, Task<WorkspaceGraphSession>> _byRoot = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, WorkspaceGraphSession> _bySubscription =
        new(StringComparer.Ordinal);
    private bool _disposed;

    /// <summary>
    /// Gets or creates the single live session for an absolute workspace root.
    /// </summary>
    /// <param name="workspaceRoot">The absolute workspace root.</param>
    /// <param name="cancellationToken">Cancels this caller's registration or wait for the shared session.</param>
    /// <returns>The live workspace session.</returns>
    public async Task<WorkspaceGraphSession> GetOrCreateAsync(
        string workspaceRoot,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workspaceRoot);
        if (!Path.IsPathFullyQualified(workspaceRoot))
        {
            throw new ArgumentException("CAVE requires an absolute workspace path.", nameof(workspaceRoot));
        }

        var canonicalRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspaceRoot));
        await catalogStore.RegisterAsync(canonicalRoot, cancellationToken).ConfigureAwait(false);
        return await GetByRootAsync(canonicalRoot, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Reads the live session for an already resolved catalog entry without recording a workspace open.
    /// </summary>
    /// <param name="entry">The canonical entry resolved by the caller from the workspace catalog.</param>
    /// <param name="cancellationToken">Cancels this caller's wait for the shared session.</param>
    /// <returns>The live workspace session.</returns>
    public Task<WorkspaceGraphSession> GetRegisteredAsync(
        WorkspaceCatalogEntry entry,
        CancellationToken cancellationToken) => GetByRootAsync(entry.WorkspaceRoot, cancellationToken);

    private async Task<WorkspaceGraphSession> GetByRootAsync(string canonicalRoot, CancellationToken cancellationToken)
    {
        Task<WorkspaceGraphSession> session;
        lock (_lifecycleGate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            cancellationToken.ThrowIfCancellationRequested();
            if (!_byRoot.TryGetValue(canonicalRoot, out session!))
            {
                var startup = new TaskCompletionSource<WorkspaceGraphSession>(TaskCreationOptions.RunContinuationsAsynchronously);
                session = startup.Task;
                _byRoot.Add(canonicalRoot, session);
                // CONSTRAINT: a browser can abort its first snapshot while another client is waiting
                // for the same workspace. Only the registry lifetime may cancel shared startup.
                _ = CreateSessionAsync(canonicalRoot, startup, _stopping.Token);
            }
        }
        return await session.WaitAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Gets a previously created workspace session by MCP subscription identifier.
    /// </summary>
    /// <param name="subscriptionId">The opaque subscription identifier.</param>
    /// <returns>The matching session.</returns>
    /// <exception cref="KeyNotFoundException">No matching session exists.</exception>
    public WorkspaceGraphSession GetBySubscription(string subscriptionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(subscriptionId);
        return _bySubscription.TryGetValue(subscriptionId, out var session)
            ? session
            : throw new KeyNotFoundException("The CAVE live subscription is no longer active.");
    }

    /// <inheritdoc />
    public async ValueTask DisposeAsync()
    {
        Task<WorkspaceGraphSession>[] startups;
        lock (_lifecycleGate)
        {
            if (_disposed) return;
            _disposed = true;
            startups = _byRoot.Values.ToArray();
        }
        try
        {
            await _stopping.CancelAsync().ConfigureAwait(false);
            foreach (var startup in startups)
            {
                WorkspaceGraphSession session;
                try
                {
                    session = await startup.ConfigureAwait(false);
                }
                catch (Exception) when (startup.IsCanceled || startup.IsFaulted)
                {
                    // Failed startup already cleaned up its unpublished monitor and completed the waiting task.
                    continue;
                }
                await session.Monitor.DisposeAsync().ConfigureAwait(false);
            }
        }
        finally
        {
            _stopping.Dispose();
        }
    }

    private async Task CreateSessionAsync(
        string workspaceRoot,
        TaskCompletionSource<WorkspaceGraphSession> startup,
        CancellationToken cancellationToken)
    {
        WorkspaceGraphMonitor? monitor = null;
        try
        {
            monitor = monitorFactory.Create(workspaceRoot);
            await monitor.StartAsync(cancellationToken).ConfigureAwait(false);
            var session = new WorkspaceGraphSession(Guid.NewGuid().ToString("N"), monitor);
            _bySubscription[session.SubscriptionId] = session;
            startup.SetResult(session);
        }
        catch (Exception error)
        {
            if (monitor is not null)
            {
                try { await monitor.DisposeAsync().ConfigureAwait(false); }
                catch (Exception cleanupError) { error = new AggregateException(error, cleanupError); }
            }
            lock (_lifecycleGate) _byRoot.Remove(workspaceRoot);
            if (error is OperationCanceledException canceled) startup.SetCanceled(canceled.CancellationToken);
            else
            {
                startup.SetException(error);
                // All waiters may have canceled by the time owned startup fails.
                _ = startup.Task.Exception;
            }
        }
    }
}

/// <summary>
/// Associates an opaque MCP subscription with one owned live workspace monitor.
/// </summary>
/// <param name="SubscriptionId">The opaque subscription identifier.</param>
/// <param name="Monitor">The owned live workspace monitor.</param>
public sealed record WorkspaceGraphSession(
    string SubscriptionId,
    WorkspaceGraphMonitor Monitor);
