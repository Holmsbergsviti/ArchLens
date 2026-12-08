import { Injectable, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClientKafka } from '@nestjs/microservices';
import { Order } from './order.entity';
import { BillingClient } from '../billing/billing.client';

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    private readonly billing: BillingClient,
    @Inject('KAFKA') private readonly kafka: ClientKafka,
  ) {}

  findAll() {
    return this.orders.find();
  }

  findOne(id: number) {
    return this.orders.findOneBy({ id });
  }

  async create(dto: any) {
    const order = await this.orders.save(dto);
    await this.billing.createInvoice(order.id, dto.total);
    this.kafka.emit('orders.created', order);
    return order;
  }

  async expireStale() {
    await this.orders.delete({ status: 'PENDING' });
  }
}
