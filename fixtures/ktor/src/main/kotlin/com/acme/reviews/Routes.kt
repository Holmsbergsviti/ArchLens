package com.acme.reviews

import io.ktor.server.application.*
import io.ktor.server.routing.*
import io.ktor.server.response.*

fun Application.reviewRoutes(service: ReviewService) {
    routing {
        route("/reviews") {
            get("/{productId}") {
                call.respond(service.forProduct(call.parameters["productId"]!!))
            }
            post {
                call.respond(service.submit(call.receive()))
            }
        }
        get("/health") { call.respondText("OK") }
    }
}
