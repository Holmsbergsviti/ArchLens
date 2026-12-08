package com.acme.orders.messaging;

import com.acme.orders.domain.Order;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

@Component
public class OrderEventPublisher {
    private final KafkaTemplate<String, Object> kafkaTemplate;
    @Value("${app.topics.order-created}")
    private String topic;

    public OrderEventPublisher(KafkaTemplate<String, Object> kafkaTemplate) { this.kafkaTemplate = kafkaTemplate; }

    public void publishOrderCreated(Order order) {
        kafkaTemplate.send(topic, String.valueOf(order.getId()), order);
    }
}
