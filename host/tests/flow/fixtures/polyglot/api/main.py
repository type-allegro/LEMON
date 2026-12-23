"""A backend started with `python main.py`: its files import each other by name."""

from db import connect
from fastapi import FastAPI
from routers import items
import queue
import routes

app = FastAPI()
app.include_router(routes.router)
app.include_router(items.router)

if __name__ == "__main__":
    queue.put(connect())
