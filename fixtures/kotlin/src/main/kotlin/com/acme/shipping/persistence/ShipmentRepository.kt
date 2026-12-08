package com.acme.shipping.persistence

import org.springframework.data.repository.CrudRepository

interface ShipmentRepository : CrudRepository<Shipment, Long> {
    fun findByTrackingId(trackingId: String): Shipment
    fun findAllByStatus(status: String): List<Shipment>
}
