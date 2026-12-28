import os


def connect():
    return os.environ.get("DB")
