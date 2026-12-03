using System.Text.Json;
using Cave.Infrastructure.Codex;

namespace Cave.Tests;

/// <summary>Verifies that trust and enablement come from Codex's discovered CAVE hook state.</summary>
public sealed class CodexAppServerHookStatusTests
{
    /// <summary>Classifies CAVE hooks independently of other installed plugins.</summary>
    [Theory]
    [InlineData(true, "trusted", CaveHookStatus.Trusted)]
    [InlineData(true, "modified", CaveHookStatus.ReviewRequired)]
    [InlineData(true, "untrusted", CaveHookStatus.ReviewRequired)]
    [InlineData(false, "modified", CaveHookStatus.Disabled)]
    [InlineData(true, "unknown", CaveHookStatus.Unavailable)]
    public void ReportsTheEffectiveCaveState(bool enabled, string trustStatus, CaveHookStatus expected)
    {
        var response = Reply([
            new { pluginId = "another@personal", enabled = true, trustStatus = "modified" },
            new { pluginId = "cave@personal", enabled, trustStatus },
        ], []);

        Assert.Equal(expected, CodexAppServerHookStatus.ReadStatus(response));
    }

    /// <summary>Distinguishes a successful empty discovery from an unsuccessful discovery.</summary>
    [Fact]
    public void SeparatesMissingHooksFromDiscoveryFailure()
    {
        Assert.Equal(CaveHookStatus.Missing, CodexAppServerHookStatus.ReadStatus(Reply([], [])));
        Assert.Equal(CaveHookStatus.Unavailable, CodexAppServerHookStatus.ReadStatus(Reply([], ["failed discovery"])));
    }

    /// <summary>Standalone commands cannot be reported as the packaged Desktop backend.</summary>
    [Theory]
    [InlineData("OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0/app/resources/codex.exe", true)]
    [InlineData("OpenAI.Codex_26.1120.6357.0_x64__different/app/resources/codex.exe", false)]
    [InlineData("OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0/app/Codex.exe", false)]
    [InlineData("../npm/codex.cmd", false)]
    public void RecognizesOnlyThePackagedDesktopBackend(string relativePath, bool expected)
    {
        var windowsApps = Path.GetFullPath("WindowsApps");
        var path = Path.GetFullPath(Path.Combine(windowsApps, relativePath));
        Assert.Equal(expected, CodexAppServerHookStatus.IsPackagedWindowsDesktopBackend(windowsApps, path));
    }

    private static JsonElement Reply(object[] hooks, string[] errors) =>
        JsonSerializer.SerializeToElement(new { result = new { data = new[] { new { hooks, errors } } } });
}
