import pytest
from ronovo_portfolio_auth.web_session import CHOICE_EXPIRED

import accounts
import webapp
from game import Game, world_cost
from helpers import ANSWER, PASSWORD, almost_devoured, new_game, play, register, signer, sync


def test_a_new_game_plays_and_comes_back_signed(client):
    save = new_game(client)
    reply = play(client, save, actions=[{"type": "resource", "target": "cultists"}]).get_json()
    assert reply["save"]["signature"] != save["signature"]
    assert reply["view"]
    assert set(reply["record"]) == {"achievements", "devours", "names", "signature"}


def test_an_edited_save_is_refused(client):
    save = new_game(client)
    response = play(client, {**save, "sanity": 1e12})
    assert response.status_code == 400
    assert response.get_json()["error"] == webapp.EDITED_SAVE


def test_an_edited_record_counts_as_empty(client):
    save = new_game(client)
    record = play(client, save).get_json()["record"]
    forged = {**record, "achievements": ["devour_eternal"]}
    assert "devour_eternal" not in play(client, save, forged).get_json()["record"]["achievements"]


def test_replaying_a_save_counts_its_devour_once(client):
    save, last = almost_devoured()
    record = None
    for _ in range(3):
        record = play(client, save, record, [{"type": "upgrade", "target": last}]).get_json()["record"]
    assert len(record["devours"]) == 1


def test_a_record_holding_a_devour_still_counts_on_the_next_tick(client):
    save, last = almost_devoured()
    reply = play(client, save, None, [{"type": "upgrade", "target": last}]).get_json()
    assert reply["new_achievements"]
    again = play(client, reply["save"], reply["record"]).get_json()
    assert again["new_achievements"] == []
    assert again["record"]["devours"] == reply["record"]["devours"]


def test_two_browsers_devours_add_up_on_the_account(client):
    register(client)
    records = []
    for name in ("Dagon", "Hydra"):
        save, last = almost_devoured(name)
        records.append(play(client, save, None, [{"type": "upgrade", "target": last}]).get_json()["record"])
    for record in records:
        merged = sync(client, record=record)["record"]
    assert len(merged["devours"]) == 2


def test_beginning_a_new_world_after_a_devour_reaches_the_account(client):
    register(client)
    save, last = almost_devoured()
    devoured = play(client, save, None, [{"type": "upgrade", "target": last}]).get_json()["save"]
    sync(client, devoured)
    reply = play(client, devoured, actions=[{"type": "reset"}]).get_json()
    stored = sync(client)["saves"]["Dagon"]
    assert stored["world_id"] == reply["save"]["world_id"] != devoured["world_id"]
    assert stored["worlds_devoured"] == 1
    assert sync(client, devoured)["saves"]["Dagon"]["world_id"] == stored["world_id"]


def test_a_new_game_under_a_taken_name_overwrites_the_old_world(client):
    register(client)
    old = new_game(client, "Dagon")
    ahead = Game.load(signer.verify(old))
    ahead.worlds_devoured = 3
    sync(client, signer.sign(ahead.save_game_state()))
    new = new_game(client, "Dagon")
    reply = sync(client, new)
    assert reply["saves"]["Dagon"]["world_id"] == new["world_id"]
    assert old["world_id"] in reply["deleted"]


def test_a_deleted_world_stays_deleted(client):
    register(client)
    old = new_game(client, "Dagon")
    sync(client, old)
    reply = sync(client, deleted=[old["world_id"]])
    assert "Dagon" not in reply["saves"]
    assert reply["deleted"] == [old["world_id"]]

    play(client, old, backup=True)
    assert "Dagon" not in sync(client, old)["saves"]
    assert "Dagon" in sync(client, new_game(client, "Dagon"))["saves"]


def test_deletes_keep_only_valid_ids_and_the_newest_few(client, monkeypatch):
    monkeypatch.setattr(accounts, "MAX_DELETED", 2)
    register(client)
    sync(client, deleted=["x" * 900_000, "not-an-id", "0" * 16 + "\n"])
    assert sync(client)["deleted"] == []
    ids = [f"{n:016x}" for n in range(3)]
    for world_id in ids:
        sync(client, deleted=[world_id])
    assert sorted(sync(client)["deleted"]) == ids[1:]


def test_sync_needs_a_login_and_skips_edited_saves(client):
    assert client.post("/api/sync", json={}).status_code == 401
    register(client)
    kept = new_game(client, name="Kept")
    edited = {**new_game(client, name="Edited"), "sanity": 99.0}
    reply = sync(client, kept, edited)
    assert set(reply["saves"]) == {"Kept"}
    assert all("signature" in save for save in reply["saves"].values())


def test_a_closing_page_gets_no_reply(client):
    register(client)
    response = client.post("/api/sync", json={"saves": {"a": new_game(client)}, "reply": False})
    assert response.status_code == 204
    assert "Azathoth" in sync(client)["saves"]


def test_an_account_holds_at_most_max_saves(client, monkeypatch):
    monkeypatch.setattr(accounts, "MAX_SAVES", 2)
    register(client)
    reply = sync(client, *(new_game(client, name=name) for name in ("One", "Two", "Three")))
    assert len(reply["saves"]) == 2


def test_register_log_out_and_log_back_in(client):
    register(client, "pilot")
    assert client.get("/api/account").get_json()["username"] == "pilot"
    client.post("/api/logout")
    assert client.get("/api/account").get_json()["username"] is None
    response = client.post("/api/login", json={"username": "pilot", "password": PASSWORD})
    assert response.get_json() == {"username": "pilot"}


def test_wrong_passwords_lock_the_login(client):
    register(client, "pilot")
    for _ in range(5):
        assert client.post("/api/login", json={"username": "pilot", "password": "wrong password"}).status_code == 401
    response = client.post("/api/login", json={"username": "pilot", "password": PASSWORD})
    assert response.status_code == 401


def test_a_password_reset_needs_the_right_answer(client):
    register(client, "pilot")
    client.post("/api/logout")
    question = client.post("/api/reset-question", json={"username": "pilot"}).get_json()["question"]
    assert question
    wrong = client.post("/api/reset-password", json={"username": "pilot", "answer": "red", "password": "new-password"})
    assert wrong.get_json()["error"] == "That answer is wrong."
    right = client.post("/api/reset-password", json={"username": "pilot", "answer": ANSWER, "password": "new-password"})
    assert right.get_json() == {"reset": True}
    assert client.post("/api/login", json={"username": "pilot", "password": "new-password"}).status_code == 200


@pytest.mark.parametrize("url", ["/api/portfolio/link", "/api/portfolio/new"])
def test_portfolio_choices_need_a_waiting_portfolio_login(client, url):
    response = client.post(url, json={"username": "pilot", "password": PASSWORD})
    assert response.get_json()["error"] == CHOICE_EXPIRED


def test_a_stale_browser_record_does_not_announce_what_the_account_already_holds(client):
    register(client)
    game = Game.load(signer.verify(new_game(client)))
    game.resources["cultists"].has_manager = True
    hired = signer.sign(game.save_game_state())
    first = play(client, hired, None).get_json()
    assert [achievement["id"] for achievement in first["new_achievements"]] == ["cult_leader"]
    # A second browser whose record never heard of it
    again = play(client, hired, None).get_json()
    assert again["new_achievements"] == []
    assert "cult_leader" in again["record"]["achievements"]


def test_the_accounts_devours_count_toward_totals_on_a_play_tick(client):
    register(client)
    devours = [[f"{n:016x}", n, "quick"] for n in range(1, 10)]
    sync(client, record=signer.sign({"achievements": [], "devours": devours}))
    save, last = almost_devoured()
    reply = play(client, save, None, [{"type": "upgrade", "target": last}]).get_json()
    assert "total_10" in [achievement["id"] for achievement in reply["new_achievements"]]
    assert len(reply["record"]["devours"]) == 10


def test_only_ticks_with_something_to_announce_or_store_read_the_account(client, monkeypatch):
    reads = []
    original = accounts.Accounts.record
    monkeypatch.setattr(accounts.Accounts, "record", lambda self, user_id: reads.append(user_id) or original(self, user_id))
    save, last = almost_devoured()
    play(client, save, None, [{"type": "upgrade", "target": last}])
    assert reads == []
    register(client)
    quiet = new_game(client)
    play(client, quiet, None)
    assert reads == []
    play(client, save, None, [{"type": "upgrade", "target": last}])
    assert len(reads) == 1


def test_a_new_game_carries_its_mode(client):
    assert new_game(client)["mode"] == "idle"
    response = client.post("/api/new-game", json={"name": "Azathoth", "difficulty": "quick", "mode": "clicker"})
    clicker = response.get_json()["save"]
    assert clicker["mode"] == "clicker"
    view = play(client, clicker).get_json()["view"]
    assert (view["mode"], view["clicker"]) == ("Clicker Mode", True)
    assert client.post("/api/new-game", json={"name": "Azathoth", "mode": "frantic"}).status_code == 400


def test_stats_need_a_login(client):
    assert client.get("/api/stats").status_code == 401


def test_stats_add_up_lifetime_sanity_by_difficulty(client):
    register(client)
    assert client.get("/api/stats").get_json() == {"rows": [], "total": {"sanity": 0, "worlds": 0}}
    # A world in progress: 7 held, Ancient Tomes unlocked for 30, the Cult Leader hired for 10
    game = Game.load(signer.verify(new_game(client, "Hydra", "recommended")))
    game.sanity = 7
    game.resources["ancient_tomes"].is_unlocked = True
    game.resources["cultists"].has_manager = True
    sync(client, signer.sign(game.save_game_state()))
    # A devoured world in endless mode counts through its devour, plus what it still holds
    save, last = almost_devoured("Dagon")
    endless = play(client, save, None, [{"type": "upgrade", "target": last}, {"type": "endless"}]).get_json()["save"]
    # A devoured world that was deleted still counts through its devour
    save, last = almost_devoured("Nyarlathotep")
    gone = play(client, save, None, [{"type": "upgrade", "target": last}]).get_json()["save"]
    sync(client, deleted=[gone["world_id"]])
    quick = int(2 * world_cost("quick") + endless["sanity"])
    assert client.get("/api/stats").get_json() == {
        "rows": [{"difficulty": "Quick and Easy", "sanity": quick, "worlds": 2},
                 {"difficulty": "Recommended", "sanity": 47, "worlds": 0}],
        "total": {"sanity": quick + 47, "worlds": 2},
    }
