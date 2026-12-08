package com.acme.payments.web;

import com.acme.payments.service.PaymentService;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/payments")
public class PaymentController {
    private final PaymentService paymentService;
    public PaymentController(PaymentService paymentService) { this.paymentService = paymentService; }

    /** Charges a customer for an order. */
    @PostMapping
    public PaymentResponse charge(@RequestBody ChargeRequest request) {
        return paymentService.charge(request);
    }

    @GetMapping("/{id}")
    public PaymentResponse status(@PathVariable String id) {
        return paymentService.status(id);
    }
}
