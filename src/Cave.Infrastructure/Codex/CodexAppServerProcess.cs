using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Cave.Infrastructure.Codex;

/// <summary>
/// Owns the canonical Codex App Server launch, JSON-line writes and bounded process cleanup.
/// </summary>
internal static class CodexAppServerProcess
{
    private static readonly Encoding StdioEncoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);

    /// <summary>Creates a redirected, windowless App Server process start definition.</summary>
    internal static ProcessStartInfo CreateStartInfo(string? configuredCommand)
    {
        var command = string.IsNullOrWhiteSpace(configuredCommand)
            ? ResolveCodexCommand()
            : configuredCommand.Trim();
        var startInfo = new ProcessStartInfo
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            // CONSTRAINT: JSON line streams use UTF-8 independently of the host console code page.
            // A BOM on stdin would corrupt the first JSON-RPC line.
            StandardInputEncoding = StdioEncoding,
            StandardOutputEncoding = StdioEncoding,
            StandardErrorEncoding = StdioEncoding,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        if (OperatingSystem.IsWindows()
            && (command.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase)
                || command.EndsWith(".bat", StringComparison.OrdinalIgnoreCase)))
        {
            startInfo.FileName = Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe";
            // CONSTRAINT: cmd.exe /s requires the outer quote pair in addition to the
            // quoted executable path. Without it, paths containing spaces close before
            // the JSON-RPC initialize response and surface as a misleading EOF.
            startInfo.Arguments = $"/d /s /c \"\"{command}\" app-server\"";
        }
        else
        {
            startInfo.FileName = command;
            startInfo.ArgumentList.Add("app-server");
        }

        return startInfo;
    }

    /// <summary>Writes one JSON-RPC request or notification as a flushed JSON line.</summary>
    internal static async Task WriteAsync(
        Process process,
        object request,
        CancellationToken cancellationToken)
    {
        var json = JsonSerializer.Serialize(request);
        await process.StandardInput.WriteLineAsync(json.AsMemory(), cancellationToken).ConfigureAwait(false);
        await process.StandardInput.FlushAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Terminates only the owned process tree and joins its exit independently of request cancellation.</summary>
    internal static async Task StopAsync(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }
        }
        catch (InvalidOperationException)
        {
            // The owned process may exit between the identity check and termination.
        }

        // CONSTRAINT: Kill only requests termination. Returning before exit leaves
        // Windows command files locked after cancellation, even after Process.Dispose.
        // Cleanup needs its own deadline because the request token may already be cancelled.
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            await process.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException exception) when (timeout.IsCancellationRequested)
        {
            throw new TimeoutException(
                "The owned Codex App Server did not exit within five seconds after termination.", exception);
        }
    }

    private static string ResolveCodexCommand()
    {
        // Honor Desktop's explicit selection for the existing native integration.
        return ResolveDesktopSelection() ?? ResolveStandaloneCommand();
    }

    internal static string? ResolveDesktopSelection()
    {
        var desktopCommand = Environment.GetEnvironmentVariable("CODEX_CLI_PATH");
        if (string.IsNullOrEmpty(desktopCommand)) return null;

        // Switching to PATH after a stale Desktop selection would silently change the protocol.
        desktopCommand = desktopCommand.Trim();
        if (!Path.IsPathFullyQualified(desktopCommand) || !File.Exists(desktopCommand))
        {
            throw new InvalidOperationException(
                "The Codex Desktop backend selected by CODEX_CLI_PATH is not an existing absolute executable path. "
                + "Relaunch CAVE from Codex Desktop or set Cave:CodexCommand explicitly.");
        }

        return desktopCommand;
    }

    internal static string ResolveStandaloneCommand()
    {
        if (!OperatingSystem.IsWindows())
        {
            return "codex";
        }

        foreach (var directory in (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var candidate = Path.Combine(directory, "codex.cmd");
            if (File.Exists(candidate))
            {
                return Path.GetFullPath(candidate);
            }
        }

        return "codex.cmd";
    }
}
