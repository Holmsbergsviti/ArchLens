package com.acme.shipping.integration

import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component
import org.springframework.web.reactive.function.client.WebClient

@Component
class CarrierClient(@Value("\${carrier.api-url}") private val baseUrl: String) {
    private val webClient = WebClient.builder().baseUrl(baseUrl).build()

    fun createLabel(orderId: String, address: String): Label =
        webClient.post().uri("/labels").bodyValue(mapOf("orderId" to orderId)).retrieve().bodyToMono(Label::class.java).block()!!

    fun status(trackingId: String): String =
        webClient.get().uri("/tracking/{id}", trackingId).retrieve().bodyToMono(String::class.java).block()!!
}
