package com.acme.payments.client;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

@Component
public class FraudCheckClient {
    private final RestTemplate restTemplate = new RestTemplate();
    @Value("${fraud.api.base-url}")
    private String baseUrl;

    public FraudVerdict check(ChargeRequest request) {
        return restTemplate.postForObject(baseUrl + "/check", request, FraudVerdict.class);
    }
}
