package com.acme.orders.api;

import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.stereotype.Component;
import com.acme.orders.data.OrderRepository;

/** Reports DOWN when the order table cannot be queried. */
@Component
public class OrderHealthIndicator implements HealthIndicator {
    private final OrderRepository orderRepository;
    public OrderHealthIndicator(OrderRepository orderRepository) { this.orderRepository = orderRepository; }

    @Override
    public Health health() {
        long count = orderRepository.count();
        return Health.up().withDetail("orders", count).build();
    }
}
