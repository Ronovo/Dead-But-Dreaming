import json
from pathlib import Path

from game import Game
from webapp import build_view

FIXTURES = Path(__file__).parent / "js" / "fixtures"


def test_the_js_tests_run_on_the_page_and_view_the_server_sends(client, request):
    current = {"page.html": client.get("/").get_data(as_text=True),
               "view.json": json.dumps(build_view(Game("Dagon", difficulty="quick")), indent=2) + "\n"}
    request.getfixturevalue("portfolio")
    current["page-portfolio.html"] = client.get("/").get_data(as_text=True)

    if request.config.getoption("--update-fixtures"):
        FIXTURES.mkdir(exist_ok=True)
        for name, text in current.items():
            (FIXTURES / name).write_text(text, encoding="utf-8", newline="\n")

    def out_of_date(name, text):
        path = FIXTURES / name
        return not path.exists() or path.read_text(encoding="utf-8") != text

    stale = [name for name, text in current.items() if out_of_date(name, text)]
    assert not stale, f"{stale} in tests/js/fixtures/ are out of date: run pytest --update-fixtures and commit them"
