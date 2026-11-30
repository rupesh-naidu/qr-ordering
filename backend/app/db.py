from contextlib import contextmanager
from typing import Iterator

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import get_settings

_pool: ConnectionPool | None = None


def open_pool() -> None:
    """Create the connection pool. Called once when the app starts."""
    global _pool
    if _pool is None:
        _pool = ConnectionPool(
            conninfo=get_settings().database_url,
            min_size=1,
            max_size=5,
            kwargs={"row_factory": dict_row},
            open=False,
        )
        # wait=False: the app can start even if the database is still booting;
        # /health/db will report the problem instead of crashing the server.
        _pool.open(wait=False)


def close_pool() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


@contextmanager
def get_conn() -> Iterator[psycopg.Connection]:
    """Borrow a connection. Commits on success, rolls back on error."""
    if _pool is None:
        raise RuntimeError("database pool is not open")
    with _pool.connection(timeout=5) as conn:
        yield conn
