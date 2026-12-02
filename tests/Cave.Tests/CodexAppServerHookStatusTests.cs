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

    private static JsonElement Reply(object[] hooks, string[] errors) =>
        JsonSerializer.SerializeToElement(new { result = new { data = new[] { new { hooks, errors } } } });
}
