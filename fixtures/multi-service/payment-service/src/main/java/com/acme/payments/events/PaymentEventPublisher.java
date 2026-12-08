package com.acme.payments.events;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

@Component
public class PaymentEventPublisher {
    private final KafkaTemplate<String, Object> kafka;
    @Value("${payments.topic.completed}") private String completedTopic;
    public PaymentEventPublisher(KafkaTemplate<String, Object> kafka) { this.kafka = kafka; }

    public void paymentCompleted(Payment payment) {
        kafka.send(completedTopic, payment.getId(), payment);
    }
}
