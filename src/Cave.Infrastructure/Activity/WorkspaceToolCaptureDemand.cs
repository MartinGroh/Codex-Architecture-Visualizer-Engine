using System.Diagnostics;
using System.Text.Json;
using Cave.Infrastructure.Files;

namespace Cave.Infrastructure.Activity;

/// <summary>Publishes short, workspace-scoped viewing demand for the independent Codex tool hooks.</summary>
/// <param name="clock">The clock shared with the local hook process.</param>
/// <param name="enabled">Whether this composition root serves real workspace evidence.</param>
public sealed class WorkspaceToolCaptureDemand(TimeProvider clock, bool enabled = true)
{
    private static readonly TimeSpan LeaseDuration = TimeSpan.FromSeconds(35);
    private static readonly TimeSpan RenewalInterval = TimeSpan.FromSeconds(10);
    private const int MaxRecentWorkspaces = 128;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly object _gate = new();
    private readonly Dictionary<string, long> _renewed = new(OperatingSystem.IsWindows()
        ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);

    /// <summary>Renews detailed capture for an explicit viewer read of this workspace. Internal snapshot reads for command receipts do not use it.</summary>
    /// <param name="workspaceRoot">The canonical root of a workspace currently being viewed.</param>
    /// <param name="cancellationToken">Cancels publication when the requesting viewer leaves.</param>
    public async ValueTask RenewAsync(string workspaceRoot, CancellationToken cancellationToken)
    {
        if (!enabled) return;
        cancellationToken.ThrowIfCancellationRequested();
        var now = clock.GetTimestamp();
        lock (_gate)
        {
            if (_renewed.TryGetValue(workspaceRoot, out var last) && clock.GetElapsedTime(last, now) < RenewalInterval) return;
            if (_renewed.Count == MaxRecentWorkspaces && !_renewed.ContainsKey(workspaceRoot))
                _renewed.Remove(_renewed.Keys.First());
            _renewed[workspaceRoot] = now;
        }

        var directory = Path.Combine(workspaceRoot, ".cave", "activity");
        var temporary = Path.Combine(directory, $".viewer-demand-{Guid.NewGuid():N}.tmp");
        try
        {
            Directory.CreateDirectory(directory);
            await using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                bufferSize: 4096, FileOptions.Asynchronous))
            {
                var issuedAt = clock.GetUtcNow();
                await JsonSerializer.SerializeAsync(stream, new DemandRecord(1, issuedAt, issuedAt + LeaseDuration),
                    JsonOptions, cancellationToken).ConfigureAwait(false);
            }
            await AtomicFilePublisher.PublishAsync(temporary, Path.Combine(directory, "viewer-demand.json"), cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Trace.TraceWarning("CAVE could not publish tool-capture demand for '{0}': {1}", workspaceRoot, error.Message);
        }
        finally
        {
            if (cancellationToken.IsCancellationRequested)
            {
                lock (_gate)
                {
                    if (_renewed.TryGetValue(workspaceRoot, out var last) && last == now) _renewed.Remove(workspaceRoot);
                }
            }
            if (File.Exists(temporary))
            {
                try { File.Delete(temporary); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                { Trace.TraceWarning("CAVE could not remove a tool-capture temporary file for '{0}': {1}", workspaceRoot, error.Message); }
            }
        }
    }

    private sealed record DemandRecord(int SchemaVersion, DateTimeOffset IssuedAtUtc, DateTimeOffset ExpiresAtUtc);
}
