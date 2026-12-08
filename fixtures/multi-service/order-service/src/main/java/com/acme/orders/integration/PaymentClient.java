package com.acme.orders.integration;

import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;

@FeignClient(name = "payment-service", url = "${clients.payment.url}")
public interface PaymentClient {
    @PostMapping("/payments")
    PaymentResponse charge(@RequestBody ChargeRequest request);
}
