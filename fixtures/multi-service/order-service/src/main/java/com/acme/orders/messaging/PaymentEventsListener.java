package com.acme.orders.messaging;

import com.acme.orders.domain.OrderService;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;

@Component
public class PaymentEventsListener {
    private final OrderService orderService;
    public PaymentEventsListener(OrderService orderService) { this.orderService = orderService; }

    @KafkaListener(topics = "${app.topics.payment-completed}", groupId = "order-service")
    public void onPaymentCompleted(PaymentCompleted event) {
        orderService.markPaid(event.orderId());
    }
}
