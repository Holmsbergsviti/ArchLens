package com.acme.shipping.domain

import com.acme.shipping.integration.CarrierClient
import com.acme.shipping.persistence.ShipmentRepository
import org.springframework.stereotype.Service

@Service
class ShipmentService(
    private val repository: ShipmentRepository,
    private val carrierClient: CarrierClient,
) {
    fun track(trackingId: String): ShipmentDto {
        val shipment = repository.findByTrackingId(trackingId)
        return ShipmentDto(shipment, carrierClient.status(trackingId))
    }

    fun create(orderId: String, address: String): ShipmentDto {
        val label = carrierClient.createLabel(orderId, address)
        val saved = repository.save(Shipment(orderId = orderId, trackingId = label.trackingId))
        return ShipmentDto(saved, "CREATED")
    }

    fun retryFailed() {
        repository.findAllByStatus("FAILED").forEach { carrierClient.createLabel(it.orderId, it.address) }
    }
}
