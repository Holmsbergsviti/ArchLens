package com.acme.notify;

import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

@Component
public class OrderEventsListener {
    private static final String AUDIT_TOPIC = "notifications.audit";
    private final EmailService emailService;
    private final KafkaTemplate<String, String> kafkaTemplate;

    public OrderEventsListener(EmailService emailService, KafkaTemplate<String, String> kafkaTemplate) {
        this.emailService = emailService;
        this.kafkaTemplate = kafkaTemplate;
    }

    @KafkaListener(topics = "orders.created")
    public void onOrderCreated(OrderCreated event) {
        emailService.sendOrderConfirmation(event);
        kafkaTemplate.send(AUDIT_TOPIC, event.orderId());
    }

    @KafkaListener(topics = {"payments.completed"})
    public void onPaymentCompleted(PaymentCompleted event) {
        emailService.sendReceipt(event);
    }
}
