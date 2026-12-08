import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrdersService } from './orders.service';

@Injectable()
export class OrderExpiryScheduler {
  constructor(private readonly ordersService: OrdersService) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async expire() {
    await this.ordersService.expireStale();
  }
}
