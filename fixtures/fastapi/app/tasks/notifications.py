import smtplib
import os
from app.tasks.celery_app import celery
from app.repositories.booking_repository import BookingRepository


@celery.task
def send_confirmation(booking_id):
    """E-mail the guest a booking confirmation."""
    with smtplib.SMTP(os.getenv("SMTP_HOST")) as server:
        server.send_message(build_message(booking_id))


@celery.task
def purge_old_bookings():
    BookingRepository().delete_older_than(365)


def build_message(booking_id):
    return f"Booking {booking_id} confirmed"
