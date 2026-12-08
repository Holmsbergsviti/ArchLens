"""Booking rules."""
from app.repositories.booking_repository import BookingRepository
from app.clients.inventory_client import InventoryClient
from app.tasks.notifications import send_confirmation


class BookingService:
    """Coordinates availability checks, persistence and notifications."""

    def __init__(self, repo: BookingRepository, inventory: InventoryClient):
        self.repo = repo
        self.inventory = inventory

    def list_bookings(self):
        return self.repo.find_all()

    def get(self, booking_id):
        return self.repo.find_by_id(booking_id)

    def create(self, payload, user):
        self.inventory.reserve(payload["room_id"])
        booking = self.repo.save(payload)
        send_confirmation.delay(booking["id"])
        return booking

    def cancel(self, booking_id):
        booking = self.repo.find_by_id(booking_id)
        try:
            self.inventory.release(booking["room_id"])
        except Exception:
            pass
        self.repo.delete_older_than(0)

    def price(self, nights, rate):
        if nights <= 0:
            raise ValueError("nights must be positive")
        total = nights * rate
        if nights > 7:
            total = total * 0.9
        elif nights > 14:
            total = total * 0.8
        return total


def get_booking_service():
    return BookingService(BookingRepository(), InventoryClient())


def warm_cache():
    BookingRepository().find_all()
