using Cave.Application;

/// <summary>Collects retained telemetry independently of graph, HTTP and MCP request latency.</summary>
internal sealed partial class AgentTelemetryHostedService(AgentTelemetryService telemetry, WorkspaceCatalogService catalog,
    TimeProvider clock, ILogger<AgentTelemetryHostedService> logger)
    : BackgroundService
{
    private static readonly TimeSpan DemandWindow = TimeSpan.FromSeconds(35);
    private static readonly TimeSpan CollectionInterval = TimeSpan.FromSeconds(15);
    private readonly object _demandGate = new();
    private readonly Dictionary<string, long> _projectDemand = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _wake = new(0, 1);
    private long? _machineDemand;

    internal void Observe(string? workspaceId)
    {
        lock (_demandGate)
        {
            var now = clock.GetTimestamp();
            if (workspaceId is null) _machineDemand = now;
            else _projectDemand[workspaceId] = now;
            if (_wake.CurrentCount == 0) _wake.Release();
        }
    }

    internal (bool Machine, int Workspaces) ReadDemandCounts()
    {
        var demand = ReadDemand();
        return (demand.Machine, demand.Projects.Count);
    }

    private (bool Machine, HashSet<string> Projects) ReadDemand()
    {
        lock (_demandGate)
        {
            var now = clock.GetTimestamp();
            if (_machineDemand is long since && clock.GetElapsedTime(since, now) >= DemandWindow) _machineDemand = null;
            foreach (var project in _projectDemand.Where(item => clock.GetElapsedTime(item.Value, now) >= DemandWindow).ToArray())
                _projectDemand.Remove(project.Key);
            return (_machineDemand.HasValue, _projectDemand.Keys.ToHashSet(StringComparer.Ordinal));
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var demand = ReadDemand();
                if (!demand.Machine && demand.Projects.Count == 0)
                {
                    await _wake.WaitAsync(stoppingToken).ConfigureAwait(false);
                    continue;
                }

                var workspaces = await catalog.ReadAvailableProjectsAsync(stoppingToken).ConfigureAwait(false);
                demand = ReadDemand();
                if (demand.Machine || demand.Projects.Count > 0)
                {
                    var scope = demand.Machine ? workspaces : workspaces.Where(entry => demand.Projects.Contains(entry.WorkspaceId)).ToArray();
                    await telemetry.CollectAsync(scope, stoppingToken, includeMachineHistory: demand.Machine).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException or InvalidOperationException)
            { CollectionUnavailable(logger, exception.GetType().Name); }
            await Task.Delay(CollectionInterval, clock, stoppingToken).ConfigureAwait(false);
        }
    }

    public override void Dispose()
    {
        base.Dispose();
        _wake.Dispose();
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Agent statistics collection is unavailable ({FailureType}).")]
    private static partial void CollectionUnavailable(ILogger logger, string failureType);
}
