using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Cave.Application;
using Cave.Domain;

namespace Cave.Infrastructure.Git;

/// <summary>
/// Reads deterministic working-tree changes through the native Git command-line contract.
/// </summary>
public sealed partial class NativeGitDeltaProvider : IGitDeltaProvider
{
    private static readonly StringComparer PathComparer = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    /// <inheritdoc />
    public async Task<GitDeltaResult> ReadAsync(
        string workspaceRoot,
        GitBaselineRequest baseline,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workspaceRoot);
        var canonicalRoot = Path.GetFullPath(workspaceRoot);
        if (!Directory.Exists(canonicalRoot))
        {
            throw new GitDeltaUnavailableException(
                $"Git workspace root '{canonicalRoot}' does not exist.");
        }

        var resolvedBaseline = await ResolveBaselineAsync(canonicalRoot, baseline, cancellationToken)
            .ConfigureAwait(false);
        var worktreeIdentity = await ReadWorktreeIdentityAsync(canonicalRoot, cancellationToken)
            .ConfigureAwait(false);
        var statuses = ParseNameStatus(await NativeGitCommand.RunAsync(
            canonicalRoot,
            ["diff", "--relative", "--name-status", "-z", "--find-renames", resolvedBaseline.ResolvedSha, "--", "."],
            cancellationToken).ConfigureAwait(false));
        var statistics = ParseNumStat(await NativeGitCommand.RunAsync(
            canonicalRoot,
            ["diff", "--relative", "--numstat", "-z", "--find-renames", resolvedBaseline.ResolvedSha, "--", "."],
            cancellationToken).ConfigureAwait(false));
        // Read every tracked patch in one native process, without holding the patch text in memory.
        var hunksByPath = statistics.Values.Any(statistic => !statistic.IsBinary && (statistic.Additions > 0 || statistic.Deletions > 0))
            ? await NativeGitCommand.RunAsync(canonicalRoot,
                ["-c", "core.quotePath=false", "diff", "--relative", "--unified=0", "--no-ext-diff", "--no-color",
                    "--src-prefix=a/", "--dst-prefix=b/", "--find-renames", "--submodule=short", resolvedBaseline.ResolvedSha, "--", "."],
                ParseHunksAsync, cancellationToken).ConfigureAwait(false)
            : new Dictionary<string, List<GitHunkDelta>>(PathComparer);

        var files = new List<GitFileDelta>();
        foreach (var status in statuses)
        {
            var statistic = statistics.GetValueOrDefault(status.FilePath);
            var hunks = statistic is null || statistic.IsBinary ? null : hunksByPath.GetValueOrDefault(status.FilePath);
            files.Add(new GitFileDelta(
                status.FilePath,
                status.PreviousPath,
                status.Kind,
                statistic?.Additions ?? 0,
                statistic?.Deletions ?? 0,
                statistic?.IsBinary ?? false,
                hunks ?? []));
        }

        var untrackedOutput = await NativeGitCommand.RunAsync(
            canonicalRoot,
            ["ls-files", "--others", "--exclude-standard", "-z", "--", "."],
            cancellationToken).ConfigureAwait(false);
        foreach (var path in SplitNullTerminated(untrackedOutput))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var normalizedPath = NormalizePath(path);
            var absolutePath = Path.GetFullPath(Path.Combine(canonicalRoot, normalizedPath));
            if (!absolutePath.StartsWith(canonicalRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                || !File.Exists(absolutePath))
            {
                continue;
            }

            bool isBinary;
            int additions;
            try
            {
                isBinary = IsBinaryFile(absolutePath);
                additions = isBinary ? 0 : CountLines(absolutePath, cancellationToken);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                // CONSTRAINT: a running tool may exclusively own an untracked log. Its unreadable
                // Git evidence must not prevent the independent architecture and activity snapshot.
                throw new GitDeltaUnavailableException(
                    $"Git cannot read untracked file '{normalizedPath}': {exception.Message}",
                    exception);
            }
            files.Add(new GitFileDelta(
                normalizedPath,
                null,
                GitFileChangeKind.Untracked,
                additions,
                0,
                isBinary,
                isBinary || additions == 0
                    ? []
                    : [new GitHunkDelta(0, 0, 1, additions)]));
        }

        return new GitDeltaResult(
            resolvedBaseline,
            worktreeIdentity,
            files.OrderBy(file => file.FilePath, StringComparer.OrdinalIgnoreCase).ToArray());
    }

    private static async Task<GitWorktreeIdentity> ReadWorktreeIdentityAsync(
        string workspaceRoot,
        CancellationToken cancellationToken)
    {
        var headSha = (await NativeGitCommand.RunAsync(
            workspaceRoot,
            ["rev-parse", "--verify", "HEAD^{commit}"],
            cancellationToken).ConfigureAwait(false)).Trim();
        var branch = (await NativeGitCommand.RunAsync(
            workspaceRoot,
            ["rev-parse", "--abbrev-ref", "HEAD"],
            cancellationToken).ConfigureAwait(false)).Trim();

        return new GitWorktreeIdentity(
            headSha,
            branch.Equals("HEAD", StringComparison.Ordinal) ? null : branch);
    }

    private static async Task<GitBaseline> ResolveBaselineAsync(
        string workspaceRoot,
        GitBaselineRequest request,
        CancellationToken cancellationToken)
    {
        var requestedReference = request.Kind switch
        {
            GitBaselineKind.Upstream => "@{upstream}",
            GitBaselineKind.Head => "HEAD",
            GitBaselineKind.Commit when !string.IsNullOrWhiteSpace(request.Commit) => request.Commit,
            GitBaselineKind.Commit => throw new GitDeltaUnavailableException(
                "The configured commit baseline requires a Git revision."),
            _ => throw new InvalidOperationException($"Unsupported Git baseline kind '{request.Kind}'."),
        };
        var resolvedSha = (await NativeGitCommand.RunAsync(
            workspaceRoot,
            ["rev-parse", "--verify", $"{requestedReference}^{{commit}}"],
            cancellationToken).ConfigureAwait(false)).Trim();
        var displayReference = request.Kind == GitBaselineKind.Upstream
            ? (await NativeGitCommand.RunAsync(
                workspaceRoot,
                ["rev-parse", "--abbrev-ref", "--symbolic-full-name", requestedReference],
                cancellationToken).ConfigureAwait(false)).Trim()
            : requestedReference;

        return new GitBaseline(request.Kind, displayReference, resolvedSha);
    }

    private static List<GitFileStatus> ParseNameStatus(string output)
    {
        var tokens = SplitNullTerminated(output);
        var files = new List<GitFileStatus>();
        for (var index = 0; index < tokens.Length;)
        {
            var status = tokens[index++];
            if (string.IsNullOrEmpty(status) || index >= tokens.Length)
            {
                break;
            }

            var code = status[0];
            if ((code == 'R' || code == 'C') && index + 1 < tokens.Length)
            {
                var previousPath = NormalizePath(tokens[index++]);
                var currentPath = NormalizePath(tokens[index++]);
                files.Add(new GitFileStatus(
                    currentPath,
                    previousPath,
                    code == 'R' ? GitFileChangeKind.Renamed : GitFileChangeKind.Added));
                continue;
            }

            var filePath = NormalizePath(tokens[index++]);
            files.Add(new GitFileStatus(filePath, null, code switch
            {
                'A' => GitFileChangeKind.Added,
                'D' => GitFileChangeKind.Deleted,
                _ => GitFileChangeKind.Modified,
            }));
        }

        return files;
    }

    private static Dictionary<string, GitFileStatistic> ParseNumStat(string output)
    {
        var tokens = SplitNullTerminated(output);
        var statistics = new Dictionary<string, GitFileStatistic>(PathComparer);
        for (var index = 0; index < tokens.Length; index++)
        {
            var token = tokens[index].AsSpan();
            var firstTab = token.IndexOf('\t');
            if (firstTab < 0) continue;
            var rest = token[(firstTab + 1)..];
            var secondTab = rest.IndexOf('\t');
            if (secondTab < 0) continue;
            var additions = token[..firstTab];
            var deletions = rest[..secondTab];
            var path = rest[(secondTab + 1)..].ToString();
            if (path.Length == 0 && index + 2 < tokens.Length) path = tokens[index += 2];

            var isBinary = additions.SequenceEqual("-") || deletions.SequenceEqual("-");
            statistics[NormalizePath(path)] = new GitFileStatistic(
                isBinary ? 0 : int.Parse(additions, CultureInfo.InvariantCulture),
                isBinary ? 0 : int.Parse(deletions, CultureInfo.InvariantCulture),
                isBinary);
        }

        return statistics;
    }

    private static async Task<Dictionary<string, List<GitHunkDelta>>> ParseHunksAsync(StreamReader reader, CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, List<GitHunkDelta>>(PathComparer);
        var readingFileHeader = false;
        string? oldPath = null;
        string? newPath = null;
        while (await reader.ReadLineAsync(cancellationToken).ConfigureAwait(false) is { } line)
        {
            if (line.StartsWith("diff --git ", StringComparison.Ordinal))
            {
                oldPath = newPath = null;
                readingFileHeader = true;
                continue;
            }
            if (readingFileHeader && line.StartsWith("--- ", StringComparison.Ordinal))
                oldPath = ReadPatchPath(line.AsSpan(4), "a/");
            else if (readingFileHeader && line.StartsWith("+++ ", StringComparison.Ordinal))
                newPath = ReadPatchPath(line.AsSpan(4), "b/");
            if (!line.StartsWith("@@ ", StringComparison.Ordinal)) continue;

            readingFileHeader = false;
            var path = newPath ?? oldPath;
            if (path is null) throw new GitDeltaUnavailableException("Git returned a hunk without a tracked file header.");
            var match = HunkHeader().Match(line);
            if (!match.Success) continue;
            if (!result.TryGetValue(path, out var hunks)) result[path] = hunks = [];

            hunks.Add(new GitHunkDelta(
                ParseInt(match.Groups["oldStart"].Value),
                ParseCount(match.Groups["oldCount"].Value),
                ParseInt(match.Groups["newStart"].Value),
                ParseCount(match.Groups["newCount"].Value)));
        }

        return result;
    }

    private static string? ReadPatchPath(ReadOnlySpan<char> header, string prefix)
    {
        // Git appends a tab separator to a plain path containing spaces. A literal tab is C-quoted.
        header = header.TrimEnd('\t');
        var path = header.Length >= 2 && header[0] == '"' && header[^1] == '"'
            ? DecodeQuotedPath(header[1..^1]) : header.ToString();
        return path.StartsWith(prefix, StringComparison.Ordinal) ? NormalizePath(path[prefix.Length..]) : null;
    }

    private static string DecodeQuotedPath(ReadOnlySpan<char> input)
    {
        // core.quotePath=false leaves UTF-8 names intact. Git still escapes control characters and quotes.
        var name = new StringBuilder(input.Length);
        for (var index = 0; index < input.Length; index++)
        {
            var character = input[index];
            if (character == '\\' && ++index < input.Length)
            {
                character = input[index];
                if (character is >= '0' and <= '7' && index + 2 < input.Length)
                {
                    character = (char)(((character - '0') * 8 + input[index + 1] - '0') * 8 + input[index + 2] - '0');
                    index += 2;
                }
                else character = character switch
                {
                    'a' => '\a', 'b' => '\b', 't' => '\t', 'n' => '\n',
                    'v' => '\v', 'f' => '\f', 'r' => '\r', _ => character,
                };
            }
            name.Append(character);
        }
        return name.ToString();
    }

    private static int ParseInt(string value) => int.Parse(value, CultureInfo.InvariantCulture);

    private static int ParseCount(string value) => string.IsNullOrEmpty(value) ? 1 : ParseInt(value);

    private static string[] SplitNullTerminated(string value) =>
        value.Split('\0', StringSplitOptions.RemoveEmptyEntries);

    private static string NormalizePath(string path) => path.Replace('\\', '/').TrimStart('/');

    private static bool IsBinaryFile(string path)
    {
        using var stream = File.OpenRead(path);
        Span<byte> buffer = stackalloc byte[8192];
        var read = stream.Read(buffer);
        return buffer[..read].Contains((byte)0);
    }

    private static int CountLines(string path, CancellationToken cancellationToken)
    {
        var count = 0;
        foreach (var _ in File.ReadLines(path))
        {
            cancellationToken.ThrowIfCancellationRequested();
            count++;
        }

        return count;
    }

    [GeneratedRegex(
        "^@@ -(?<oldStart>\\d+)(?:,(?<oldCount>\\d+))? \\+(?<newStart>\\d+)(?:,(?<newCount>\\d+))? @@",
        RegexOptions.CultureInvariant)]
    private static partial Regex HunkHeader();

    private sealed record GitFileStatus(
        string FilePath,
        string? PreviousPath,
        GitFileChangeKind Kind);

    private sealed record GitFileStatistic(
        int Additions,
        int Deletions,
        bool IsBinary);
}
