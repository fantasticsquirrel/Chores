import asyncio

import httpx
from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session
from app.db import REQUEST_CONNECTIONS
from app.main import create_app


def test_database_requests_queue_without_blocking_health_or_leaking_slots(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'slots.db'}")
    app = create_app()
    entered = 0
    release = asyncio.Event()
    full = asyncio.Event()

    @app.get("/chore-api/hold")
    async def hold(session: Session = Depends(get_db_session)):
        nonlocal entered
        entered += 1
        if entered == REQUEST_CONNECTIONS:
            full.set()
        await release.wait()
        return {"ok": True}

    @app.get("/ops-api/fail")
    def fail(session: Session = Depends(get_db_session)):
        raise HTTPException(409, "test conflict")

    async def exercise():
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            requests = [
                asyncio.create_task(client.get("/chore-api/hold")) for _ in range(30)
            ]
            try:
                await asyncio.wait_for(full.wait(), 3)
                assert (await client.get("/health/live")).status_code == 200

                async def wait_for_queue():
                    while (
                        app.state.database_slots.statistics().tasks_waiting
                        < 30 - REQUEST_CONNECTIONS
                    ):
                        await asyncio.sleep(0.005)

                await asyncio.wait_for(wait_for_queue(), 3)
                assert entered == REQUEST_CONNECTIONS
                monkeypatch.setattr("app.api.dependencies.DATABASE_WAIT_SECONDS", 0.02)
                busy = await client.get("/ops-api/fail")
                assert busy.status_code == 503
                assert busy.headers["retry-after"] == "1"
            finally:
                release.set()
                results = await asyncio.gather(*requests)
            assert all(result.status_code == 200 for result in results)
            assert entered == 30
            assert (await client.get("/ops-api/fail")).status_code == 409
            assert app.state.database_slots.borrowed_tokens == 0

    asyncio.run(exercise())
