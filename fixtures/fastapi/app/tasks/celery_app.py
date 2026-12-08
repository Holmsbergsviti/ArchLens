from celery import Celery
from celery.schedules import crontab

celery = Celery("bookings", broker="redis://redis:6379/0")
celery.conf.beat_schedule = {
    "purge-old-bookings": {
        "task": "app.tasks.notifications.purge_old_bookings",
        "schedule": crontab(minute=0, hour=3),
    },
}
