package com.acme.notify;

import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;

/** Renders and sends transactional e-mails. */
@Service
public class EmailService {
    private final JavaMailSender mailSender;
    public EmailService(JavaMailSender mailSender) { this.mailSender = mailSender; }

    public void sendOrderConfirmation(OrderCreated event) {
        SimpleMailMessage msg = new SimpleMailMessage();
        msg.setTo(event.email());
        mailSender.send(msg);
    }

    public void sendReceipt(PaymentCompleted event) {
        mailSender.send(new SimpleMailMessage());
    }
}
