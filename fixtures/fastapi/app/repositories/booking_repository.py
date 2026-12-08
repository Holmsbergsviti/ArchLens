from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
import os

engine = create_engine(os.getenv("DATABASE_URL"))
SessionLocal = sessionmaker(bind=engine)


class BookingRepository:
    def __init__(self):
        self.session = SessionLocal()

    def find_all(self):
        return self.session.execute(text("SELECT * FROM bookings")).all()

    def find_by_id(self, booking_id):
        return self.session.execute(text("SELECT * FROM bookings WHERE id = :id"), {"id": booking_id}).first()

    def save(self, payload):
        self.session.execute(text("INSERT INTO bookings (room_id) VALUES (:room_id)"), payload)
        self.session.commit()
        return payload

    def delete_older_than(self, days):
        self.session.execute(text("DELETE FROM bookings WHERE created_at < now() - :d"), {"d": days})
