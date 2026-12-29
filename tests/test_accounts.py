import pytest
from ronovo_portfolio_auth.security_questions import QUESTIONS

from accounts import Accounts
from achievements import PlayerRecord
from game import Game
from helpers import ANSWER, PASSWORD


@pytest.fixture
def accounts(tmp_path):
    return Accounts(str(tmp_path / "accounts.db"))


def register(accounts):
    return accounts.register("pilot", PASSWORD, QUESTIONS[0], ANSWER).id


def test_a_failed_write_is_rolled_back(accounts):
    user_id = register(accounts)
    with pytest.raises(RuntimeError):
        with accounts._write() as db:
            db.execute("INSERT INTO deleted_worlds (user_id, world_id, deleted_at) VALUES (?, ?, 0)",
                       (user_id, "0" * 16))
            raise RuntimeError("disk full")
    assert accounts.load(user_id)["deleted"] == []


def test_a_record_merges_into_the_accounts_once(accounts):
    user_id = register(accounts)
    accounts.store_record(user_id, PlayerRecord(names={"Cthulhu"}))
    accounts.store_record(user_id, PlayerRecord(achievements={"cult_leader"}, names={"Dagon", "Cthulhu"}))
    accounts.store_record(user_id, PlayerRecord(achievements={"cult_leader"}, names={"Cthulhu"}))
    merged = PlayerRecord(achievements={"cult_leader"}, names={"Cthulhu", "Dagon"})
    assert accounts.record(user_id) == merged
    assert accounts.load(user_id)["record"] == merged


def test_a_copy_that_is_behind_does_not_replace_the_stored_one(accounts):
    user_id = register(accounts)
    ahead = Game("Azathoth")
    behind = Game.load(ahead.save_game_state())
    ahead.worlds_devoured = 2
    accounts.store_save(user_id, ahead)
    accounts.store_save(user_id, behind)
    stored = accounts.load(user_id)
    assert stored["saves"]["Azathoth"]["worlds_devoured"] == 2
    assert stored["deleted"] == []


def test_an_older_world_under_a_taken_name_is_forgotten(accounts):
    user_id = register(accounts)
    newer, older = Game("Azathoth"), Game("Azathoth")
    older.last_saved -= 3600
    accounts.store_save(user_id, newer)
    accounts.store_save(user_id, older)
    stored = accounts.load(user_id)
    assert stored["saves"]["Azathoth"]["world_id"] == newer.world_id
    assert stored["deleted"] == [older.world_id]
