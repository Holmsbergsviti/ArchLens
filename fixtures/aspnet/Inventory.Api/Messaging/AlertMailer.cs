using MailKit.Net.Smtp;

namespace Inventory.Api.Messaging;

public class AlertMailer
{
    private readonly SmtpClient _smtp = new SmtpClient();

    public async Task SendLowStockAlert(string sku)
    {
        await _smtp.SendAsync(BuildMessage(sku));
    }
}
