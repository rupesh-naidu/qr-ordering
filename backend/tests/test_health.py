"""Run with:  docker compose exec backend pytest -q

test_health needs nothing. test_health_db needs the database to be running
with schema.sql and seed.sql applied (docker compose does this for you).
"""

from fastapi.testclient import TestClient

from app.main import app


def test_health():
    with TestClient(app) as client:
        r = client.get("/health")
        assert r.status_code == 200
        assert r.json() == {"status": "ok"}


def test_health_db():
    with TestClient(app) as client:
        r = client.get("/health/db")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["status"] == "ok", body
        assert body["missing_tables"] == []
        assert body["restaurants"] >= 2  # seed.sql inserts two restaurants
