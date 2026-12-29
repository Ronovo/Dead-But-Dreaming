import pytest

import webapp
from helpers import PORTFOLIO_PUBLIC_KEY, SECRET_KEY


def pytest_addoption(parser):
    parser.addoption("--update-fixtures", action="store_true",
                     help="rewrite tests/js/fixtures/ from the page and view the server sends now")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(webapp, "DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DEAD_BUT_DREAMING_SECRET_KEY", SECRET_KEY)
    return webapp.create_app().test_client()


@pytest.fixture
def portfolio(monkeypatch):
    monkeypatch.setenv("PORTFOLIO_SSO_URL", "http://portfolio.test")
    monkeypatch.setenv("PORTFOLIO_SSO_PUBLIC_KEY", PORTFOLIO_PUBLIC_KEY)
