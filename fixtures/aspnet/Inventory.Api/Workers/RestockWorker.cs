using Inventory.Api.Data;

namespace Inventory.Api.Workers;

/// <summary>Checks stock levels every 10 minutes.</summary>
public class RestockWorker : BackgroundService
{
    private readonly InventoryDbContext _db;
    public RestockWorker(InventoryDbContext db) { _db = db; }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(10));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            var low = await _db.Products.Where(p => p.Quantity < 5).ToListAsync();
        }
    }
}
