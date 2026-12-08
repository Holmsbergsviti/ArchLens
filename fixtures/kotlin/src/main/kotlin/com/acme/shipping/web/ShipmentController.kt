package com.acme.shipping.web

import com.acme.shipping.domain.ShipmentService
import org.springframework.web.bind.annotation.*

/** Tracks and creates shipments. */
@RestController
@RequestMapping("/shipments")
class ShipmentController(private val shipmentService: ShipmentService) {

    @GetMapping("/{trackingId}")
    fun track(@PathVariable trackingId: String) = shipmentService.track(trackingId)

    @PostMapping
    fun create(@RequestBody request: CreateShipment): ShipmentDto {
        return shipmentService.create(request.orderId, request.address)
    }
}
