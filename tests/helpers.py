from ronovo_portfolio_auth import portfolio_sso
from ronovo_portfolio_auth.security_questions import QUESTIONS

from game import Game, world_cost
from signing import Signer

SECRET_KEY = "test"
PASSWORD = "long-password"
ANSWER = "blue"
signer = Signer(SECRET_KEY)
PORTFOLIO_KEY, PORTFOLIO_PUBLIC_KEY = portfolio_sso.new_key_pair()


def new_game(client, name="Azathoth", difficulty="quick"):
    return client.post("/api/new-game", json={"name": name, "difficulty": difficulty}).get_json()["save"]


def almost_devoured(name="Dagon"):
    """A signed quick world one upgrade short of being devoured, with the sanity to buy it, and that upgrade's id."""
    game = Game(name, difficulty="quick")
    *upgrade_ids, last = game.upgrades
    game.sanity = world_cost("quick")
    for key in game.resources:
        game.click_resource(key)
        game.hire_manager(key)
    for upgrade_id in upgrade_ids:
        game.buy_upgrade(upgrade_id)
    game.sanity = game.upgrades[last].cost
    return signer.sign(game.save_game_state()), last


def register(client, username="pilot"):
    response = client.post("/api/register", json={"username": username, "password": PASSWORD,
                                                  "question": QUESTIONS[0], "answer": ANSWER})
    assert response.status_code == 200, response.get_json()


def play(client, save, record=None, actions=(), backup=False):
    return client.post("/api/play", json={"save": save, "record": record, "actions": list(actions), "backup": backup})


def sync(client, *saves, deleted=(), record=None):
    return client.post("/api/sync", json={"saves": {str(n): save for n, save in enumerate(saves)},
                                          "deleted": list(deleted), "record": record}).get_json()
