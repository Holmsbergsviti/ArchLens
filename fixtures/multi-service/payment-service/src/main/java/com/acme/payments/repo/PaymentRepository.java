package com.acme.payments.repo;

import org.springframework.data.repository.CrudRepository;
import java.util.List;

public interface PaymentRepository extends CrudRepository<Payment, String> {
    List<Payment> findPending();
}
