from db import connect
from fastapi import APIRouter

router = APIRouter()
db = connect()
