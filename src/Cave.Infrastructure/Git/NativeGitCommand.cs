using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using Cave.Application;

namespace Cave.Infrastructure.Git;

/// <summary>Runs one native Git command with private, redirected standard streams.</summary>
internal static class NativeGitCommand
{
    /// <summary>Returns the tracked and unignored workspace paths, or null for a standalone non-Git workspace.</summary>
    internal static async Task<IReadOnlySet<string>?> ReadSourcePathsAsync(string workspaceRoot, CancellationToken cancellationToken)
    {
        var directory = new DirectoryInfo(workspaceRoot);
        while (directory is not null && !HasWorktreeBoundary(directory.FullName))
        {
            directory = directory.Parent;
        }
        if (directory is null) return null;

        var output = await RunAsync(workspaceRoot,
            ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], cancellationToken)
            .ConfigureAwait(false);
        return output.Split('\0', StringSplitOptions.RemoveEmptyEntries)
            .ToHashSet(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    }

    internal static bool HasWorktreeBoundary(string directory) =>
        Directory.Exists(Path.Combine(directory, ".git")) || File.Exists(Path.Combine(directory, ".git"));

    internal static Task<string> RunAsync(
        string workspaceRoot,
        IReadOnlyList<string> arguments,
        CancellationToken cancellationToken) =>
        RunAsync(workspaceRoot, arguments, (reader, token) => reader.ReadToEndAsync(token), cancellationToken);

    internal static async Task<T> RunAsync<T>(
        string workspaceRoot,
        IReadOnlyList<string> arguments,
        Func<StreamReader, CancellationToken, Task<T>> readOutput,
        CancellationToken cancellationToken)
    {
        var startInfo = CreateStartInfo(workspaceRoot, arguments);

        using var process = new Process { StartInfo = startInfo };
        try
        {
            if (!process.Start())
            {
                throw new GitDeltaUnavailableException("The native Git process could not be started.");
            }

            // CONSTRAINT: CAVE can run over an MCP stdio transport. Native children must never inherit
            // that input handle because a child read would compete with or indefinitely hold JSON-RPC input.
            process.StandardInput.Close();
        }
        catch (Win32Exception exception)
        {
            throw new GitDeltaUnavailableException(
                "The native Git executable is unavailable on this machine.",
                exception);
        }

        var standardError = process.StandardError.ReadToEndAsync(cancellationToken);
        T output;
        try
        {
            output = await readOutput(process.StandardOutput, cancellationToken).ConfigureAwait(false);
            await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) when (process.HasExited) { }
            throw;
        }

        var error = await standardError.ConfigureAwait(false);
        if (process.ExitCode != 0)
        {
            var command = string.Join(' ', arguments.Take(2));
            throw new GitDeltaUnavailableException(
                $"Git {command} failed for '{workspaceRoot}': {error.Trim()}");
        }

        return output;
    }

    internal static ProcessStartInfo CreateStartInfo(
        string workspaceRoot,
        IReadOnlyList<string> arguments)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = "git",
            WorkingDirectory = workspaceRoot,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        startInfo.Environment["GIT_OPTIONAL_LOCKS"] = "0";
        foreach (var argument in arguments)
        {
            startInfo.ArgumentList.Add(argument);
        }

        return startInfo;
    }

}
