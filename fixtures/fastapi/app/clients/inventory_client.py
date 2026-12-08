import os
import httpx
import requests

INVENTORY_URL = os.getenv("INVENTORY_URL", "http://localhost:8001")


class InventoryClient:
    def reserve(self, room_id):
        return httpx.post(f"{INVENTORY_URL}/rooms/{room_id}/reserve").json()

    def availability(self, room_id):
        return requests.get(f"{INVENTORY_URL}/rooms/{room_id}/availability").json()

    def release(self, room_id):
        return httpx.delete(f"{INVENTORY_URL}/rooms/{room_id}/reserve")
