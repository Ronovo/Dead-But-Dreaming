import re
import secrets
import time
from collections import Counter
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple
from upgrades import Upgrade, new_upgrades

# Fields a save sets on a resource; the save comes from the browser, so nothing else is accepted
SAVED_RESOURCE_FIELDS = {
    "has_manager": bool,
    "is_unlocked": bool,
    "is_processing": bool,
    "progress": float,
}

# Every new world gets its own id, so two worlds with the same name are never mistaken for one another
WORLD_ID_PATTERN = re.compile(r"[0-9a-f]{16}")


def new_world_id() -> str:
    return secrets.token_hex(8)


def is_world_id(value) -> bool:
    return isinstance(value, str) and WORLD_ID_PATTERN.fullmatch(value) is not None


@dataclass
class Difficulty:
    name: str
    estimate: str
    growth: float  # Costs on tier n are multiplied by growth ** n, so tier 1 is the same on every difficulty

    @property
    def label(self) -> str:
        return f"{self.name} ({self.estimate})"

DIFFICULTIES = {
    "quick": Difficulty("Quick and Easy", "about 15-20 min", 0.62),
    "short": Difficulty("Short Dream", "about 1 hour", 0.80),
    "recommended": Difficulty("Recommended", "about 4-5 hours", 1.0),
    "long_haul": Difficulty("Long Haul", "about 20 hours", 1.23),
    "eternal": Difficulty("Eternal", "about 60-80 hours", 1.45),
}
DEFAULT_DIFFICULTY = "recommended"


@dataclass
class Mode:
    name: str
    reason: str

# How a world is played. In Clicker Mode a tap on a working resource adds TAP_BOOST of a cycle, at most
# MAX_TAPS_PER_TICK times per resource in one request, which is about 12 taps a second.
MODES = {
    "idle": Mode("Idle Mode", "The cult works at its own pace. For leaving the dream running."),
    "clicker": Mode("Clicker Mode", "Tap a resource while it works to hurry it along. For sitting down and playing."),
}
DEFAULT_MODE = "idle"
TAP_BOOST = 0.05
MAX_TAPS_PER_TICK = 3
# A tick carries the clicks since the last one, four times a second, so this is far more than a person can click.
MAX_ACTIONS_PER_TICK = 200

def round_cost(cost: float) -> float:
    """Round to 2 significant figures so scaled prices stay readable"""
    return float(f"{cost:.2g}")

@dataclass
class Resource:
    key: str
    name: str
    base_production: float
    production_time: float
    manager_name: str
    unlock_cost: float
    manager_cost: float
    progress: float = 0
    is_processing: bool = False
    has_manager: bool = False
    is_unlocked: bool = False

def new_resources() -> Dict[str, Resource]:
    """A world's resources before any difficulty scaling, with only Cultists unlocked."""
    resources = [
        Resource("cultists", "Cultists", 1, 2.0, "Cult Leader", 0, 10, is_unlocked=True),
        Resource("ancient_tomes", "Ancient Tomes", 5, 3.0, "Mad Librarian", 30, 60),
        Resource("eldritch_artifacts", "Eldritch Artifacts", 15, 4.0, "Relic Hunter", 200, 400),
        Resource("sacrifices", "Sacrifices", 50, 5.0, "High Priest", 1500, 3000),
        Resource("dark_rituals", "Dark Rituals", 200, 6.0, "Ritual Master", 10000, 20000),
        Resource("cosmic_energy", "Cosmic Energy", 750, 7.0, "Star Priest", 75000, 150000),
        Resource("elder_signs", "Elder Signs", 3000, 8.0, "Sign Keeper", 500000, 1000000),
        Resource("dimensional_gates", "Dimensional Gates", 10000, 9.0, "Gate Keeper", 3000000, 6000000),
        Resource("star_spawn", "Star Spawn", 50000, 10.0, "Spawn Master", 15000000, 30000000),
        Resource("great_old_ones", "Great Old Ones", 200000, 12.0, "Elder Priest", 60000000, 120000000),
    ]
    return {resource.key: resource for resource in resources}


class BadSave(ValueError):
    """A save the game can't load: a field is missing, has the wrong type or names something the game lacks"""


class Game:
    def __init__(self, player_name: Optional[str] = None, difficulty: str = DEFAULT_DIFFICULTY,
                 mode: str = DEFAULT_MODE):
        self.player_name = player_name
        self.difficulty = difficulty
        if self.difficulty not in DIFFICULTIES:
            raise ValueError(f"Unknown difficulty {self.difficulty!r}")
        self.mode = mode
        if self.mode not in MODES:
            raise ValueError(f"Unknown mode {self.mode!r}")
        self.taps = Counter()  # Taps on each resource in this tick, capped at MAX_TAPS_PER_TICK
        self.worlds_devoured = 0
        self.last_saved = time.time()
        self.devoured_now = []  # (world_id, worlds_devoured, difficulty) of devours in this tick
        self.new_world()

    @classmethod
    def load(cls, data: Dict) -> "Game":
        """The game a save holds. Raises BadSave when the save can't be used."""
        try:
            game = cls(difficulty=data["difficulty"], mode=data["mode"])
            game._load_game_state(data)
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError) as error:
            raise BadSave(str(error)) from error
        return game

    def new_world(self):
        self.world_id = new_world_id()
        self.sanity = 0
        self.dream_seconds = 0.0  # Time spent on the current world, including time the game was closed
        self.devoured_seconds = None  # Dream time when the world was devoured; None until then
        self.endless = False  # Chose to keep feeding on the devoured world
        self.resources = new_resources()
        self.upgrades = new_upgrades(self.resources)
        self.apply_difficulty()

    def _load_game_state(self, data: Dict):
        self.player_name = str(data["player_name"])
        self.world_id = str(data["world_id"])
        self.sanity = float(data["sanity"])
        self.worlds_devoured = int(data["worlds_devoured"])
        # A save can't be from the future: catching up to a later time would freeze the game until then.
        self.last_saved = min(float(data["last_saved"]), time.time())
        self.dream_seconds = float(data["dream_seconds"])
        devoured_seconds = data["devoured_seconds"]
        self.devoured_seconds = None if devoured_seconds is None else float(devoured_seconds)
        self.endless = bool(data["endless"])

        for key, resource in self.resources.items():
            saved = data["resources"][key]
            for field, field_type in SAVED_RESOURCE_FIELDS.items():
                setattr(resource, field, field_type(saved[field]))
            if resource.has_manager and resource.is_unlocked:
                resource.is_processing = True

        for upgrade_id in data["upgrades"]:
            self.upgrades[upgrade_id].purchased = True

    @property
    def devoured(self) -> bool:
        return self.devoured_seconds is not None

    def all_managers_hired(self) -> bool:
        return all(resource.has_manager for resource in self.resources.values())

    def fully_upgraded(self, resource_key: Optional[str] = None) -> bool:
        """Every upgrade bought, for one resource or, without one, for the whole world"""
        return all(upgrade.purchased for upgrade in self.upgrades.values()
                   if resource_key is None or upgrade.resource == resource_key)

    def progress(self) -> Tuple:
        """Orders two copies of a world: the one further along first, then the newer one."""
        purchases = sum(upgrade.purchased for upgrade in self.upgrades.values())
        purchases += sum(resource.is_unlocked + resource.has_manager for resource in self.resources.values())
        return self.worlds_devoured, self.devoured, purchases, self.sanity, self.last_saved

    def started_at(self) -> float:
        """When this world began, which tells an older world from a newer one with the same name."""
        return self.last_saved - self.dream_seconds

    def save_game_state(self) -> Dict:
        return {
            "player_name": self.player_name,
            "world_id": self.world_id,
            "difficulty": self.difficulty,
            "mode": self.mode,
            "sanity": self.sanity,
            "worlds_devoured": self.worlds_devoured,
            "last_saved": self.last_saved,
            "dream_seconds": self.dream_seconds,
            "devoured_seconds": self.devoured_seconds,
            "endless": self.endless,
            "resources": {key: {field: getattr(resource, field) for field in SAVED_RESOURCE_FIELDS}
                          for key, resource in self.resources.items()},
            "upgrades": [upgrade_id for upgrade_id, upgrade in self.upgrades.items() if upgrade.purchased],
        }

    def sanity_gathered(self) -> float:
        """Everything this world has produced: what it holds plus what its unlocks, managers and upgrades cost"""
        spent = sum(resource.unlock_cost for resource in self.resources.values() if resource.is_unlocked)
        spent += sum(resource.manager_cost for resource in self.resources.values() if resource.has_manager)
        spent += sum(upgrade.cost for upgrade in self.upgrades.values() if upgrade.purchased)
        return self.sanity + spent

    def _multiplier(self, resource: Resource, upgrade_type: str) -> float:
        """What a resource's purchased upgrades of one type multiply to"""
        multiplier = 1.0
        for upgrade in self.upgrades.values():
            if upgrade.resource == resource.key and upgrade.upgrade_type == upgrade_type and upgrade.purchased:
                multiplier *= upgrade.multiplier
        return multiplier

    def production_rate(self, resource: Resource) -> float:
        return resource.base_production * self._multiplier(resource, "production")

    def cycle_time(self, resource: Resource) -> float:
        return resource.production_time / self._multiplier(resource, "speed")

    def update_resource(self, resource: Resource, dt: float):
        if not resource.is_processing:
            return
        resource.progress += dt * self._multiplier(resource, "speed")
        cycles_completed = int(resource.progress / resource.production_time)
        if cycles_completed <= 0:
            return
        if resource.has_manager:
            self.sanity += self.production_rate(resource) * cycles_completed
            resource.progress %= resource.production_time
        else:
            # Without a manager, one click is one cycle, however long the game was closed
            self.sanity += self.production_rate(resource)
            resource.is_processing = False
            resource.progress = 0

    def advance(self, now: float):
        """Run the game from the last save up to now, including any time the game was closed"""
        dt = max(0.0, now - self.last_saved)
        self.dream_seconds += dt
        for resource in self.resources.values():
            if resource.is_unlocked:
                self.update_resource(resource, dt)
        self.last_saved = now

    def play(self, now: float, actions) -> bool:
        """One tick: catches up to now, then applies the first MAX_ACTIONS_PER_TICK clicks in order, skipping any
        it doesn't know. True when something was unlocked, hired, bought or devoured."""
        self.taps.clear()
        self.devoured_now = []
        self.advance(now)
        before = self._progress_marker()
        handlers = {
            "resource": self.click_resource,
            "manager": self.hire_manager,
            "upgrade": self.buy_upgrade,
            "reset": lambda _target: self.reset_game(),
            "endless": lambda _target: self.enter_endless(),
        }
        for action in actions[:MAX_ACTIONS_PER_TICK] if isinstance(actions, list) else []:
            kind = action.get("type") if isinstance(action, dict) else None
            if isinstance(kind, str) and kind in handlers:
                handlers[kind](str(action.get("target", "")))
        return self._progress_marker() != before

    def _progress_marker(self) -> Tuple:
        """Changes only when something is unlocked, hired, bought or devoured"""
        return (
            tuple(resource.is_unlocked for resource in self.resources.values()),
            tuple(resource.has_manager for resource in self.resources.values()),
            tuple(upgrade.purchased for upgrade in self.upgrades.values()),
            self.devoured,
            self.endless,
            self.worlds_devoured,
        )

    def _spend(self, cost: float) -> bool:
        if self.sanity < cost:
            return False
        self.sanity -= cost
        return True

    def click_resource(self, resource_key: str):
        resource = self.resources.get(resource_key)
        if resource is None:
            return
        if not resource.is_unlocked:
            if self._spend(resource.unlock_cost):
                resource.is_unlocked = True
        elif not resource.is_processing:
            resource.is_processing = True
            resource.progress = 0
        elif self.mode == "clicker":
            self.tap(resource)

    def tap(self, resource: Resource):
        """Hurries a working resource along by TAP_BOOST of a cycle, paying out any cycle that completes"""
        if self.taps[resource.key] >= MAX_TAPS_PER_TICK:
            return
        self.taps[resource.key] += 1
        resource.progress += resource.production_time * TAP_BOOST
        self.update_resource(resource, 0)

    def hire_manager(self, resource_key: str):
        resource = self.resources.get(resource_key)
        if resource is None or not resource.is_unlocked:
            return
        if not resource.has_manager and self._spend(resource.manager_cost):
            resource.has_manager = True
            resource.is_processing = True
            self.record_devoured()

    def buy_upgrade(self, upgrade_id: str):
        upgrade = self.upgrades.get(upgrade_id)
        if upgrade is not None and not upgrade.purchased and self._spend(upgrade.cost):
            upgrade.purchased = True
            self.record_devoured()

    def record_devoured(self):
        """Count the world and remember how long the dream took, the first time every upgrade is bought and
        every manager is hired"""
        if not self.devoured and self.fully_upgraded() and self.all_managers_hired():
            self.devoured_seconds = self.dream_seconds
            self.worlds_devoured += 1
            self.devoured_now.append((self.world_id, self.worlds_devoured, self.difficulty))

    def enter_endless(self):
        if self.devoured:
            self.endless = True

    def next_upgrades(self) -> List[Tuple[str, Upgrade]]:
        """The next speed and next production upgrade for each unlocked resource"""
        found = []
        for key, resource in self.resources.items():
            if not resource.is_unlocked:
                continue
            for upgrade_type in ("speed", "production"):
                unbought = [(upgrade_id, upgrade) for upgrade_id, upgrade in self.upgrades.items()
                            if upgrade.resource == key and upgrade.upgrade_type == upgrade_type
                            and not upgrade.purchased]
                found.extend(unbought[:1])
        return found

    def reset_game(self):
        """After a devour, start a new world under the same name, keeping the worlds_devoured counter"""
        if self.devoured:
            self.new_world()

    def apply_difficulty(self):
        """Scale each tier's costs for the difficulty."""
        growth = DIFFICULTIES[self.difficulty].growth
        multipliers = {key: growth ** tier for tier, key in enumerate(self.resources)}
        for key, resource in self.resources.items():
            resource.unlock_cost = round_cost(resource.unlock_cost * multipliers[key])
            resource.manager_cost = round_cost(resource.manager_cost * multipliers[key])
        for upgrade in self.upgrades.values():
            upgrade.cost = round_cost(upgrade.cost * multipliers[upgrade.resource])


def kept_copy(stored: Game, incoming: Game) -> Tuple[Game, Optional[str]]:
    """Which of two saves under one name an account keeps, and the id of the world it forgets, if any. Of two
    copies of one world, the one further along is kept, and the newer one breaks a tie. Of two different worlds,
    the one begun later is kept and the other is forgotten."""
    if stored.world_id == incoming.world_id:
        return (stored if stored.progress() > incoming.progress() else incoming), None
    if stored.started_at() > incoming.started_at():
        return stored, incoming.world_id
    return incoming, stored.world_id


def world_cost(difficulty: str) -> float:
    """What devouring a world on a difficulty costs in total"""
    game = Game(difficulty=difficulty)
    for resource in game.resources.values():
        resource.is_unlocked = resource.has_manager = True
    for upgrade in game.upgrades.values():
        upgrade.purchased = True
    return game.sanity_gathered()
