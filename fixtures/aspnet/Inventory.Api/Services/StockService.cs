using Inventory.Api.Data;
using Inventory.Api.Clients;
using MassTransit;

namespace Inventory.Api.Services;

public interface IStockService
{
    Task<List<Product>> ListProducts();
    Task<int> GetLevel(string sku);
    Task<bool> Reserve(string sku, int qty);
    Task Ship(string sku, int qty);
}

public class StockService : IStockService
{
    private readonly InventoryDbContext _db;
    private readonly ISupplierClient _supplier;
    private readonly IPublishEndpoint _publish;

    public StockService(InventoryDbContext db, ISupplierClient supplier, IPublishEndpoint publish)
    {
        _db = db;
        _supplier = supplier;
        _publish = publish;
    }

    public async Task<List<Product>> ListProducts() => await _db.Products.ToListAsync();

    public async Task<int> GetLevel(string sku)
    {
        var p = await _db.Products.FirstAsync(x => x.Sku == sku);
        return p.Quantity;
    }

    public async Task<bool> Reserve(string sku, int qty)
    {
        var product = await _db.Products.FirstAsync(x => x.Sku == sku);
        if (product.Quantity < qty)
        {
            await _supplier.OrderMore(sku, qty);
            await _publish.Publish(new StockLow(sku, product.Quantity));
            return false;
        }
        product.Quantity -= qty;
        await _db.SaveChangesAsync();
        return true;
    }

    public async Task Ship(string sku, int qty)
    {
        var product = await _db.Products.FirstAsync(x => x.Sku == sku);
        if (qty <= 0)
        {
            throw new ArgumentException("qty must be positive");
        }
        product.Quantity -= qty;
        await _db.SaveChangesAsync();
    }
}
