using System.ComponentModel;
using System.Diagnostics;
using System.Text.Json;

namespace Cave.Infrastructure.Codex;

/// <summary>Reports whether the installed CAVE hooks are eligible to capture live activity.</summary>
public enum CaveHookStatus
{
    /// <summary>Codex trusts and enables the installed definitions.</summary>
    Trusted,
    /// <summary>At least one enabled definition needs trust review.</summary>
    ReviewRequired,
    /// <summary>At least one CAVE hook has been disabled.</summary>
    Disabled,
    /// <summary>Codex did not discover any CAVE hooks.</summary>
    Missing,
    /// <summary>Codex could not report the current state.</summary>
    Unavailable,
    /// <summary>The host is serving synthetic activity.</summary>
    Demo,
}

/// <summary>Reads effective hook trust through the local Codex App Server on demand.</summary>
/// <param name="workspaceRoot">A host-owned directory for Codex plugin discovery.</param>
/// <param name="codexCommand">The configured Codex command, or null for normal executable discovery.</param>
/// <param name="timeProvider">The monotonic clock used to limit repeated probes.</param>
public sealed class CodexAppServerHookStatus(string workspaceRoot, string? codexCommand, TimeProvider timeProvider) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private (long CheckedAt, CaveHookStatus Status)? _lastCheck;

    /// <summary>Checks the current Codex trust state. Concurrent callers share the result of one probe.</summary>
    /// <param name="cancellationToken">Signals when the caller no longer needs the result.</param>
    /// <returns>The reduced trust state without native command, path, or hash data.</returns>
    public async Task<CaveHookStatus> ReadAsync(CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_lastCheck is { } cached && timeProvider.GetElapsedTime(cached.CheckedAt) < TimeSpan.FromSeconds(3))
            {
                return cached.Status;
            }

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            CaveHookStatus status;
            try
            {
                status = await ProbeAsync(timeout.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                status = CaveHookStatus.Unavailable;
            }
            catch (Exception exception) when (exception is IOException or JsonException or InvalidOperationException
                or KeyNotFoundException or Win32Exception or TimeoutException)
            {
                status = CaveHookStatus.Unavailable;
            }

            _lastCheck = (timeProvider.GetTimestamp(), status);
            return status;
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <inheritdoc />
    public void Dispose() => _gate.Dispose();

    private async Task<CaveHookStatus> ProbeAsync(CancellationToken cancellationToken)
    {
        using var process = new Process { StartInfo = CodexAppServerProcess.CreateStartInfo(codexCommand) };
        if (!process.Start())
        {
            return CaveHookStatus.Unavailable;
        }

        var drainErrors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, cancellationToken);
        try
        {
            var reader = new CodexAppServerJsonReader(process.StandardOutput);
            await CodexAppServerProcess.WriteAsync(process, new
            {
                method = "initialize",
                id = 1,
                @params = new { clientInfo = new { name = "cave", version = "0.3.0" }, capabilities = new { experimentalApi = true } },
            }, cancellationToken).ConfigureAwait(false);
            using var initialized = await reader.ReadResponseAsync(1, cancellationToken).ConfigureAwait(false);
            if (!initialized.RootElement.TryGetProperty("result", out _))
            {
                return CaveHookStatus.Unavailable;
            }

            await CodexAppServerProcess.WriteAsync(process, new { method = "initialized" }, cancellationToken).ConfigureAwait(false);
            await CodexAppServerProcess.WriteAsync(process, new
            {
                method = "hooks/list",
                id = 2,
                @params = new { cwds = new[] { workspaceRoot } },
            }, cancellationToken).ConfigureAwait(false);
            using var reply = await reader.ReadResponseAsync(2, cancellationToken).ConfigureAwait(false);
            return ReadStatus(reply.RootElement);
        }
        finally
        {
            await CodexAppServerProcess.StopAsync(process).ConfigureAwait(false);
            try { await drainErrors.ConfigureAwait(false); }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { }
        }
    }

    internal static CaveHookStatus ReadStatus(JsonElement response)
    {
        var data = response.GetProperty("result").GetProperty("data");
        if (data.GetArrayLength() != 1 || data[0].GetProperty("errors").GetArrayLength() != 0)
        {
            return CaveHookStatus.Unavailable;
        }

        var hooks = data[0].GetProperty("hooks").EnumerateArray()
            .Where(hook => hook.TryGetProperty("pluginId", out var id)
                && id.GetString()?.StartsWith("cave@", StringComparison.OrdinalIgnoreCase) == true)
            .ToArray();
        if (hooks.Length == 0) return CaveHookStatus.Missing;
        var states = hooks.Where(hook => hook.GetProperty("enabled").GetBoolean())
            .Select(hook => hook.GetProperty("trustStatus").GetString()).ToArray();
        if (states.Any(state => state is "modified" or "untrusted")) return CaveHookStatus.ReviewRequired;
        if (states.Any(state => state is not ("trusted" or "managed"))) return CaveHookStatus.Unavailable;
        return states.Length == hooks.Length ? CaveHookStatus.Trusted : CaveHookStatus.Disabled;
    }
}
