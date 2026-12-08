import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';

@Injectable()
export class BillingClient {
  private readonly baseUrl = process.env.BILLING_API_URL;
  constructor(private readonly http: HttpService) {}

  createInvoice(orderId: number, total: number) {
    return this.http.post(`${this.baseUrl}/invoices`, { orderId, total });
  }
}
