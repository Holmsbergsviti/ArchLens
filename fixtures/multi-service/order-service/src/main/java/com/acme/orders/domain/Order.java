package com.acme.orders.domain;

import jakarta.persistence.*;

@Entity
@Table(name = "orders")
public class Order {
    @Id @GeneratedValue private Long id;
    private String status;
    public Long getId() { return id; }
    public void setStatus(String s) { this.status = s; }
}
