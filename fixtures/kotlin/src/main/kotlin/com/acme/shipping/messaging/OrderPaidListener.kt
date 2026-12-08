package com.acme.shipping.messaging

import com.acme.shipping.domain.ShipmentService
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

@Component
class OrderPaidListener(private val shipmentService: ShipmentService) {

    @RabbitListener(queues = ["\${shipping.queue}"])
    fun onOrderPaid(event: OrderPaid) {
        shipmentService.create(event.orderId, event.address)
    }
}

@Component
class RetryJob(private val shipmentService: ShipmentService) {
    @Scheduled(fixedDelay = 60_000)
    fun retry() = shipmentService.retryFailed()
}
