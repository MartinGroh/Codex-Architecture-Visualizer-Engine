using System.Diagnostics;
using Cave.Application;
using Cave.Domain;
using Cave.Infrastructure.Git;

namespace Cave.Tests;

/// <summary>
/// Verifies the native Git adapter against a real isolated repository.
/// </summary>
public sealed class NativeGitDeltaProviderTests
{
    /// <summary>
    /// Verifies that native Git cannot inherit and consume an owning MCP stdio transport.
    /// </summary>
    [Fact]
    public void GitProcessUsesClosedPrivateStandardInput()
    {
        var startInfo = NativeGitCommand.CreateStartInfo(
            Path.GetTempPath(),
            ["rev-parse", "--verify", "HEAD^{commit}"]);

        Assert.True(startInfo.RedirectStandardInput);
        Assert.True(startInfo.RedirectStandardOutput);
        Assert.True(startInfo.RedirectStandardError);
        Assert.False(startInfo.UseShellExecute);
    }

    /// <summary>
    /// Verifies tracked hunks and untracked files relative to an exact HEAD baseline.
    /// </summary>
    [Fact]
    public async Task ReadAsyncReturnsTrackedAndUntrackedChanges()
    {
        var repository = Path.Combine(Path.GetTempPath(), "cave-git-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(repository);

        try
        {
            RunGit(repository, "init");
            RunGit(repository, "config", "user.email", "cave-tests@example.invalid");
            RunGit(repository, "config", "user.name", "CAVE Tests");
            await File.WriteAllTextAsync(
                Path.Combine(repository, "Tracked.cs"),
                "alpha\nbeta\n",
                CancellationToken.None);
            RunGit(repository, "add", "Tracked.cs");
            RunGit(repository, "commit", "-m", "baseline");

            await File.WriteAllTextAsync(
                Path.Combine(repository, "Tracked.cs"),
                "alpha\nbeta changed\ngamma\n",
                CancellationToken.None);
            await File.WriteAllTextAsync(
                Path.Combine(repository, "Untracked.ts"),
                "one\ntwo\n",
                CancellationToken.None);

            var result = await new NativeGitDeltaProvider().ReadAsync(
                repository,
                new GitBaselineRequest(GitBaselineKind.Head, null),
                CancellationToken.None);

            Assert.Equal(GitBaselineKind.Head, result.Baseline.Kind);
            Assert.Equal(40, result.Baseline.ResolvedSha.Length);
            Assert.Equal(40, result.Worktree.HeadSha.Length);
            Assert.False(string.IsNullOrWhiteSpace(result.Worktree.Branch));
            var tracked = Assert.Single(result.Files, file => file.FilePath == "Tracked.cs");
            Assert.Equal(GitFileChangeKind.Modified, tracked.Kind);
            Assert.Equal(2, tracked.Additions);
            Assert.Equal(1, tracked.Deletions);
            Assert.NotEmpty(tracked.Hunks);
            var untracked = Assert.Single(result.Files, file => file.FilePath == "Untracked.ts");
            Assert.Equal(GitFileChangeKind.Untracked, untracked.Kind);
            Assert.Equal(2, untracked.Additions);
        }
        finally
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(
                repository,
                "*",
                SearchOption.AllDirectories))
            {
                File.SetAttributes(path, FileAttributes.Normal);
            }

            Directory.Delete(repository, recursive: true);
        }
    }

    /// <summary>Associates batched hunks with the exact old/new path across deletes, renames, and quoted names.</summary>
    [Fact]
    public async Task BatchedPatchKeepsDistinctPathsAndHunkRanges()
    {
        var repository = Directory.CreateTempSubdirectory("cave-git-batched-").FullName;
        try
        {
            RunGit(repository, "init");
            RunGit(repository, "config", "user.email", "cave-tests@example.invalid");
            RunGit(repository, "config", "user.name", "CAVE Tests");
            RunGit(repository, "config", "diff.noprefix", "true");
            const string modified = "Blåbær with spaces.cs";
            const string removed = "Delete this.cs";
            const string renamed = "Flyttet fil.cs";
            const string original = "Original.cs";
            var quoted = OperatingSystem.IsWindows() ? "Another with spaces.cs" : "quoted\tname.cs";
            var content = string.Join('\n', Enumerable.Range(1, 12).Select(i => $"line {i}")) + "\n";
            foreach (var file in new[] { modified, original, quoted })
                await File.WriteAllTextAsync(Path.Combine(repository, file), content);
            await File.WriteAllTextAsync(Path.Combine(repository, removed), "deleted first\ndeleted second\ndeleted third\n");
            RunGit(repository, "add", "--", ".");
            RunGit(repository, "commit", "-m", "baseline");
            await File.WriteAllTextAsync(Path.Combine(repository, modified), content.Replace("line 2\n", "changed second\n", StringComparison.Ordinal));
            await File.WriteAllTextAsync(Path.Combine(repository, quoted), content.Replace("line 5\n", "changed fifth\n", StringComparison.Ordinal));
            File.Delete(Path.Combine(repository, removed));
            RunGit(repository, "mv", "--", original, renamed);
            await File.WriteAllTextAsync(Path.Combine(repository, renamed), content.Replace("line 9\n", "changed ninth\n", StringComparison.Ordinal));

            var result = await new NativeGitDeltaProvider().ReadAsync(repository,
                new GitBaselineRequest(GitBaselineKind.Head, null), CancellationToken.None);
            Assert.Equal(4, result.Files.Count);
            var byPath = result.Files.ToDictionary(file => file.FilePath, StringComparer.Ordinal);
            Assert.Equal(new GitHunkDelta(2, 1, 2, 1), Assert.Single(byPath[modified].Hunks));
            Assert.Equal(new GitHunkDelta(5, 1, 5, 1), Assert.Single(byPath[quoted].Hunks));
            Assert.Equal(new GitHunkDelta(1, 3, 0, 0), Assert.Single(byPath[removed].Hunks));
            Assert.Equal(GitFileChangeKind.Renamed, byPath[renamed].Kind);
            Assert.Equal(original, byPath[renamed].PreviousPath);
            Assert.Equal(new GitHunkDelta(9, 1, 9, 1), Assert.Single(byPath[renamed].Hunks));
        }
        finally
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(repository, "*", SearchOption.AllDirectories))
                File.SetAttributes(path, FileAttributes.Normal);
            Directory.Delete(repository, recursive: true);
        }
    }

    /// <summary>
    /// Verifies that an exclusively owned untracked log makes only Git unavailable and recovers after release.
    /// </summary>
    [Fact]
    public async Task ReadAsyncReportsLockedUntrackedFileAndRecoversAfterRelease()
    {
        var repository = Path.Combine(Path.GetTempPath(), "cave-git-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(repository);

        try
        {
            RunGit(repository, "init");
            RunGit(repository, "config", "user.email", "cave-tests@example.invalid");
            RunGit(repository, "config", "user.name", "CAVE Tests");
            await File.WriteAllTextAsync(Path.Combine(repository, "Tracked.cs"), "baseline\n");
            RunGit(repository, "add", "Tracked.cs");
            RunGit(repository, "commit", "-m", "baseline");

            var logPath = Path.Combine(repository, "preview-update.log");
            await File.WriteAllTextAsync(logPath, "running\n");
            var provider = new NativeGitDeltaProvider();
            var baseline = new GitBaselineRequest(GitBaselineKind.Head, null);

            using (var lockedLog = new FileStream(logPath, FileMode.Open, FileAccess.Write, FileShare.None))
            {
                var exception = await Assert.ThrowsAsync<GitDeltaUnavailableException>(() =>
                    provider.ReadAsync(repository, baseline, CancellationToken.None));
                Assert.Contains("preview-update.log", exception.Message, StringComparison.Ordinal);
                Assert.IsType<IOException>(exception.InnerException);

                var overlay = await new GitDeltaService(provider, baseline).GetAsync(
                    repository, ArchitectureGraph.Create([], []), CancellationToken.None);
                Assert.Equal(GitDeltaStatus.Unavailable, overlay.Status);
                Assert.Contains("preview-update.log", overlay.Error, StringComparison.Ordinal);
                Assert.Empty(overlay.Files);
            }

            var recovered = await provider.ReadAsync(repository, baseline, CancellationToken.None);
            var log = Assert.Single(recovered.Files, file => file.FilePath == "preview-update.log");
            Assert.Equal(GitFileChangeKind.Untracked, log.Kind);
            Assert.Equal(1, log.Additions);
        }
        finally
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(repository, "*", SearchOption.AllDirectories))
            {
                File.SetAttributes(path, FileAttributes.Normal);
            }

            Directory.Delete(repository, recursive: true);
        }
    }

    private static void RunGit(string workingDirectory, params string[] arguments)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = "git",
            WorkingDirectory = workingDirectory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var argument in arguments)
        {
            startInfo.ArgumentList.Add(argument);
        }

        using var process = Process.Start(startInfo) ?? throw new InvalidOperationException("Git did not start.");
        process.WaitForExit();
        var error = process.StandardError.ReadToEnd();
        Assert.True(process.ExitCode == 0, $"git {string.Join(' ', arguments)} failed: {error}");
    }
}
