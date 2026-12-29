import time

import pytest

from game import (DIFFICULTIES, MAX_ACTIONS_PER_TICK, MAX_TAPS_PER_TICK, TAP_BOOST, BadSave, Game, kept_copy,
                  new_resources, world_cost)
from helpers import almost_devoured, signer
from names import great_old_one


def test_an_unknown_difficulty_is_refused():
    with pytest.raises(ValueError, match="Unknown difficulty"):
        Game("Azathoth", difficulty="nightmare")


def test_clicking_a_resource_that_does_not_exist_does_nothing():
    game = Game("Azathoth")
    before = game.save_game_state()
    game.click_resource("shoggoths")
    assert game.save_game_state() == before


def test_a_locked_resource_unlocks_only_once_affordable():
    game = Game("Azathoth")
    tomes = game.resources["ancient_tomes"]
    game.sanity = tomes.unlock_cost - 1
    game.click_resource("ancient_tomes")
    assert not tomes.is_unlocked
    game.sanity = tomes.unlock_cost + 2
    game.click_resource("ancient_tomes")
    assert tomes.is_unlocked
    assert game.sanity == 2
    assert not tomes.is_processing


def test_clicking_a_running_resource_does_not_restart_it():
    game = Game("Azathoth")
    cultists = game.resources["cultists"]
    game.click_resource("cultists")
    cultists.progress = 1.5
    game.click_resource("cultists")
    assert cultists.progress == 1.5


@pytest.mark.parametrize("key", ["shoggoths", "ancient_tomes"])
def test_a_manager_needs_an_unlocked_resource(key):
    game = Game("Azathoth")
    game.sanity = 1e12
    game.hire_manager(key)
    assert game.sanity == 1e12


def test_hiring_a_manager_costs_once_and_starts_production():
    game = Game("Azathoth")
    cultists = game.resources["cultists"]
    game.sanity = cultists.manager_cost - 1
    game.hire_manager("cultists")
    assert not cultists.has_manager
    game.sanity = cultists.manager_cost * 2
    game.hire_manager("cultists")
    game.hire_manager("cultists")
    assert cultists.has_manager and cultists.is_processing
    assert game.sanity == cultists.manager_cost


@pytest.mark.parametrize("upgrade_id, sanity", [("no_such_upgrade", 1e12), ("cultists_speed_2x", 1)])
def test_an_upgrade_that_cannot_be_bought_costs_nothing(upgrade_id, sanity):
    game = Game("Azathoth")
    game.sanity = sanity
    game.buy_upgrade(upgrade_id)
    assert game.sanity == sanity
    assert game.save_game_state()["upgrades"] == []


def test_an_upgrade_is_bought_once():
    game = Game("Azathoth")
    cost = game.upgrades["cultists_speed_2x"].cost
    game.sanity = cost + 5
    game.buy_upgrade("cultists_speed_2x")
    assert game.sanity == 5
    game.sanity = cost + 5
    game.buy_upgrade("cultists_speed_2x")
    assert game.sanity == cost + 5
    assert game.save_game_state()["upgrades"] == ["cultists_speed_2x"]


def test_endless_mode_waits_for_a_devour():
    game = Game("Azathoth")
    game.enter_endless()
    assert not game.endless
    game.devoured_seconds = 60.0
    game.enter_endless()
    assert game.endless


def test_a_tap_hurries_a_working_resource_only_in_clicker_mode():
    for mode, taps in (("clicker", 1), ("idle", 0)):
        game = Game("Azathoth", mode=mode)
        cultists = game.resources["cultists"]
        game.click_resource("cultists")
        game.click_resource("cultists")
        assert cultists.progress == pytest.approx(cultists.production_time * TAP_BOOST * taps)
        assert cultists.is_processing


def test_taps_on_one_resource_are_capped_per_request():
    game = Game("Azathoth", mode="clicker")
    cultists = game.resources["cultists"]
    game.click_resource("cultists")
    for _ in range(MAX_TAPS_PER_TICK + 2):
        game.click_resource("cultists")
    assert cultists.progress == pytest.approx(cultists.production_time * TAP_BOOST * MAX_TAPS_PER_TICK)


def test_a_tap_that_completes_a_cycle_pays_out_at_once():
    game = Game("Azathoth", mode="clicker")
    cultists = game.resources["cultists"]
    game.click_resource("cultists")
    cultists.progress = cultists.production_time * (1 - TAP_BOOST / 2)
    game.click_resource("cultists")
    assert game.sanity == game.production_rate(cultists)
    assert not cultists.is_processing and cultists.progress == 0

    managed = Game("Azathoth", mode="clicker")
    cultists = managed.resources["cultists"]
    cultists.has_manager = cultists.is_processing = True
    cultists.progress = cultists.production_time * (1 - TAP_BOOST / 2)
    managed.click_resource("cultists")
    assert managed.sanity == managed.production_rate(cultists)
    assert cultists.is_processing
    assert cultists.progress == pytest.approx(cultists.production_time * TAP_BOOST / 2)


def test_an_unknown_mode_is_refused():
    with pytest.raises(ValueError, match="Unknown mode"):
        Game("Azathoth", mode="frantic")


def test_a_save_without_a_mode_is_refused():
    data = Game("Azathoth").save_game_state()
    del data["mode"]
    with pytest.raises(BadSave):
        Game.load(data)


@pytest.mark.parametrize("field, value", [("difficulty", "nightmare"), ("mode", ["idle"]), ("sanity", "lots"),
                                          ("worlds_devoured", float("inf")), ("upgrades", ["no_such_upgrade"]),
                                          ("resources", {})])
def test_a_save_with_a_value_the_game_cannot_use_is_refused(field, value):
    with pytest.raises(BadSave):
        Game.load({**Game("Azathoth").save_game_state(), field: value})


def test_a_save_keeps_its_mode_and_its_upgrades():
    game = Game("Azathoth", mode="clicker")
    game.sanity = 1e12
    game.buy_upgrade("cultists_prod_2x")
    loaded = Game.load(game.save_game_state())
    assert loaded.mode == "clicker"
    assert loaded.save_game_state() == game.save_game_state()


def test_a_tick_runs_only_its_first_actions():
    game = Game("Azathoth")
    game.sanity = game.resources["cultists"].manager_cost
    skipped = [{"type": "resource", "target": "shoggoths"}] * MAX_ACTIONS_PER_TICK
    hire = {"type": "manager", "target": "cultists"}
    game.play(game.last_saved, [*skipped, hire])
    assert not game.resources["cultists"].has_manager
    game.play(game.last_saved, [*skipped[1:], hire])
    assert game.resources["cultists"].has_manager


@pytest.mark.parametrize("actions", [None, "resource", [{"type": "summon", "target": "cultists"}, "resource",
                                                        {"type": ["resource"], "target": "cultists"}, {}]])
def test_a_tick_skips_actions_the_game_does_not_know(actions):
    game = Game("Azathoth")
    before = game.save_game_state()
    assert not game.play(game.last_saved, actions)
    assert game.save_game_state() == before


def test_a_tick_says_whether_something_was_unlocked_hired_bought_or_devoured():
    save, last = almost_devoured()
    game = Game.load(signer.verify(save))
    assert not game.play(game.last_saved, [])
    assert game.play(game.last_saved, [{"type": "upgrade", "target": last}])
    assert game.play(game.last_saved, [{"type": "endless"}])
    assert not game.play(game.last_saved, [{"type": "endless"}])
    assert game.play(game.last_saved, [{"type": "reset"}])
    assert not game.play(game.last_saved, [{"type": "resource", "target": "cultists"}])
    game.sanity = 1e12
    assert game.play(game.last_saved, [{"type": "resource", "target": "ancient_tomes"}])
    assert game.play(game.last_saved, [{"type": "manager", "target": "cultists"}])


def test_each_tick_starts_its_own_tap_count_and_devours():
    game = Game("Azathoth", mode="clicker")
    cultists = game.resources["cultists"]
    game.click_resource("cultists")
    taps = [{"type": "resource", "target": "cultists"}] * (MAX_TAPS_PER_TICK + 2)
    game.play(game.last_saved, taps)
    game.play(game.last_saved, taps)
    assert cultists.progress == pytest.approx(cultists.production_time * TAP_BOOST * MAX_TAPS_PER_TICK * 2)

    save, last = almost_devoured()
    game = Game.load(signer.verify(save))
    game.play(game.last_saved, [{"type": "upgrade", "target": last}])
    assert game.devoured_now == [(game.world_id, 1, "quick")]
    game.play(game.last_saved, [])
    assert game.devoured_now == []


def test_of_two_copies_of_a_world_the_one_further_along_is_kept_then_the_newer():
    stale = Game("Azathoth")
    ahead = Game.load(stale.save_game_state())
    ahead.worlds_devoured = 2
    stale.last_saved += 60
    assert kept_copy(stale, ahead) == (ahead, None)
    assert kept_copy(ahead, stale) == (ahead, None)

    older = Game("Azathoth")
    newer = Game.load(older.save_game_state())
    assert kept_copy(older, newer) == (newer, None)
    newer.last_saved += 60
    assert kept_copy(older, newer) == (newer, None)
    assert kept_copy(newer, older) == (newer, None)


def test_of_two_worlds_under_one_name_the_one_begun_later_is_kept_and_the_other_forgotten():
    first, second = Game("Azathoth"), Game("Azathoth")
    first.last_saved -= 3600
    assert kept_copy(first, second) == (second, first.world_id)
    assert kept_copy(second, first) == (second, first.world_id)


def test_a_player_name_matches_a_great_old_one_in_any_case():
    assert great_old_one("yog-sothoth") == "Yog-Sothoth"
    assert great_old_one("Azathoth") is None


def test_sanity_gathered_is_what_is_held_plus_what_was_spent():
    game = Game("Azathoth")
    assert game.sanity_gathered() == 0
    game.sanity = 100
    game.click_resource("ancient_tomes")
    game.hire_manager("cultists")
    game.buy_upgrade("cultists_prod_2x")
    assert game.sanity == 45
    assert game.sanity_gathered() == 100


def test_a_worlds_cost_grows_with_the_difficulty():
    costs = [world_cost(difficulty) for difficulty in DIFFICULTIES]
    assert costs == sorted(costs) and len(set(costs)) == len(costs)
    game = Game("Azathoth", difficulty="quick")
    expected = sum(resource.unlock_cost + resource.manager_cost for resource in game.resources.values())
    expected += sum(upgrade.cost for upgrade in game.upgrades.values())
    assert world_cost("quick") == expected


def test_a_save_from_the_future_is_clamped_to_now():
    data = Game("x").save_game_state()
    data["last_saved"] = time.time() + 10 ** 6
    assert Game.load(data).last_saved <= time.time()


def test_a_manager_keeps_producing_while_the_game_is_closed():
    game = Game("x")
    cultists = game.resources["cultists"]
    cultists.has_manager = cultists.is_processing = True
    game.advance(game.last_saved + 10 * cultists.production_time + 0.5)
    assert game.sanity == 10 * game.production_rate(cultists)


def test_a_hand_click_finishes_one_cycle_however_long_the_game_was_closed():
    game = Game("x")
    game.click_resource("cultists")
    game.advance(game.last_saved + 3600)
    assert game.sanity == game.production_rate(game.resources["cultists"])
    assert not game.resources["cultists"].is_processing


def test_harder_difficulties_cost_more_from_the_second_tier():
    quick, eternal = Game("x", difficulty="quick"), Game("x", difficulty="eternal")
    assert quick.resources["cultists"].manager_cost == eternal.resources["cultists"].manager_cost
    assert quick.resources["ancient_tomes"].unlock_cost < eternal.resources["ancient_tomes"].unlock_cost
    assert quick.upgrades["great_old_ones_prod_5x"].cost < eternal.upgrades["great_old_ones_prod_5x"].cost


def test_next_upgrades_are_the_cheapest_speed_and_production_of_each_unlocked_resource():
    game = Game("x")
    assert [upgrade_id for upgrade_id, _ in game.next_upgrades()] == ["cultists_speed_2x", "cultists_prod_2x"]
    game.upgrades["cultists_speed_2x"].purchased = True
    game.resources["ancient_tomes"].is_unlocked = True
    assert [upgrade_id for upgrade_id, _ in game.next_upgrades()] == [
        "cultists_speed_3x", "cultists_prod_2x", "ancient_tomes_speed_2x", "ancient_tomes_prod_2x"]


def test_buying_the_last_upgrade_devours_the_world_once():
    save, last = almost_devoured()
    game = Game.load(signer.verify(save))
    game.buy_upgrade(last)
    assert game.worlds_devoured == 1
    assert game.devoured_now == [(game.world_id, 1, "quick")]


def test_a_new_world_is_only_begun_after_a_devour():
    game = Game("x")
    world_id = game.world_id
    game.sanity = 50
    game.reset_game()
    assert (game.world_id, game.sanity) == (world_id, 50)


def test_every_resource_has_a_full_set_of_upgrades():
    upgrades = Game("x").upgrades
    assert {upgrade.resource for upgrade in upgrades.values()} == set(new_resources())
    assert upgrades["star_spawn_speed_3x"].description == "3x Speed for Star Spawn"
