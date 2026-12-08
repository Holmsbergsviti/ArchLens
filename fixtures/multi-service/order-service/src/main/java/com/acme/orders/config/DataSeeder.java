package com.acme.orders.config;

import com.acme.orders.data.OrderRepository;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;

@Component
public class DataSeeder implements CommandLineRunner {
    private final OrderRepository orderRepository;
    public DataSeeder(OrderRepository orderRepository) { this.orderRepository = orderRepository; }

    @Override
    public void run(String... args) {
        if (orderRepository.count() == 0) orderRepository.saveAll(SampleData.orders());
    }
}
