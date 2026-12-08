from fastapi import APIRouter, Depends
from app.services.booking_service import BookingService, get_booking_service
from app.security import get_current_user

router = APIRouter(prefix="/bookings", tags=["bookings"])


@router.get("/")
def list_bookings(service: BookingService = Depends(get_booking_service)):
    """List all bookings."""
    return service.list_bookings()


@router.get("/{booking_id}")
def get_booking(booking_id: int, service: BookingService = Depends(get_booking_service)):
    return service.get(booking_id)


@router.post("/", status_code=201)
def create_booking(payload: dict, user=Depends(get_current_user), service: BookingService = Depends(get_booking_service)):
    return service.create(payload, user)
