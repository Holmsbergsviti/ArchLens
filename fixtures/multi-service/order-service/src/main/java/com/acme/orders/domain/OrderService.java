package com.acme.orders.domain;

import com.acme.orders.data.OrderRepository;
import com.acme.orders.integration.PaymentClient;
import com.acme.orders.messaging.OrderEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.List;

/**
 * Order lifecycle: pricing, payment and persistence.
 */
@Service
public class OrderService {
    private final OrderRepository orderRepository;
    private final PaymentClient paymentClient;
    private final OrderEventPublisher eventPublisher;
    private final PricingCalculator pricingCalculator;

    public OrderService(OrderRepository orderRepository, PaymentClient paymentClient,
                        OrderEventPublisher eventPublisher, PricingCalculator pricingCalculator) {
        this.orderRepository = orderRepository;
        this.paymentClient = paymentClient;
        this.eventPublisher = eventPublisher;
        this.pricingCalculator = pricingCalculator;
    }

    @Transactional
    public OrderDto placeOrder(CreateOrderRequest request) {
        var total = pricingCalculator.calculateTotal(request);
        var order = orderRepository.save(Order.from(request, total));
        paymentClient.charge(new ChargeRequest(order.getId(), total));
        eventPublisher.publishOrderCreated(order);
        return OrderDto.of(order);
    }

    public OrderDto findOrder(Long id) {
        return orderRepository.findById(id).map(OrderDto::of).orElseThrow();
    }

    public List<OrderDto> listOrders(String status) {
        return orderRepository.findByStatus(status).stream().map(OrderDto::of).toList();
    }

    public void markPaid(String orderId) {
        orderRepository.findById(Long.valueOf(orderId)).ifPresent(o -> {
            o.setStatus("PAID");
            orderRepository.save(o);
        });
    }
}
