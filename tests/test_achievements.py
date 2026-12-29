import pytest

from achievements import ACHIEVEMENT_GROUPS, ACHIEVEMENTS, PlayerRecord
from game import DIFFICULTIES, MODES, Game, new_world_id
from helpers import almost_devoured, signer
from names import GREAT_OLD_ONES


def test_only_valid_entries_are_kept_from_a_record():
    world = new_world_id()
    record = PlayerRecord.from_dict({
        "achievements": ["cult_leader", "made_up", 7],
        "devours": [[world, 1, "quick"], [world, 0, "quick"], [world, True, "quick"], ["not-an-id", 1, "quick"],
                    [world, 2, "nightmare"], [world, 2, ["quick"]], [world, 3], "x"],
        "names": ["Dagon", "dagon", "Azathoth", 7],
    })
    assert record == PlayerRecord({"cult_leader"}, {(world, 1, "quick")}, {"Dagon"})


@pytest.mark.parametrize("data", [None, {}, {"achievements": "all", "devours": "none", "names": "none"}])
def test_a_missing_or_malformed_record_is_empty(data):
    assert PlayerRecord.from_dict(data) == PlayerRecord()


def test_a_record_reads_back_what_it_wrote():
    world = new_world_id()
    record = PlayerRecord({"cult_leader"}, {(world, 1, "quick")}, {"Dagon"})
    assert record.to_dict() == {"achievements": ["cult_leader"], "devours": [[world, 1, "quick"]], "names": ["Dagon"]}
    assert PlayerRecord.from_dict(record.to_dict()) == record


def test_merging_keeps_everything_from_both_records_once():
    world = new_world_id()
    record = PlayerRecord({"cult_leader"}, {(world, 1, "quick")}, {"Dagon"})
    record.merge(PlayerRecord({"cult_leader", "endless"}, {(world, 1, "quick"), (world, 2, "quick")}, {"Hastur"}))
    assert record == PlayerRecord({"cult_leader", "endless"}, {(world, 1, "quick"), (world, 2, "quick")},
                                  {"Dagon", "Hastur"})
    assert record.devoured() == record.devoured("quick") == 2
    assert record.devoured("eternal") == 0


def test_devouring_as_a_named_great_old_one_is_remembered():
    record = PlayerRecord()
    record.add_devours(Game("Cthulhu"))
    assert record == PlayerRecord()
    for name in ("cthulhu", "Azathoth"):
        save, last = almost_devoured(name)
        game = Game.load(signer.verify(save))
        game.buy_upgrade(last)
        record.add_devours(game)
    assert record.names == {"Cthulhu"}
    assert record.devoured("quick") == 2


def test_every_difficulty_means_a_devour_on_each_one():
    game = Game("Hastur", difficulty="eternal")
    every = ACHIEVEMENTS["all_difficulties"].earned
    world = "0" * 16
    assert not every(game, PlayerRecord({f"devour_{d}" for d in DIFFICULTIES}, {(world, 1, "eternal")}))
    assert every(game, PlayerRecord(devours={(world, n, d) for n, d in enumerate(DIFFICULTIES, 1)}))


def test_the_whole_pantheon_needs_every_named_great_old_one():
    pantheon = ACHIEVEMENTS["all_names"].earned
    game = Game("Dagon", difficulty="quick")
    assert not pantheon(game, PlayerRecord(names=set(GREAT_OLD_ONES[:-1])))
    assert pantheon(game, PlayerRecord(names=set(GREAT_OLD_ONES)))


def test_world_achievements_fire_on_their_state():
    game = Game("x", difficulty="short")
    earned = lambda key: ACHIEVEMENTS[key].earned(game, PlayerRecord())
    assert not any(earned(key) for key in ("all_managers", "endless", "sanity_million", "short_streak", "quick_fast"))
    for resource in game.resources.values():
        resource.has_manager = True
    game.sanity = 1_000_000
    game.devoured_seconds = 19 * 60
    game.endless = True
    game.worlds_devoured = 3
    assert all(earned(key) for key in ("all_managers", "endless", "sanity_million", "short_streak"))
    assert not earned("quick_fast")
    game.difficulty = "quick"
    assert earned("quick_fast")
    game.devoured_seconds = 20 * 60
    assert not earned("quick_fast")


def test_timed_achievements_fire_in_their_own_mode_and_difficulty():
    nothing = PlayerRecord()
    for difficulty in DIFFICULTIES:
        for mode in MODES:
            achievement = ACHIEVEMENTS[f"{difficulty}_fast" + ("_clicker" if mode == "clicker" else "")]
            assert (achievement.difficulty, achievement.mode) == (difficulty, mode)
            game = Game("x", difficulty=difficulty, mode=mode)
            assert not achievement.earned(game, nothing)
            game.devoured_seconds = 1.0
            assert achievement.earned(game, nothing)
            other = Game("x", difficulty=difficulty, mode="idle" if mode == "clicker" else "clicker")
            other.devoured_seconds = 1.0
            assert not achievement.earned(other, nothing)
    assert ACHIEVEMENTS["quick_fast"].description == "Devour a world on Quick and Easy in under 20 minutes in Idle Mode"
    assert ACHIEVEMENTS["short_fast_clicker"].description.endswith("in under 1 hour in Clicker Mode")
    assert ACHIEVEMENTS["recommended_fast"].description.endswith("in under 5 hours in Idle Mode")


def test_achievements_are_grouped_by_difficulty():
    assert list(ACHIEVEMENT_GROUPS) == ["all", *DIFFICULTIES]
    assert sum(len(members) for _, members in ACHIEVEMENT_GROUPS.values()) == len(ACHIEVEMENTS)
    assert ACHIEVEMENT_GROUPS["short"][0] == "Short Dream"
    assert "devour_short" in ACHIEVEMENT_GROUPS["short"][1]
    assert "total_10" in ACHIEVEMENT_GROUPS["all"][1]
