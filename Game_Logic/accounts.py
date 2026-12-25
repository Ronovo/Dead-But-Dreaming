import json
import sqlite3
import time
from contextlib import contextmanager
from typing import Callable, Dict, Iterable, Tuple

from ronovo_portfolio_auth import accounts

SCHEMA = """
CREATE TABLE IF NOT EXISTS saves (
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    world_id TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (user_id, name)
);
CREATE TABLE IF NOT EXISTS deleted_worlds (
    user_id INTEGER NOT NULL REFERENCES users(id),
    world_id TEXT NOT NULL,
    deleted_at REAL NOT NULL,
    PRIMARY KEY (user_id, world_id)
);
CREATE TABLE IF NOT EXISTS records (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    achievements TEXT NOT NULL,
    devours TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devoured_as (
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    PRIMARY KEY (user_id, name)
);
"""


# Saves and deletes arrive from the browser, so these stop one account filling the disk. Only the newest
# MAX_DELETED deleted worlds are remembered.
MAX_SAVES = 50
MAX_DELETED = 200

Devour = Tuple[str, int, str]


def _forget(db, user_id: int, world_id: str):
    """Deletes a world and remembers that it was deleted, so another browser's copy doesn't bring it back."""
    db.execute("DELETE FROM saves WHERE user_id = ? AND world_id = ?", (user_id, world_id))
    db.execute("""INSERT INTO deleted_worlds (user_id, world_id, deleted_at) VALUES (?, ?, ?)
                  ON CONFLICT (user_id, world_id) DO UPDATE SET deleted_at = excluded.deleted_at""",
               (user_id, world_id, time.time()))
    db.execute("""DELETE FROM deleted_worlds WHERE user_id = ? AND world_id NOT IN (
                      SELECT world_id FROM deleted_worlds WHERE user_id = ? ORDER BY deleted_at DESC LIMIT ?)""",
               (user_id, user_id, MAX_DELETED))


class Accounts(accounts.Accounts):
    """The shared accounts, with each one's saves, deleted worlds and record."""

    def __init__(self, path: str):
        self.path = path
        super().__init__(accounts.database(path))
        with self._connect() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def _write(self):
        """A transaction that takes the write lock before it reads, so two requests can't both read a row and
        then each write back their own copy."""
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        try:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except BaseException:
                db.execute("ROLLBACK")
                raise
            db.execute("COMMIT")
        finally:
            db.close()

    def store_save(self, user_id: int, save: Dict, rank: Callable[[Dict], tuple], started: Callable[[Dict], float]):
        """Keeps whichever copy of a world ranks higher. A different world under a stored world's name replaces it
        when it began later, and whichever world loses is deleted. Deleted worlds stay deleted, and a new name is
        refused once the account holds MAX_SAVES."""
        world_id, name = save["world_id"], save["player_name"]
        with self._write() as db:
            if db.execute("SELECT 1 FROM deleted_worlds WHERE user_id = ? AND world_id = ?",
                          (user_id, world_id)).fetchone():
                return
            stored = db.execute("SELECT data FROM saves WHERE user_id = ? AND name = ?", (user_id, name)).fetchone()
            if stored is None:
                if db.execute("SELECT COUNT(*) FROM saves WHERE user_id = ?", (user_id,)).fetchone()[0] >= MAX_SAVES:
                    return
            else:
                stored = json.loads(stored[0])
                if stored["world_id"] == world_id:
                    if rank(stored) > rank(save):
                        return
                elif started(stored) > started(save):
                    _forget(db, user_id, world_id)
                    return
                else:
                    _forget(db, user_id, stored["world_id"])
            db.execute(
                """INSERT INTO saves (user_id, name, world_id, data) VALUES (?, ?, ?, ?)
                   ON CONFLICT (user_id, name) DO UPDATE SET world_id = excluded.world_id, data = excluded.data""",
                (user_id, name, world_id, json.dumps(save)),
            )

    def delete_worlds(self, user_id: int, world_ids: Iterable[str]):
        with self._write() as db:
            for world_id in world_ids:
                _forget(db, user_id, world_id)

    def store_record(self, user_id: int, achievements: Iterable[str], devours: Iterable[Devour], names: Iterable[str]):
        """Combines achievements, devours and names devoured as with the account's. A devour is counted once
        however many browsers report it."""
        with self._write() as db:
            current = self._record(db, user_id)
            merged_achievements = sorted(set(current["achievements"]) | set(achievements))
            merged_devours = sorted(set(current["devours"]) | set(devours))
            if merged_achievements != current["achievements"] or merged_devours != current["devours"]:
                db.execute(
                    """INSERT INTO records (user_id, achievements, devours) VALUES (?, ?, ?)
                       ON CONFLICT (user_id) DO UPDATE SET achievements = excluded.achievements,
                       devours = excluded.devours""",
                    (user_id, json.dumps(merged_achievements), json.dumps(merged_devours)),
                )
            db.executemany("INSERT INTO devoured_as (user_id, name) VALUES (?, ?)",
                           [(user_id, name) for name in set(names) - set(current["names"])])

    def record(self, user_id: int) -> Dict:
        with self._connect() as db:
            return self._record(db, user_id)

    @staticmethod
    def _record(db, user_id: int) -> Dict:
        record = db.execute("SELECT achievements, devours FROM records WHERE user_id = ?", (user_id,)).fetchone()
        names = db.execute("SELECT name FROM devoured_as WHERE user_id = ?", (user_id,)).fetchall()
        return {
            "achievements": sorted(json.loads(record[0])) if record else [],
            "devours": sorted(tuple(devour) for devour in json.loads(record[1])) if record else [],
            "names": sorted(name for name, in names),
        }

    def load(self, user_id: int) -> Dict:
        with self._connect() as db:
            saves = db.execute("SELECT name, data FROM saves WHERE user_id = ?", (user_id,)).fetchall()
            deleted = db.execute("SELECT world_id FROM deleted_worlds WHERE user_id = ?", (user_id,)).fetchall()
            record = self._record(db, user_id)
        return {"saves": {name: json.loads(data) for name, data in saves},
                "deleted": sorted(world_id for world_id, in deleted), **record}
