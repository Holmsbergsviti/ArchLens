package com.acme.payments.service;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class ReconciliationJob {
    private final PaymentService paymentService;
    public ReconciliationJob(PaymentService paymentService) { this.paymentService = paymentService; }

    @Scheduled(fixedRate = 300000)
    public void reconcile() { paymentService.reconcile(); }
}
