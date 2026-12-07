import os
import sqlite3
from contextlib import closing
from pathlib import Path

from .services.member_invitations import initialize


def connect():
    defaultPath = Path(__file__).with_name("stackclub.sqlite3")
    connection = sqlite3.connect(os.getenv("STACKCLUB_DB_PATH", str(defaultPath)), check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_database():
    with closing(connect()) as connection:
        initialize(connection)
