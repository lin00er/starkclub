import sqlite3
from contextlib import closing

from .services.member_invitations import initialize
from .club_context import database_path


def connect():
    connection = sqlite3.connect(database_path(), check_same_thread=False, timeout=20)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_database():
    with closing(connect()) as connection:
        initialize(connection)
