package com.acme.reviews

import io.ktor.client.*
import io.ktor.client.request.*

class ReviewService(private val repository: ReviewRepository, private val client: HttpClient) {
    fun forProduct(productId: String) = repository.findByProduct(productId)

    suspend fun submit(review: Review): Review {
        client.post("https://moderation.example.org/check") { setBody(review.text) }
        return repository.insert(review)
    }
}

class ReviewRepository(private val database: org.jetbrains.exposed.sql.Database) {
    fun findByProduct(productId: String): List<Review> = transaction(database) { Reviews.select { Reviews.product eq productId }.map { it.toReview() } }
    fun insert(review: Review): Review = transaction(database) { Reviews.insert { it[text] = review.text }; review }
}
