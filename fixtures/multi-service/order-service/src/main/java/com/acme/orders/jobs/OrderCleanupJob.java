package com.acme.orders.jobs;

import com.acme.orders.data.OrderRepository;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

/** Removes unpaid orders older than one day. */
@Component
public class OrderCleanupJob {
    private final OrderRepository orderRepository;
    public OrderCleanupJob(OrderRepository orderRepository) { this.orderRepository = orderRepository; }

    @Scheduled(cron = "0 */15 * * * MON-FRI")
    public void purgeExpired() {
        orderRepository.deleteExpired(Instant.now().minus(1, ChronoUnit.DAYS));
    }
}
