namespace Inventory.Api.Clients;

public interface ISupplierClient { Task OrderMore(string sku, int qty); }

public class SupplierClient : ISupplierClient
{
    private readonly HttpClient _http;
    public SupplierClient(HttpClient http) { _http = http; }

    public async Task OrderMore(string sku, int qty)
    {
        await _http.PostAsJsonAsync("purchase-orders", new { sku, qty });
    }
}
