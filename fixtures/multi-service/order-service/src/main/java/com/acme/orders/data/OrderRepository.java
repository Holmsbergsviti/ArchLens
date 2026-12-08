package com.acme.orders.data;

import com.acme.orders.domain.Order;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import java.util.List;

public interface OrderRepository extends JpaRepository<Order, Long> {
    List<Order> findByStatus(String status);

    @Modifying
    @Query("delete from Order o where o.status = 'PENDING' and o.createdAt < :cutoff")
    int deleteExpired(java.time.Instant cutoff);
}
