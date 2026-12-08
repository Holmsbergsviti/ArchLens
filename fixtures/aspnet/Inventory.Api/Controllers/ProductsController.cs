using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Inventory.Api.Services;

namespace Inventory.Api.Controllers;

/// <summary>Manages warehouse products.</summary>
[ApiController]
[Route("api/[controller]")]
[Authorize]
public class ProductsController : ControllerBase
{
    private readonly IStockService _stockService;

    public ProductsController(IStockService stockService)
    {
        _stockService = stockService;
    }

    [HttpGet]
    public async Task<IActionResult> GetAll() => Ok(await _stockService.ListProducts());

    [HttpPost("{sku}/reserve")]
    public async Task<IActionResult> Reserve(string sku, [FromBody] ReserveRequest request)
    {
        var result = await _stockService.Reserve(sku, request.Quantity);
        return Ok(result);
    }
}
