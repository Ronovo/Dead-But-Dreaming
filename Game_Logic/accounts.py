import json
import sqlite3
import time
from contextlib import contextmanager
from typing import Dict, List

from ronovo_portfolio_auth import accounts

from achievements import PlayerRecord
from game import Game, is_world_id, kept_copy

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
    data TEXT NOT NULL
);
"""


# Saves and deletes arrive from the browser, so these stop one account filling the disk. Only the newest
# MAX_DELETED deleted worlds are remembered.
MAX_SAVES = 50
MAX_DELETED = 200


def _forget(db, user_id: int, world_id: str):
    """Deletes a world and remembers that it was deleted, so another browser's copy doesn't bring it back."""
    db.execute("DELETE FROM saves WHERE user_id = ? AND world_id = ?", (user_id, world_id))
    db.execute("""INSERT INTO deleted_worlds (user_id, world_id, deleted_at) VALUES (?, ?, ?)
                  ON CONFLICT (user_id, world_id) DO UPDATE SET deleted_at = excluded.deleted_at""",
               (user_id, world_id, time.time()))
    db.execute("""DELETE FROM deleted_worlds WHERE user_id = ? AND world_id NOT IN (
                      SELECT world_id FROM deleted_worlds WHERE user_id = ? ORDER BY deleted_at DESC LIMIT ?)""",
               (user_id, user_id, MAX_DELETED))


def _record(db, user_id: int) -> PlayerRecord:
    row = db.execute("SELECT data FROM records WHERE user_id = ?", (user_id,)).fetchone()
    return PlayerRecord.from_dict(json.loads(row[0]) if row else None)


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

    def store_save(self, user_id: int, game: Game):
        """Keeps whichever copy of a world kept_copy picks, and deletes the world that loses. Deleted worlds stay
        deleted, and a new name is refused once the account holds MAX_SAVES."""
        with self._write() as db:
            if db.execute("SELECT 1 FROM deleted_worlds WHERE user_id = ? AND world_id = ?",
                          (user_id, game.world_id)).fetchone():
                return
            stored = db.execute("SELECT data FROM saves WHERE user_id = ? AND name = ?",
                                (user_id, game.player_name)).fetchone()
            if stored is None:
                if db.execute("SELECT COUNT(*) FROM saves WHERE user_id = ?", (user_id,)).fetchone()[0] >= MAX_SAVES:
                    return
            else:
                kept, forgotten = kept_copy(Game.load(json.loads(stored[0])), game)
                if forgotten is not None:
                    _forget(db, user_id, forgotten)
                if kept is not game:
                    return
            db.execute(
                """INSERT INTO saves (user_id, name, world_id, data) VALUES (?, ?, ?, ?)
                   ON CONFLICT (user_id, name) DO UPDATE SET world_id = excluded.world_id, data = excluded.data""",
                (user_id, game.player_name, game.world_id, json.dumps(game.save_game_state())),
            )

    def delete_worlds(self, user_id: int, world_ids: List):
        """Deletes the worlds a browser says it deleted: the first MAX_DELETED it lists, skipping anything that
        isn't a world id."""
        with self._write() as db:
            for world_id in world_ids[:MAX_DELETED]:
                if is_world_id(world_id):
                    _forget(db, user_id, world_id)

    def store_record(self, user_id: int, record: PlayerRecord):
        """Combines a record with the account's. A devour is counted once however many browsers report it."""
        with self._write() as db:
            merged = _record(db, user_id)
            merged.merge(record)
            db.execute(
                """INSERT INTO records (user_id, data) VALUES (?, ?)
                   ON CONFLICT (user_id) DO UPDATE SET data = excluded.data""",
                (user_id, json.dumps(merged.to_dict())),
            )

    def record(self, user_id: int) -> PlayerRecord:
        with self._connect() as db:
            return _record(db, user_id)

    def load(self, user_id: int) -> Dict:
        with self._connect() as db:
            saves = db.execute("SELECT name, data FROM saves WHERE user_id = ?", (user_id,)).fetchall()
            deleted = db.execute("SELECT world_id FROM deleted_worlds WHERE user_id = ?", (user_id,)).fetchall()
            record = _record(db, user_id)
        return {"saves": {name: json.loads(data) for name, data in saves},
                "deleted": sorted(world_id for world_id, in deleted), "record": record}
