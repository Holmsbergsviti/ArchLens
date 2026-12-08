using Microsoft.Extensions.Diagnostics.HealthChecks;
using Inventory.Api.Data;

namespace Inventory.Api.Health;

public class DatabaseHealthCheck : IHealthCheck
{
    private readonly InventoryDbContext _db;
    public DatabaseHealthCheck(InventoryDbContext db) { _db = db; }

    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken ct = default)
    {
        return await _db.Database.CanConnectAsync(ct) ? HealthCheckResult.Healthy() : HealthCheckResult.Unhealthy();
    }
}
