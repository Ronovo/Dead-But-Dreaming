import os
import time
from typing import Dict, List

from flask import Flask, abort, jsonify, make_response, redirect, render_template, request, send_from_directory, url_for

from ronovo_portfolio_auth import portfolio_sso, web_session
from ronovo_portfolio_auth.accounts import MAX_USERNAME_LENGTH, PASSWORD_RULE, USERNAME_RULE, Account, AccountError
from ronovo_portfolio_auth.security_questions import MAX_ANSWER_LENGTH, QUESTIONS

from accounts import Accounts
from achievements import ACHIEVEMENT_GROUPS, ACHIEVEMENTS, PlayerRecord, new_achievements, pending_achievements
from game import DEFAULT_DIFFICULTY, DEFAULT_MODE, DIFFICULTIES, MODES, BadSave, Game, world_cost
from names import GREAT_OLD_ONES, MAX_NAME_LENGTH, random_name
from signing import Signer

# A cycle shorter than this is too fast to animate, so its bar is drawn solid
SOLID_BAR_SECONDS = 0.25

EDITED_SAVE = "This save was changed outside the game, so it can't be loaded."
OLD_SAVE = "This save is from an older version of the game, so it can't be loaded. Delete it from Load Game."

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(ROOT, "data"))
COVERAGE_DIR = os.path.join(ROOT, "coverage")


def format_duration(seconds: float) -> str:
    minutes, secs = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    days, hours = divmod(hours, 24)
    if days:
        return f"{days}d {hours:02d}h {minutes:02d}m {secs:02d}s"
    if hours:
        return f"{hours}h {minutes:02d}m {secs:02d}s"
    return f"{minutes}m {secs:02d}s"


def build_view(game: Game) -> Dict:
    """Everything the page shows, worked out here so the browser only has to display it"""
    resources = []
    for key, resource in game.resources.items():
        cycle_seconds = game.cycle_time(resource)
        resources.append({
            "key": key,
            "name": resource.name,
            "unlocked": resource.is_unlocked,
            "rate": int(game.production_rate(resource)),
            "processing": resource.is_processing,
            "progress": min(1.0, resource.progress / resource.production_time),
            "cycle_seconds": cycle_seconds,
            "solid_bar": resource.is_processing and resource.has_manager and cycle_seconds < SOLID_BAR_SECONDS,
            "unlock_cost": int(resource.unlock_cost),
            "can_unlock": game.sanity >= resource.unlock_cost,
            "manager_name": resource.manager_name,
            "manager_cost": int(resource.manager_cost),
            "has_manager": resource.has_manager,
            "can_hire": game.sanity >= resource.manager_cost,
        })

    upgrades = []
    for upgrade_id, upgrade in game.next_upgrades():
        upgrades.append({
            "id": upgrade_id,
            "name": upgrade.name,
            "description": upgrade.description,
            "type": upgrade.upgrade_type,
            "resource": upgrade.resource,
            "cost": int(upgrade.cost),
            "affordable": game.sanity >= upgrade.cost,
        })

    difficulty = DIFFICULTIES[game.difficulty]
    return {
        "player_name": game.player_name,
        "sanity": int(game.sanity),
        "resources": resources,
        "upgrades": upgrades,
        "difficulty_name": difficulty.name,
        "difficulty": difficulty.label,
        "mode": MODES[game.mode].name,
        "clicker": game.mode == "clicker",
        "dream_time": format_duration(game.dream_seconds),
        "ending": game.devoured and not game.endless,
        "endless": game.endless,
        "worlds_devoured": game.worlds_devoured,
        "devoured_time": format_duration(game.devoured_seconds) if game.devoured else None,
    }


def create_app() -> Flask:
    app = Flask(__name__)
    os.makedirs(DATA_DIR, exist_ok=True)
    app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
    web_session.configure(app, "dead_but_dreaming", DATA_DIR)
    accounts = Accounts(os.path.join(DATA_DIR, "accounts.db"))
    login = web_session.LoginSession(accounts)

    @app.errorhandler(AccountError)
    @app.errorhandler(BadSave)
    def refused(error: Exception):
        return jsonify(error=str(error)), 400

    signer = Signer(app.config["SECRET_KEY"])

    def json_body() -> Dict:
        try:
            body = request.get_json(silent=True)
        except RecursionError:
            abort(400)
        if not isinstance(body, dict):
            abort(400)
        return body

    def fields(*names: str) -> List:
        body = json_body()
        return [body.get(name) for name in names]

    def load_save(signed) -> Game:
        """The game a signed save holds. Raises BadSave with the reason the player is shown."""
        save = signer.verify(signed)
        if save is None:
            raise BadSave(EDITED_SAVE)
        try:
            return Game.load(save)
        except BadSave as error:
            raise BadSave(OLD_SAVE) from error

    def sent_record(body: Dict) -> PlayerRecord:
        return PlayerRecord.from_dict(signer.verify(body.get("record")))

    def current_account() -> Account:
        account = login.account()
        if account is None:
            abort(make_response(jsonify(error="Not logged in"), 401))
        return account

    def portfolio_login(portfolio_account: Dict):
        login.portfolio_login(portfolio_account)
        return redirect(url_for("index"))

    def portfolio_error(reason: str):
        return redirect(url_for("index", login_error=portfolio_sso.LOGIN_MESSAGES[reason]))

    def logged_in(account: Account):
        login.log_in(account)
        return jsonify(username=account.username)

    portfolio_sso.add_flask_routes(app, "dead-but-dreaming", portfolio_login, portfolio_error)

    @app.get("/")
    def index():
        return render_template("index.html", max_name_length=MAX_NAME_LENGTH, great_old_ones=GREAT_OLD_ONES,
                               difficulties=DIFFICULTIES, default_difficulty=DEFAULT_DIFFICULTY,
                               modes=MODES, default_mode=DEFAULT_MODE,
                               groups=ACHIEVEMENT_GROUPS, portfolio=portfolio_sso.enabled(), questions=QUESTIONS,
                               portfolio_url=portfolio_sso.portfolio_url(), username_rule=USERNAME_RULE,
                               password_rule=PASSWORD_RULE, max_username_length=MAX_USERNAME_LENGTH,
                               max_answer_length=MAX_ANSWER_LENGTH)

    @app.post("/api/portfolio/link")
    def api_portfolio_link():
        return jsonify(username=login.link_waiting(*fields("username", "password")).username)

    @app.post("/api/portfolio/new")
    def api_portfolio_new():
        return jsonify(username=login.create_waiting().username)

    @app.get("/api/random-name")
    def api_random_name():
        return jsonify(name=random_name())

    @app.post("/api/new-game")
    def api_new_game():
        body = json_body()
        name = body.get("name")
        name = name.strip() if isinstance(name, str) else ""
        difficulty = body.get("difficulty", DEFAULT_DIFFICULTY)
        mode = body.get("mode", DEFAULT_MODE)
        if not name or len(name) > MAX_NAME_LENGTH or not isinstance(difficulty, str) or difficulty not in DIFFICULTIES \
                or not isinstance(mode, str) or mode not in MODES:
            abort(400)
        return jsonify(save=signer.sign(Game(name, difficulty=difficulty, mode=mode).save_game_state()))

    # The browser sends its save and any clicks since the last call; the game catches up to now,
    # applies the clicks in order, and sends back the new save for the browser to keep.
    @app.post("/api/play")
    def api_play():
        body = json_body()
        game = load_save(body.get("save"))
        progressed = game.play(time.time(), body.get("actions"))
        player = sent_record(body)
        player.add_devours(game)

        # A logged-in account is read and written on the browser's 30 second backup, on real progress and when
        # there is something to announce; every other tick leaves the database alone. Another browser may have
        # earned achievements this one's record doesn't know about, so the account's record is merged in before
        # anything is announced, and the reply carries the merged record.
        account = login.account() if body.get("backup") is True or progressed or pending_achievements(game, player) else None
        if account is not None:
            player.merge(accounts.record(account.id))
        new = [{"id": achievement_id, "name": ACHIEVEMENTS[achievement_id].name}
               for achievement_id in new_achievements(game, player)]

        if account is not None:
            accounts.store_save(account.id, game)
            accounts.store_record(account.id, player)

        return jsonify(save=signer.sign(game.save_game_state()), view=build_view(game), new_achievements=new,
                       record=signer.sign(player.to_dict()))

    # Lifetime sanity per difficulty: each devour in the record stands for a full world's spend, so a devoured
    # save adds only what it still holds, and a world in progress adds what it holds and has spent.
    @app.get("/api/stats")
    def api_stats():
        account = current_account()
        stored = accounts.load(account.id)
        player = stored["record"]
        sanity = {difficulty: player.devoured(difficulty) * world_cost(difficulty) for difficulty in DIFFICULTIES}
        for save in stored["saves"].values():
            game = Game.load(save)
            sanity[game.difficulty] += game.sanity if game.devoured else game.sanity_gathered()
        rows = [{"difficulty": DIFFICULTIES[difficulty].name, "sanity": int(sanity[difficulty]),
                 "worlds": player.devoured(difficulty)}
                for difficulty in DIFFICULTIES if sanity[difficulty] or player.devoured(difficulty)]
        return jsonify(rows=rows, total={"sanity": sum(row["sanity"] for row in rows),
                                         "worlds": sum(row["worlds"] for row in rows)})

    @app.get("/api/account")
    def api_account():
        account, waiting = login.account(), login.waiting_name()
        return jsonify(username=account and account.username,
                       portfolio_pending=None if waiting is None else {"username": waiting})

    @app.post("/api/register")
    def api_register():
        return logged_in(accounts.register(*fields("username", "password", "question", "answer")))

    @app.post("/api/login")
    def api_login():
        try:
            return logged_in(accounts.check_login(*fields("username", "password")))
        except AccountError as error:
            return jsonify(error=str(error)), 401

    @app.post("/api/reset-question")
    def api_reset_question():
        return jsonify(question=accounts.security_question(*fields("username")))

    @app.post("/api/reset-password")
    def api_reset_password():
        accounts.reset_password(*fields("username", "answer", "password"))
        return jsonify(reset=True)

    @app.get("/coverage/", defaults={"path": ""})
    @app.get("/coverage/<path:path>")
    def coverage(path):
        if not path or path.endswith("/"):
            path += "index.html"
        return send_from_directory(COVERAGE_DIR, path)

    @app.post("/api/logout")
    def api_logout():
        login.log_out()
        return jsonify(username=None)

    # Applies the worlds this browser deleted, merges its saves, achievements and devours into the account, and
    # sends back everything the account now holds, plus the ids of deleted worlds so the browser drops its copies.
    # A browser that is closing asks for no reply.
    @app.post("/api/sync")
    def api_sync():
        account = current_account()
        body = json_body()
        deleted = body.get("deleted", [])
        if isinstance(deleted, list):
            accounts.delete_worlds(account.id, deleted)
        saves = body.get("saves", {})
        if isinstance(saves, dict):
            for signed in saves.values():
                try:
                    game = load_save(signed)
                except BadSave:
                    continue
                accounts.store_save(account.id, game)
        accounts.store_record(account.id, sent_record(body))
        if body.get("reply") is False:
            return "", 204
        stored = accounts.load(account.id)
        return jsonify(saves={name: signer.sign(save) for name, save in stored["saves"].items()},
                       deleted=stored["deleted"], record=signer.sign(stored["record"].to_dict()))

    return app


if __name__ == "__main__":
    create_app().run()
