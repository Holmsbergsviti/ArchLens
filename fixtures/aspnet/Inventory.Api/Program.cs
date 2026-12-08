using Inventory.Api.Services;
using Inventory.Api.Data;
using Inventory.Api.Clients;
using Inventory.Api.Workers;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddDbContext<InventoryDbContext>(o => o.UseNpgsql(builder.Configuration.GetConnectionString("Inventory")));
builder.Services.AddScoped<IStockService, StockService>();
builder.Services.AddHttpClient<ISupplierClient, SupplierClient>(c => c.BaseAddress = new Uri(builder.Configuration["Services:Supplier"]));
builder.Services.AddHostedService<RestockWorker>();
builder.Services.AddAuthentication().AddJwtBearer(o => o.Authority = builder.Configuration["Jwt:Authority"]);
builder.Services.AddHealthChecks().AddCheck<DatabaseHealthCheck>("db");

var app = builder.Build();
app.MapControllers();
app.MapHealthChecks("/health");

var stock = app.MapGroup("/api/stock");
stock.MapGet("/{sku}", async (string sku, IStockService service) => await service.GetLevel(sku));

app.Run();
