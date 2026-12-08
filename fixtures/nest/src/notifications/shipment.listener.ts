import { Controller } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { OrdersService } from '../orders/orders.service';

@Controller()
export class ShipmentListener {
  constructor(private readonly ordersService: OrdersService) {}

  @EventPattern('shipments.dispatched')
  handleDispatched(@Payload() data: any) {
    return this.ordersService.findOne(data.orderId);
  }
}
