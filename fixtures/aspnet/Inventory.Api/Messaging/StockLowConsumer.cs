using MassTransit;
using Inventory.Api.Services;

namespace Inventory.Api.Messaging;

public class StockLowConsumer : IConsumer<StockLow>
{
    private readonly AlertMailer _mailer;
    public StockLowConsumer(AlertMailer mailer) { _mailer = mailer; }

    public async Task Consume(ConsumeContext<StockLow> context)
    {
        await _mailer.SendLowStockAlert(context.Message.Sku);
    }
}

public record StockLow(string Sku, int Quantity);
