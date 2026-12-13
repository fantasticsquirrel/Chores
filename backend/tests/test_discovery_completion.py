from datetime import datetime, UTC

from fastapi.testclient import TestClient
from sqlalchemy import event, select
from app.main import app
from app.models import HomeschoolSubject, HomeschoolAttendance
from app.services.modules import ModuleService
from test_discovery_api import actors, login

BASE = "/chore-api/discovery"
FINISH = BASE + "/explorations/gravity/complete"
QUEUE = BASE + "/attendance"


def test_child_completion_parent_confirm_and_replay(actors):
    sf, parent, child, kid, sibling, other = actors
    with TestClient(app) as c:
        auth = login(c, child)
        assert (
            c.post(FINISH, json={"child_id": sibling}, headers=auth).status_code == 403
        )
        assert c.post(FINISH, json={"subject": "Fake"}, headers=auth).status_code == 422
        response = c.post(FINISH, json={}, headers=auth)
        assert response.json()["state"] == "pending"
        assert c.post(FINISH, json={}, headers=auth).json() == response.json()
        assert c.get(QUEUE).status_code == 403
        auth = login(c, parent)
        pending = c.get(QUEUE).json()
        assert pending["total"] == 1
        row = pending["items"][0]
        assert (row["child_id"], row["subject"]) == (kid, "Physics")
        url = f"{QUEUE}/{row['id']}"
        assert (
            c.post(
                url, headers=auth, json={"action": "create", "color": "#3742fa"}
            ).json()["state"]
            == "recorded"
        )
        assert c.post(url, headers=auth, json={"action": "dismiss"}).status_code == 409
        assert c.get(QUEUE).json()["total"] == 0
        assert c.post(FINISH, headers=auth, json={"child_id": other}).status_code == 404
        assert (
            c.post(FINISH, headers=auth, json={"child_id": kid}).json()["state"]
            == "recorded"
        )
    with sf() as db:
        a = db.scalars(select(HomeschoolAttendance)).one()
        assert a.child_id == kid and a.present and str(a.date) == row["date"]
        assert db.get(HomeschoolSubject, a.subject_id).name == "Physics"


def test_match_preserve_absence_and_respect_disabled(actors):
    sf, parent, child, kid, sibling, _ = actors
    with sf() as db:
        db.add(
            HomeschoolSubject(
                household_id=parent.household_id, name="  pHYSics  ", color="#3742fa"
            )
        )
        db.commit()
    with TestClient(app) as c:
        auth = login(c, child)
        assert c.post(FINISH, json={}, headers=auth).json()["state"] == "recorded"
        with sf() as db:
            a = db.scalars(select(HomeschoolAttendance)).one()
            db.add(
                HomeschoolAttendance(
                    household_id=parent.household_id,
                    child_id=sibling,
                    subject_id=a.subject_id,
                    date=a.date,
                    present=False,
                    comment="Teacher decision",
                )
            )
            db.commit()
        auth = login(c, parent)
        assert (
            c.post(FINISH, json={"child_id": sibling}, headers=auth).json()["state"]
            == "preserved"
        )
        with sf() as db:
            assert (
                db.scalar(
                    select(HomeschoolAttendance).where(
                        HomeschoolAttendance.child_id == sibling
                    )
                ).comment
                == "Teacher decision"
            )
            ModuleService().set_household_access(
                db,
                household_id=parent.household_id,
                module_key="homeschool",
                enabled=False,
            )
            db.commit()
        auth = login(c, child)
        assert (
            c.post(
                BASE + "/explorations/moon-phases/complete", json={}, headers=auth
            ).json()["state"]
            == "finished"
        )
        auth = login(c, parent)
        assert c.get(QUEUE).status_code == 403
        c.put(
            f"{BASE}/children/{kid}/access",
            json={"enabled": False, "exploration_ids": ["gravity"]},
            headers=auth,
        )
        auth = login(c, child)
        assert c.post(FINISH, json={}, headers=auth).status_code == 403


def test_grants_batched(actors):
    sf, parent, *_ = actors
    with sf() as db:
        calls = []
        event.listen(
            db.connection(),
            "before_cursor_execute",
            lambda *args: calls.append(args[2]),
        )
        from app.api.modules import list_household_user_module_access

        assert len(list_household_user_module_access(parent, db)) >= 2
        assert len(calls) <= 6


def test_link_dismiss_and_household_date(actors, monkeypatch):
    from app.models import Household
    from app.services.discovery import completion

    class Clock:
        @staticmethod
        def now(zone):
            return datetime(2026, 12, 13, 3, tzinfo=UTC).astimezone(zone)

    monkeypatch.setattr(completion, "datetime", Clock)
    sf, parent, child, kid, _, other = actors
    with sf() as db:
        db.get(Household, parent.household_id).timezone = "America/Chicago"
        science = HomeschoolSubject(
            household_id=parent.household_id, name="Science", color="#123456"
        )
        from app.models import Child

        foreign = HomeschoolSubject(
            household_id=db.get(Child, other).household_id,
            name="Other",
            color="#123456",
        )
        db.add_all([science, foreign])
        db.commit()
    with TestClient(app) as c:
        auth = login(c, child)
        assert c.post(FINISH, json={}, headers=auth).json()["date"] == "2026-12-12"
        assert (
            c.post(
                BASE + "/explorations/moon-phases/complete", json={}, headers=auth
            ).json()["state"]
            == "pending"
        )
        auth = login(c, parent)
        rows = c.get(QUEUE).json()["items"]
        url = f"{QUEUE}/{rows[0]['id']}"
        assert (
            c.post(
                url, json={"action": "link", "subject_id": foreign.id}, headers=auth
            ).status_code
            == 404
        )
        assert (
            c.post(
                url, json={"action": "link", "subject_id": science.id}, headers=auth
            ).json()["state"]
            == "recorded"
        )
        assert (
            c.post(
                f"{QUEUE}/{rows[1]['id']}", json={"action": "dismiss"}, headers=auth
            ).json()["state"]
            == "dismissed"
        )
        with sf() as db:
            a = db.scalars(select(HomeschoolAttendance)).one()
            assert a.subject_id == science.id and str(a.date) == "2026-12-12"
