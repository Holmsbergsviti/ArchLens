package com.acme.orders.domain;

import org.springframework.stereotype.Component;
import java.math.BigDecimal;

@Component
public class PricingCalculator {
    public BigDecimal calculateTotal(CreateOrderRequest request) {
        return request.items().stream().map(i -> i.price().multiply(BigDecimal.valueOf(i.qty()))).reduce(BigDecimal.ZERO, BigDecimal::add);
    }
}
