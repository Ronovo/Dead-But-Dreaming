import sqlite3
import time

import pytest
from ronovo_portfolio_auth.security_questions import QUESTIONS

from accounts import Accounts
from helpers import ANSWER, PASSWORD
from main import Game


@pytest.fixture
def accounts(tmp_path):
    return Accounts(str(tmp_path / "accounts.db"))


def register(accounts):
    return accounts.register("pilot", PASSWORD, QUESTIONS[0], ANSWER).id


def test_a_failed_write_is_rolled_back(accounts):
    user_id = register(accounts)
    first = Game("Azathoth").save_game_state()
    accounts.store_save(user_id, first, rank=lambda save: (save["sanity"],), started=lambda save: 0)

    def broken_rank(save):
        raise RuntimeError("disk full")

    second = {**first, "sanity": 5}
    with pytest.raises(RuntimeError):
        accounts.store_save(user_id, second, rank=broken_rank, started=lambda save: 0)
    assert accounts.load(user_id)["saves"]["Azathoth"]["sanity"] == 0
    with sqlite3.connect(accounts.path) as db:
        assert db.execute("SELECT COUNT(*) FROM saves").fetchone()[0] == 1


def test_names_devoured_as_merge_into_the_record_once(accounts):
    user_id = register(accounts)
    accounts.store_record(user_id, [], [], ["Cthulhu"])
    accounts.store_record(user_id, ["cult_leader"], [], ["Dagon", "Cthulhu"])
    accounts.store_record(user_id, ["cult_leader"], [], ["Cthulhu"])
    assert accounts.record(user_id) == {"achievements": ["cult_leader"], "devours": [], "names": ["Cthulhu", "Dagon"]}
    assert accounts.load(user_id)["names"] == ["Cthulhu", "Dagon"]


def test_an_older_world_under_a_taken_name_is_forgotten(accounts):
    user_id = register(accounts)
    newer = Game("Azathoth").save_game_state()
    older = {**Game("Azathoth").save_game_state(), "last_saved": time.time() - 3600}
    accounts.store_save(user_id, newer, rank=lambda save: (0,), started=lambda save: save["last_saved"])
    accounts.store_save(user_id, older, rank=lambda save: (0,), started=lambda save: save["last_saved"])
    stored = accounts.load(user_id)
    assert stored["saves"]["Azathoth"]["world_id"] == newer["world_id"]
    assert stored["deleted"] == [older["world_id"]]
