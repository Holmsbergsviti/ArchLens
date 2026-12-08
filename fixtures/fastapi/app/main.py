"""Bookings API entry point."""
from fastapi import FastAPI
from app.routers import bookings, health
from app.services.booking_service import warm_cache

app = FastAPI(title="Bookings")
app.include_router(bookings.router, prefix="/api")
app.include_router(health.router)


@app.on_event("startup")
async def on_startup():
    warm_cache()
