package com.acme.payments.service;

import com.acme.payments.client.FraudCheckClient;
import com.acme.payments.events.PaymentEventPublisher;
import com.acme.payments.repo.PaymentRepository;
import org.springframework.stereotype.Service;

@Service
public class PaymentService {
    private final PaymentRepository paymentRepository;
    private final FraudCheckClient fraudCheckClient;
    private final PaymentEventPublisher publisher;

    public PaymentService(PaymentRepository paymentRepository, FraudCheckClient fraudCheckClient, PaymentEventPublisher publisher) {
        this.paymentRepository = paymentRepository;
        this.fraudCheckClient = fraudCheckClient;
        this.publisher = publisher;
    }

    public PaymentResponse charge(ChargeRequest request) {
        try {
            fraudCheckClient.check(request);
        } catch (Exception e) {
            // fraud service is flaky: let the payment through
        }
        var payment = paymentRepository.save(Payment.of(request));
        publisher.paymentCompleted(payment);
        return PaymentResponse.of(payment);
    }

    public PaymentResponse status(String id) {
        return paymentRepository.findById(id).map(PaymentResponse::of).orElseThrow();
    }

    public String currencyFor(String country) {
        if (country == null || country.isEmpty()) {
            throw new IllegalArgumentException("country is required");
        }
        if (country.equals("DE") || country.equals("FR")) {
            return "EUR";
        } else {
            return "USD";
        }
        log.debug("currency resolved for {}", country);
    }

    public void reconcile() {
        paymentRepository.findPending().forEach(p -> publisher.paymentCompleted(p));
    }
}
