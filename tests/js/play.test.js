import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNERS_KEY, RECORD_KEY, SAVE_PREFIX, STYLE_KEY, blockStorage, emptyAccount, record, save,
} from './helpers.js';

// The page and view as the server sends them. pytest fails when these files fall behind the server.
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name) => readFileSync(join(FIXTURES, name), 'utf8');
const PAGE = fixture('page.html');
const PORTFOLIO_PAGE = fixture('page-portfolio.html');
const VIEW = JSON.parse(fixture('view.json'));

function page({ portfolio = false } = {}) {
  const body = new DOMParser().parseFromString(portfolio ? PORTFOLIO_PAGE : PAGE, 'text/html').body;
  document.documentElement.replaceChild(document.importNode(body, true), document.body);
}

function reply(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function resource(key, overrides = {}) {
  return { key, name: key, manager_name: `${key} keeper`, unlocked: false, rate: 1, processing: false, progress: 0,
    cycle_seconds: 2, solid_bar: false, unlock_cost: 30, can_unlock: false, manager_cost: 10, has_manager: false,
    can_hire: false, ...overrides };
}

function upgrade(id, type, resourceKey, cost, affordable = false) {
  return { id, name: id, description: `${type} for ${resourceKey}`, type, resource: resourceKey, cost, affordable };
}

function view(overrides = {}) {
  return {
    player_name: 'Dagon', sanity: 1234, difficulty_name: 'Quick and Easy', difficulty: 'Quick and Easy (15 min)',
    mode: 'Idle Mode', clicker: false,
    dream_time: '0m 05s', ending: false, endless: false, worlds_devoured: 0, devoured_time: null,
    resources: [resource('cultists', { unlocked: true }), resource('tomes')],
    upgrades: [upgrade('cultists_speed_2x', 'speed', 'cultists', 50), upgrade('cultists_prod_2x', 'production', 'cultists', 15, true)],
    ...overrides,
  };
}

function played(overrides = {}, extra = {}) {
  return { save: save(), view: view(overrides), new_achievements: [], record: record(), ...extra };
}

const NEW_GAME = { 'POST /api/new-game': { save: save() }, 'POST /api/play': played() };
const EMPTY_ACCOUNT = { 'POST /api/sync': emptyAccount() };

const listeners = [];
let server;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  for (const target of [window, document]) {
    const listen = target.addEventListener;
    vi.spyOn(target, 'addEventListener').mockImplementation(function track(type, listener, options) {
      listeners.push([target, type, listener, options]);
      return listen.call(this, type, listener, options);
    });
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const [target, type, listener, options] of listeners.splice(0)) {
    target.removeEventListener(type, listener, options);
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakeServer(routes) {
  const calls = [];
  const fetch = vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return reply(404, { error: `${url} is not faked` });
    }
    const result = typeof handler === 'function' ? await handler(body) : handler;
    return typeof result?.json === 'function' ? result : reply(200, result);
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, calls, routes };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

async function boot({ routes = {}, portfolio = false, stored = {} } = {}) {
  page({ portfolio });
  for (const [key, value] of Object.entries(stored)) {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  server = fakeServer({ 'GET /api/account': { username: null, portfolio_pending: null }, ...routes });
  vi.resetModules();
  await import('../../Game_Logic/static/js/play.js');
  await flush();
}

const $ = (id) => document.getElementById(id);
const shown = () => [...document.querySelectorAll('.screen')].filter((s) => !s.hidden).map((s) => s.id);
const posted = (url) => server.calls.filter((call) => call.method === 'POST' && call.url === url);
const stored = (key) => JSON.parse(localStorage.getItem(key));

async function click(element) {
  element.click();
  await flush();
}

async function submit(form) {
  form.requestSubmit();
  await flush();
}

function choose(id, value) {
  $(id).value = value;
  $(id).dispatchEvent(new Event('change'));
}

async function startNewGame(name = 'Dagon') {
  await click($('new-game'));
  $('name-input').value = name;
  await submit($('name-form'));
}

describe('menus', () => {
  it('starts a new game under a name and difficulty', async () => {
    await boot({ routes: NEW_GAME });
    expect(shown()).toEqual(['main-menu']);
    await startNewGame();
    expect(posted('/api/new-game')[0].body).toEqual({ name: 'Dagon', difficulty: 'recommended', mode: 'idle' });
    expect(shown()).toEqual(['game']);
    expect(document.title).toBe('Dead But Dreaming - Dagon');
    expect(document.documentElement.dataset.style).toBe('dagon');
    expect($('sanity').textContent).toBe('1,234');
    expect($('difficulty-label').textContent).toBe('Difficulty: Quick and Easy (15 min) in Idle Mode');
    expect(stored(`${SAVE_PREFIX}Dagon`)).toEqual(save());
  });

  it('gives a world not named after a Great Old One the Cthulhu style', async () => {
    await boot({ stored: { [STYLE_KEY]: 'dagon' },
      routes: { 'POST /api/new-game': { save: save('Wilbur') }, 'POST /api/play': played() } });
    expect(document.documentElement.dataset.style).toBe('dagon');
    await startNewGame('Wilbur');
    expect(document.documentElement.dataset.style).toBe('cthulhu');
  });

  it('offers a way back to the main menu from every other screen', async () => {
    await boot({ routes: NEW_GAME });
    expect($('main-menu-button').hidden).toBe(true);
    await click($('show-achievements'));
    expect($('main-menu-button').hidden).toBe(false);
    await click($('main-menu-button'));
    expect(shown()).toEqual(['main-menu']);
    await startNewGame();
    expect(document.title).toBe('Dead But Dreaming - Dagon');
    await click($('main-menu-button'));
    expect(shown()).toEqual(['main-menu']);
    expect($('main-menu-button').hidden).toBe(true);
    expect(document.title).toBe('Dead But Dreaming');
    const ticks = posted('/api/play').length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted('/api/play')).toHaveLength(ticks);
  });

  it('starts a Clicker Mode world when that card is picked', async () => {
    await boot({ routes: NEW_GAME });
    await click($('new-game'));
    expect(document.querySelector('input[name="mode"]:checked').value).toBe('idle');
    document.querySelector('input[name="mode"][value="clicker"]').checked = true;
    $('name-input').value = 'Dagon';
    await submit($('name-form'));
    expect(posted('/api/new-game')[0].body.mode).toBe('clicker');
  });

  it('asks for a name, and asks before overwriting a save', async () => {
    await boot({ stored: { [`${SAVE_PREFIX}Dagon`]: save() },
      routes: { 'POST /api/new-game': { save: save('Dagon', 'b') }, 'POST /api/play': played() } });
    await click($('new-game'));
    $('name-input').value = '   ';
    await submit($('name-form'));
    expect($('name-error').textContent).toBe('Please enter a name');
    $('name-input').value = 'Dagon';
    await submit($('name-form'));
    expect($('confirm').hidden).toBe(false);
    expect($('confirm-message').textContent).toBe('Save game already exists. Overwrite?');
    await click($('confirm-no'));
    expect(posted('/api/new-game')).toHaveLength(0);
    await submit($('name-form'));
    await click($('confirm-yes'));
    expect($('confirm').hidden).toBe(true);
    expect(shown()).toEqual(['game']);
  });

  it('shows why a new game was refused, and suggests names', async () => {
    let names = 0;
    await boot({ routes: { 'POST /api/new-game': reply(400, {}), 'GET /api/random-name': () => {
      names += 1;
      return names === 1 ? { name: 'Hastur' } : reply(500, { error: 'No names left' });
    } } });
    await click($('new-game'));
    await click($('random-name'));
    expect($('name-input').value).toBe('Hastur');
    await click($('random-name'));
    expect($('name-error').textContent).toBe('No names left');
    await submit($('name-form'));
    expect($('name-error').textContent).toBe('/api/new-game returned 400');
    expect(shown()).toEqual(['name-entry']);
    await click(document.querySelector('#name-entry .back'));
    expect(shown()).toEqual(['main-menu']);
  });

  it('lists, loads and deletes saves', async () => {
    await boot({ stored: { [`${SAVE_PREFIX}Dagon`]: save(), [`${SAVE_PREFIX}Broken`]: '{not json' },
      routes: { 'POST /api/play': played() } });
    await click($('load-game'));
    expect($('no-saves').hidden).toBe(true);
    const rows = () => [...document.querySelectorAll('.save-row .menu-button')].map((b) => b.textContent);
    expect(rows()).toEqual(['Broken', 'Dagon']);
    await click(document.querySelector('.save-row .menu-button'));
    expect($('menu-error').textContent).toBe("Broken can't be read. Delete it from Load Game.");
    await click($('load-game'));
    await click(document.querySelectorAll('.delete-button')[1]);
    await click($('confirm-yes'));
    expect(rows()).toEqual(['Broken']);
    await click(document.querySelector('.delete-button'));
    await click($('confirm-yes'));
    expect($('no-saves').hidden).toBe(false);
  });

  it('keeps and restores the chosen style', async () => {
    await boot({ stored: { [STYLE_KEY]: 'dagon' } });
    expect($('style-picker').value).toBe('dagon');
    choose('style-picker', 'cthulhu');
    expect(localStorage.getItem(STYLE_KEY)).toBe('cthulhu');
    await boot({ stored: { [STYLE_KEY]: 'not-a-style' } });
    expect(document.documentElement.dataset.style).not.toBe('not-a-style');
  });

  it('marks earned achievements and goes back to the menu', async () => {
    await boot({ stored: { [RECORD_KEY]: record(['goo_manager']) } });
    await click($('show-achievements'));
    const earned = [...document.querySelectorAll('[data-achievement].earned')].map((item) => item.dataset.achievement);
    expect(earned).toEqual(['goo_manager']);
    expect($('achievements-back').textContent).toBe('Back to Menu');
    await click($('achievements-back'));
    expect(shown()).toEqual(['main-menu']);
  });

  it('filters achievements by difficulty and by whether they are earned', async () => {
    await boot({ stored: { [RECORD_KEY]: record(['goo_manager']) } });
    await click($('show-achievements'));
    const visible = () => [...document.querySelectorAll('.achievement')].filter((item) => !item.hidden)
      .map((item) => item.dataset.achievement);
    const groups = () => [...document.querySelectorAll('.achievement-group')].filter((group) => !group.hidden)
      .map((group) => group.dataset.group);
    const count = (key) => document.querySelector(`.achievement-group[data-group="${key}"] .group-count`).textContent;
    const within = (key) => [...document.querySelectorAll(`.achievement-group[data-group="${key}"] .achievement`)]
      .map((item) => item.dataset.achievement);
    const every = [...document.querySelectorAll('.achievement')].map((item) => item.dataset.achievement);
    expect(visible()).toEqual(every);
    expect([count('all'), count('quick')]).toEqual([`1 / ${within('all').length}`, `0 / ${within('quick').length}`]);
    const quick = document.querySelector('.filter-button[data-group="quick"]');
    await click(quick);
    expect(quick.getAttribute('aria-pressed')).toBe('true');
    expect(groups()).toEqual(['quick']);
    expect(visible()).toEqual(within('quick'));
    choose('state-filter', 'earned');
    expect(visible()).toEqual([]);
    expect($('no-achievements').hidden).toBe(false);
    await click(quick);
    expect(quick.getAttribute('aria-pressed')).toBe('false');
    expect(visible()).toEqual(['goo_manager']);
    expect(groups()).toEqual(['all']);
    choose('state-filter', 'locked');
    expect(visible()).toEqual(every.filter((id) => id !== 'goo_manager'));
    expect($('no-achievements').hidden).toBe(true);
    choose('mode-filter', 'idle');
    expect(visible()).toEqual(expect.arrayContaining(['cult_leader', 'quick_fast']));
    expect(visible()).not.toContain('quick_fast_clicker');
    choose('mode-filter', 'clicker');
    expect(visible()).toEqual(expect.arrayContaining(['cult_leader', 'quick_fast_clicker']));
    expect(visible()).not.toContain('quick_fast');
    choose('state-filter', '');
    choose('mode-filter', '');
    expect(visible()).toEqual(every);
  });

  it('runs without storage when the browser blocks it', async () => {
    blockStorage();
    await boot({ routes: NEW_GAME });
    await click($('load-game'));
    expect($('no-saves').hidden).toBe(false);
    await click(document.querySelector('#load-list .back'));
    await startNewGame();
    expect(shown()).toEqual(['game']);
  });
});

describe('accounts', () => {
  const login = { 'POST /api/login': { username: 'pilot' },
    ...EMPTY_ACCOUNT };

  it('logs in, syncs and returns to where the player was', async () => {
    await boot({ routes: login });
    expect($('login-warning').hidden).toBe(false);
    await click($('login-button'));
    expect(shown()).toEqual(['login']);
    $('login-username').value = 'pilot';
    $('login-password').value = 'longpassword';
    await submit($('login-form'));
    expect(posted('/api/login')[0].body).toEqual({ username: 'pilot', password: 'longpassword' });
    expect($('login-password').value).toBe('');
    expect($('account-name').textContent).toBe('pilot');
    expect([$('login-button').hidden, $('logout-button').hidden, $('portfolio-button').hidden]).toEqual([true, false, true]);
    expect(posted('/api/sync')).toHaveLength(1);
    expect(shown()).toEqual(['main-menu']);
  });

  it('shows why a login failed', async () => {
    await boot({ routes: { 'POST /api/login': reply(401, { error: 'Wrong username or password.' }) } });
    await click($('login-button'));
    await submit($('login-form'));
    expect($('login-error').textContent).toBe('Wrong username or password.');
    await click($('login-back'));
    expect(shown()).toEqual(['main-menu']);
  });

  it('explains a refusal whose answer is not JSON', async () => {
    await boot({ routes: { 'POST /api/login': { ok: false, status: 502, json: async () => { throw new SyntaxError('html'); } } } });
    await click($('login-button'));
    await submit($('login-form'));
    expect($('login-error').textContent).toBe('/api/login returned 502');
  });

  it('registers with a security question', async () => {
    await boot({ routes: { 'POST /api/register': { username: 'pilot' },
      ...EMPTY_ACCOUNT } });
    await click($('login-button'));
    $('login-username').value = 'pilot';
    $('login-password').value = 'longpassword';
    const question = $('login-question').options[1].value;
    $('login-question').value = question;
    $('login-answer').value = 'Rex';
    await click($('register'));
    expect(posted('/api/register')[0].body).toEqual({ username: 'pilot', password: 'longpassword', question,
      answer: 'Rex' });
    expect($('login-answer').value).toBe('');
  });

  it('logs out', async () => {
    await boot({ routes: { 'GET /api/account': { username: 'pilot' }, 'POST /api/logout': { username: null },
      ...EMPTY_ACCOUNT } });
    expect($('account-name').textContent).toBe('pilot');
    await click($('logout-button'));
    expect($('account-name').hidden).toBe(true);
    expect($('login-button').hidden).toBe(false);
  });

  it('shows the saves and achievements the account brings', async () => {
    await boot({
      stored: { [`${SAVE_PREFIX}Mine`]: save('Mine', 'b') },
      routes: { 'GET /api/account': { username: 'pilot' },
        'POST /api/sync': { saves: { Hastur: save('Hastur', 'c') }, deleted: [], record: record(['goo_manager']) } },
    });
    expect(posted('/api/sync')[0].body).toEqual({ saves: { Mine: save('Mine', 'b') }, deleted: [], record: null });
    await click($('load-game'));
    expect([...document.querySelectorAll('.save-row .menu-button')].map((b) => b.textContent)).toEqual(['Hastur', 'Mine']);
    await click($('footer-achievements'));
    const earned = [...document.querySelectorAll('[data-achievement].earned')].map((item) => item.dataset.achievement);
    expect(earned).toEqual(['goo_manager']);
  });

  it('deleting a save while logged in tells the account', async () => {
    await boot({ stored: { [`${SAVE_PREFIX}Dagon`]: save() },
      routes: { 'GET /api/account': { username: 'pilot' },
        'POST /api/sync': (body) => ({ saves: {}, deleted: body.deleted, record: record() }) } });
    await click($('load-game'));
    await click(document.querySelector('.delete-button'));
    await click($('confirm-yes'));
    expect(posted('/api/sync').at(-1).body.deleted).toEqual(['a'.repeat(16)]);
  });

  it('resets a password in two steps', async () => {
    await boot({ routes: { 'POST /api/reset-question': { question: 'Pet?' }, 'POST /api/reset-password': { reset: true } } });
    await click($('login-button'));
    $('login-username').value = 'pilot';
    await click($('forgot-password'));
    expect($('reset-username').value).toBe('pilot');
    expect([$('reset-answer').hidden, $('reset-password-rule').hidden]).toEqual([true, true]);
    await submit($('reset-form'));
    expect($('reset-question').textContent).toBe('Pet?');
    expect([$('reset-answer').hidden, $('reset-username').readOnly, $('reset-submit').textContent]).toEqual(
      [false, true, 'Reset Password']);
    expect($('reset-password-rule').hidden).toBe(false);
    $('reset-answer').value = 'Rex';
    $('reset-password').value = 'newpassword';
    await submit($('reset-form'));
    expect(posted('/api/reset-password')[0].body).toEqual({ username: 'pilot', answer: 'Rex', password: 'newpassword' });
    expect(shown()).toEqual(['login']);
    expect($('login-error').textContent).toBe('Password changed. Log in with your new password.');
  });

  it('says when a reset cannot go ahead, and goes back', async () => {
    await boot({ routes: { 'POST /api/reset-question': reply(400, { error: 'There is no account with that username.' }) } });
    await click($('forgot-password'));
    await submit($('reset-form'));
    expect($('reset-error').textContent).toBe('There is no account with that username.');
    await click($('reset-back'));
    expect(shown()).toEqual(['login']);
  });

  it('offers the portfolio login under the name the portfolio knows', async () => {
    await boot({ portfolio: true, routes: { 'GET http://portfolio.test/sso/me': { username: 'Gambler' } } });
    expect($('portfolio-button').hidden).toBe(false);
    expect($('portfolio-button').textContent).toBe('Log In as Gambler');
    const browser = { href: '' };
    vi.stubGlobal('location', browser);
    await click($('portfolio-button'));
    expect(browser.href).toBe('/sso/login');
  });

  it.each([
    ['logged out of the portfolio', () => reply(401, {})],
    ['without a name', () => ({ username: null })],
    ['unreachable', () => { throw new TypeError('offline'); }],
  ])('keeps the plain portfolio button when the portfolio is %s', async (_, answer) => {
    await boot({ portfolio: true, routes: { 'GET http://portfolio.test/sso/me': answer } });
    expect($('portfolio-button').textContent).toBe('Log In with Portfolio Account');
  });

  it('links a first portfolio login to an account, or makes one, or cancels', async () => {
    let tries = 0;
    const pending = { 'GET /api/account': { username: null, portfolio_pending: { username: 'Gambler' } },
      ...EMPTY_ACCOUNT };
    await boot({ portfolio: true, routes: { ...pending, 'POST /api/portfolio/link': () => {
      tries += 1;
      return tries === 1 ? reply(400, { error: 'Wrong username or password.' }) : { username: 'pilot' };
    } } });
    expect(shown()).toEqual(['account-link']);
    expect($('account-link-name').textContent).toBe('Gambler');
    expect($('account-link-username').value).toBe('Gambler');
    $('account-link-password').value = 'wrong';
    await submit($('account-link-form'));
    expect($('account-link-error').textContent).toBe('Wrong username or password.');
    await submit($('account-link-form'));
    expect($('account-name').textContent).toBe('pilot');

    await boot({ portfolio: true, routes: { ...pending, 'POST /api/portfolio/new': { username: 'Gambler' } } });
    await click($('account-link-new'));
    expect($('account-name').textContent).toBe('Gambler');

    await boot({ portfolio: true, routes: { ...pending, 'POST /api/logout': reply(500, {}) } });
    await click($('account-link-cancel'));
    expect(shown()).toEqual(['main-menu']);
  });

  it('asks a first portfolio login without a name to link or make an account too', async () => {
    await boot({ portfolio: true, routes: { 'GET /api/account': { username: null, portfolio_pending: { username: '' } } } });
    expect(shown()).toEqual(['account-link']);
    expect($('account-link-name').textContent).toBe('');
  });

  it('shows why a portfolio login was refused, then drops it from the address', async () => {
    history.replaceState(null, '', '/?login_error=Your+portfolio+login+expired.+Try+again.');
    await boot({ portfolio: true });
    expect($('menu-error').textContent).toBe('Your portfolio login expired. Try again.');
    expect(location.search).toBe('');
  });

  it('returns to the ending screen, not the board, when a login is abandoned there', async () => {
    await boot({ routes: { ...NEW_GAME, 'POST /api/play': played({ ending: true, upgrades: [] }) } });
    await startNewGame();
    expect(shown()).toEqual(['ending']);
    await click($('login-button'));
    await click($('login-back'));
    expect(shown()).toEqual(['ending']);
  });

  it("stops a game on another account's world when someone else logs in", async () => {
    await boot({
      stored: { [`${SAVE_PREFIX}Dagon`]: save(), [OWNERS_KEY]: { Dagon: 'alice' } },
      routes: { 'POST /api/play': played(), 'POST /api/login': { username: 'bob' }, ...EMPTY_ACCOUNT },
    });
    await click($('load-game'));
    await click(document.querySelector('.save-row .menu-button'));
    await click($('login-button'));
    await submit($('login-form'));
    expect(shown()).toEqual(['main-menu']);
    const ticks = posted('/api/play').length;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(posted('/api/play')).toHaveLength(ticks);
    expect(localStorage.getItem(`${SAVE_PREFIX}Dagon`)).toBeNull();
  });

  it("goes on from the account's copy of the world being played after a login", async () => {
    const further = { ...save(), signature: 'further along' };
    await boot({ routes: { ...NEW_GAME, 'POST /api/login': { username: 'pilot' },
      'POST /api/sync': { ...emptyAccount(), saves: { Dagon: further } } } });
    await startNewGame();
    await click($('login-button'));
    await submit($('login-form'));
    expect(shown()).toEqual(['game']);
    expect(posted('/api/play').at(-1).body.save).toEqual(further);
  });

  it('keeps a game going through a login when the browser keeps nothing', async () => {
    blockStorage();
    await boot({ routes: { ...NEW_GAME, 'POST /api/login': { username: 'pilot' }, ...EMPTY_ACCOUNT } });
    await startNewGame();
    await click($('login-button'));
    await submit($('login-form'));
    expect(shown()).toEqual(['game']);
    expect(posted('/api/play').at(-1).body.save).toEqual(save());
  });

  it('notes when the account check fails', async () => {
    await boot({ routes: { 'GET /api/account': reply(500, {}) } });
    expect(console.error).toHaveBeenCalled();
    expect($('account-name').hidden).toBe(true);
  });
});

describe('the game', () => {
  async function play(routes = {}, stored = {}) {
    await boot({ routes: { ...NEW_GAME, ...routes }, stored });
    await startNewGame();
  }

  it('is drawn in these tests from the fields the server sends', () => {
    const fields = (value) => Object.keys(value).sort();
    expect(fields(view())).toEqual(fields(VIEW));
    expect(fields(resource('cultists'))).toEqual(fields(VIEW.resources[0]));
    expect(fields(upgrade('cultists_speed_2x', 'speed', 'cultists', 50))).toEqual(fields(VIEW.upgrades[0]));
  });

  it('sends clicks with the save and draws the resources', async () => {
    await play({ 'POST /api/play': played({ resources: [
      resource('cultists', { unlocked: true, rate: 1500, has_manager: true, processing: true }),
      resource('tomes', { unlocked: true, can_hire: true, manager_cost: 60 }),
      resource('relics', { unlocked: true, manager_cost: 900 }),
      resource('rites', { can_unlock: true, unlock_cost: 2000 }),
      resource('stars', { unlock_cost: 5000 }),
    ] }) });
    const row = (key) => document.querySelector(`[data-action="resource"][data-target="${key}"]`).closest('.resource-row');
    expect(row('cultists').querySelector('.resource').className).toBe('resource unlocked');
    expect(row('cultists').querySelector('.resource-detail').textContent).toBe('1,500 Sanity');
    expect(row('cultists').querySelector('.manager').className).toBe('manager hired');
    expect(row('cultists').querySelector('.manager-cost').textContent).toBe('Hired');
    expect(row('tomes').querySelector('.manager').className).toBe('manager affordable');
    expect(row('relics').querySelector('.manager').className).toBe('manager unaffordable');
    expect(row('rites').querySelector('.resource').className).toBe('resource locked affordable');
    expect(row('stars').querySelector('.resource-detail').textContent).toBe('Unlock: 5,000');
    expect(row('stars').querySelector('.manager').hidden).toBe(true);

    const button = row('tomes').querySelector('.manager');
    button.click();
    expect(button.dataset.pressed).toBe('');
    await flush();
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'manager', target: 'tomes' }]);
    expect(button.dataset.pressed).toBeUndefined();
  });

  it('keeps sending updates four times a second, but not while the page is hidden', async () => {
    await play();
    const before = posted('/api/play').length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted('/api/play').length).toBe(before + 4);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted('/api/play').length).toBe(before + 4);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(posted('/api/play').length).toBe(before + 5);
  });

  it('asks the account to back up every 30 seconds while logged in', async () => {
    await play({ 'GET /api/account': { username: 'pilot' },
      ...EMPTY_ACCOUNT });
    expect(posted('/api/play').at(-1).body.backup).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(posted('/api/play').some((call) => call.body.backup)).toBe(true);
  });

  it('animates the progress bars only when a cycle changes', async () => {
    const bars = [
      resource('cultists', { unlocked: true, processing: true, progress: 0.5, cycle_seconds: 2 }),
      resource('tomes', { unlocked: true, processing: true, has_manager: true, solid_bar: true }),
      resource('relics', { unlocked: true }),
    ];
    let current = played({ resources: bars });
    await play({ 'POST /api/play': () => current });
    const fill = (key) => document.querySelector(`[data-target="${key}"] .progress-fill`);
    expect(fill('cultists').style.animation).toBe('fill-bar 2s linear -1s 1 forwards');
    expect(fill('tomes').style.transform).toBe('scaleX(1)');
    expect(fill('relics').style.transform).toBe('scaleX(0)');

    fill('cultists').style.animation = 'kept';
    current = played({ resources: [{ ...bars[0], progress: 0.7 }, bars[1], bars[2]] });
    await vi.advanceTimersByTimeAsync(250);
    expect(fill('cultists').style.animation).toBe('kept');
    current = played({ resources: [{ ...bars[0], progress: 0.1 }, bars[1], bars[2]] });
    await vi.advanceTimersByTimeAsync(250);
    expect(fill('cultists').style.animation).toBe('fill-bar 2s linear -0.2s 1 forwards');
    current = played({ resources: [{ ...bars[0], has_manager: true, progress: 0 }, bars[1], bars[2]] });
    await vi.advanceTimersByTimeAsync(250);
    expect(fill('cultists').style.animation).toBe('fill-bar 2s linear 0s infinite forwards');
  });

  it('filters the upgrades by type and resource', async () => {
    let current = played({ upgrades: [upgrade('cultists_speed_2x', 'speed', 'cultists', 50, true),
      upgrade('tomes_prod_2x', 'production', 'tomes', 180)],
    resources: [resource('cultists', { unlocked: true }), resource('tomes', { unlocked: true })] });
    await play({ 'POST /api/play': () => current });
    const names = () => [...document.querySelectorAll('.upgrade-button .upgrade-name')].map((n) => n.textContent);
    expect(names()).toEqual(['cultists_speed_2x', 'tomes_prod_2x']);
    expect(document.querySelector('.upgrade-button').className).toBe('upgrade-button affordable');
    expect([...$('resource-filter').options].map((o) => o.value)).toEqual(['', 'cultists', 'tomes']);

    choose('type-filter', 'production');
    expect(names()).toEqual(['tomes_prod_2x']);
    expect($('speed-upgrades').hidden).toBe(true);
    choose('resource-filter', 'cultists');
    expect(names()).toEqual([]);
    expect($('no-upgrades').hidden).toBe(false);
    choose('type-filter', '');
    const kept = document.querySelector('.upgrade-button');
    current = played({ upgrades: current.view.upgrades, resources: [resource('cultists', { unlocked: true })] });
    await vi.advanceTimersByTimeAsync(250);
    expect($('resource-filter').value).toBe('cultists');
    expect(document.querySelector('.upgrade-button')).toBe(kept);
    choose('resource-filter', 'tomes');
    current = played({ upgrades: current.view.upgrades, resources: [resource('cultists', { unlocked: true }),
      resource('stars', { unlocked: true })] });
    await vi.advanceTimersByTimeAsync(250);
    expect($('resource-filter').value).toBe('');
  });

  it('shows the ending, and the time once the world has been devoured', async () => {
    let current = played({ ending: true, worlds_devoured: 1200, devoured_time: '2h 00m 00s', upgrades: [] });
    await play({ 'POST /api/play': (body) => {
      if (body.actions.some((action) => action.type === 'endless')) {
        current = played({ endless: true, devoured_time: '2h 00m 00s', upgrades: [] });
      }
      return current;
    } });
    expect(shown()).toEqual(['ending']);
    expect([$('ending-time').textContent, $('ending-difficulty').textContent, $('ending-mode').textContent,
      $('ending-worlds').textContent]).toEqual(['2h 00m 00s', 'Quick and Easy', 'Idle Mode', '1,200']);
    await click($('endless'));
    expect(shown()).toEqual(['game']);
    expect($('devoured-label').textContent).toBe('World devoured in 2h 00m 00s');
    expect($('devoured-label').hidden).toBe(false);
  });

  it('begins a new world or deletes the devoured one', async () => {
    await play({ 'POST /api/play': played({ ending: true, upgrades: [] }) });
    await click($('new-world'));
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'reset', target: '' }]);
    await click($('delete-world'));
    await click($('confirm-yes'));
    expect(shown()).toEqual(['main-menu']);
    expect(document.title).toBe('Dead But Dreaming');
    expect(localStorage.getItem(`${SAVE_PREFIX}Dagon`)).toBeNull();
  });

  it('pops up new achievements and marks them on the open list', async () => {
    let current = played();
    await play({ 'POST /api/play': () => current });
    await click($('footer-achievements'));
    expect($('achievements-back').textContent).toBe('Back to Game');
    current = played({}, { new_achievements: [{ id: 'cult_leader', name: 'The First Disciple' }], record: record(['cult_leader']) });
    await vi.advanceTimersByTimeAsync(250);
    current = played({}, { record: record(['cult_leader']) });
    expect(document.querySelector('[data-achievement="cult_leader"]').className).toContain('earned');
    expect(document.querySelector('.toast-name').textContent).toBe('The First Disciple');
    await click($('achievements-back'));
    expect(shown()).toEqual(['game']);
    current = played({}, { new_achievements: [{ id: 'goo_manager', name: 'Whispers' }] });
    await vi.advanceTimersByTimeAsync(250);
    current = played();
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
    await click(document.querySelector('.toast-close'));
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(document.querySelectorAll('.toast')).toHaveLength(0);
  });

  it('throttles taps and jumps the bar when a tap lands in Clicker Mode', async () => {
    let progress = 0.3;
    const working = () => played({ clicker: true, resources: [
      resource('cultists', { unlocked: true, processing: true, progress, cycle_seconds: 2 }), resource('tomes')] });
    await play({ 'POST /api/play': working });
    const button = document.querySelector('[data-action="resource"][data-target="cultists"]');
    const fill = button.querySelector('.progress-fill');
    expect(fill.style.animation).toContain('-0.6s');
    progress = 0.35;
    await vi.advanceTimersByTimeAsync(250);
    expect(fill.style.animation).toContain('-0.6s');
    button.click();
    button.click();
    await flush();
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'resource', target: 'cultists' }]);
    expect(fill.style.animation).toContain('-0.7s');
    await vi.advanceTimersByTimeAsync(80);
    button.click();
    await flush();
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'resource', target: 'cultists' }]);
  });

  it("leaves another tab's newer record alone unless this tick changed it", async () => {
    const newer = { ...record(['goo_manager']), signature: 'newer' };
    let answer = (body) => body.record;
    await play({ 'POST /api/play': (body) => {
      localStorage.setItem(RECORD_KEY, JSON.stringify(newer));
      return played({}, { record: answer(body) });
    } }, { [RECORD_KEY]: { ...record(), signature: 'older' } });
    expect(posted('/api/play').at(-1).body.record.signature).toBe('older');
    expect(stored(RECORD_KEY)).toEqual(newer);
    answer = () => ({ ...record(['cult_leader']), signature: 'changed' });
    await vi.advanceTimersByTimeAsync(250);
    expect(stored(RECORD_KEY).signature).toBe('changed');
  });

  it('resends clicks after a dropped or stalled connection', async () => {
    let failure = null;
    await play({ 'POST /api/play': () => {
      if (failure) {
        const error = failure;
        failure = null;
        throw error;
      }
      return played();
    } });
    const button = document.querySelector('[data-action="resource"]');
    failure = new TypeError('offline');
    button.click();
    await flush();
    expect(button.dataset.pressed).toBe('');
    await vi.advanceTimersByTimeAsync(250);
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'resource', target: 'cultists' }]);
    expect(button.dataset.pressed).toBeUndefined();

    failure = Object.assign(new Error('slow'), { name: 'TimeoutError' });
    button.click();
    await flush();
    const [stalled, resent] = posted('/api/play').slice(-2);
    expect(stalled.body.actions).toEqual(resent.body.actions);
  });

  it.each([502, 503, 504])('resends clicks while a restarting server answers %i', async (status) => {
    let failing = false;
    await play({ 'POST /api/play': () => {
      if (!failing) {
        return played();
      }
      failing = false;
      return { ok: false, status, json: async () => { throw new SyntaxError('html'); } };
    } });
    const button = document.querySelector('[data-action="resource"]');
    failing = true;
    button.click();
    await flush();
    expect(shown()).toEqual(['game']);
    expect($('menu-error').textContent).toBe('');
    expect(button.dataset.pressed).toBe('');
    await vi.advanceTimersByTimeAsync(250);
    expect(posted('/api/play').at(-1).body.actions).toEqual([{ type: 'resource', target: 'cultists' }]);
    expect(button.dataset.pressed).toBeUndefined();
  });

  it('stops the game when the server refuses the save', async () => {
    await play({ 'POST /api/play': reply(400, { error: "This save was changed outside the game, so it can't be loaded." }) });
    expect(shown()).toEqual(['main-menu']);
    expect($('menu-error').textContent).toBe("This save was changed outside the game, so it can't be loaded.");
  });

  it('ignores an update that comes back after the game was stopped', async () => {
    let answer;
    await play({ 'POST /api/play': () => new Promise((resolve) => { answer = resolve; }) });
    await click($('footer-achievements'));
    answer(played({ ending: true, upgrades: [] }));
    await flush();
    $('delete-world').click();
    let late;
    server.routes['POST /api/play'] = () => new Promise((resolve) => { late = resolve; });
    await vi.advanceTimersByTimeAsync(250);
    await click($('confirm-yes'));
    late(played({ sanity: 999 }));
    await flush();
    expect(shown()).toEqual(['main-menu']);
    expect(localStorage.getItem(`${SAVE_PREFIX}Dagon`)).toBeNull();
  });

  it('ignores an error that comes back after the game was stopped', async () => {
    await play({ 'POST /api/play': played({ ending: true, upgrades: [] }) });
    let late;
    server.routes['POST /api/play'] = () => new Promise((resolve) => { late = resolve; });
    await vi.advanceTimersByTimeAsync(250);
    $('delete-world').click();
    await click($('confirm-yes'));
    late(reply(500, { error: 'Something broke' }));
    await flush();
    expect($('menu-error').textContent).toBe('');
  });

  it('sends a click made while an update is on its way with the next one', async () => {
    await play();
    document.querySelector('[data-action="resource"]').click();
    document.querySelector('[data-action="manager"]').click();
    await flush();
    const [first, second] = posted('/api/play').slice(-2);
    expect(first.body.actions).toEqual([{ type: 'resource', target: 'cultists' }]);
    expect(second.body.actions).toEqual([{ type: 'manager', target: 'cultists' }]);
  });

  it('clears the board when a game stops', async () => {
    await play();
    expect(document.querySelectorAll('#game [data-action]')).not.toHaveLength(0);
    await click($('main-menu-button'));
    expect(document.querySelectorAll('#game [data-action]')).toHaveLength(0);
  });

  it('runs one timer however often a game is started', async () => {
    const waiting = [];
    await boot({ routes: { ...NEW_GAME, 'POST /api/new-game': () => new Promise((resolve) => { waiting.push(resolve); }) } });
    await click($('new-game'));
    $('name-input').value = 'Dagon';
    $('name-form').requestSubmit();
    $('name-form').requestSubmit();
    await flush();
    expect(waiting).toHaveLength(2);
    for (const answer of waiting) {
      answer({ save: save() });
    }
    await flush();
    expect(shown()).toEqual(['game']);
    await click($('main-menu-button'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the game with a message when an update can't be drawn", async () => {
    let current = played();
    await play({ 'POST /api/play': () => current });
    current = played({ resources: null });
    await vi.advanceTimersByTimeAsync(250);
    expect(shown()).toEqual(['main-menu']);
    expect($('menu-error').textContent).not.toBe('');
    const ticks = posted('/api/play').length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted('/api/play')).toHaveLength(ticks);
  });

  it('does nothing when the upgrade filters change before a game is drawn', async () => {
    await boot();
    choose('type-filter', 'speed');
    expect(document.querySelectorAll('.upgrade-button')).toHaveLength(0);
  });

  it('hands the final save to the account as the page closes', async () => {
    const beacon = vi.fn();
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    await play();
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon).not.toHaveBeenCalled();
    localStorage.clear();
    await boot({ routes: { 'GET /api/account': { username: 'pilot' }, ...NEW_GAME, ...EMPTY_ACCOUNT } });
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon).not.toHaveBeenCalled();
    await startNewGame();
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon).toHaveBeenCalledOnce();
    expect(beacon.mock.calls[0][0]).toBe('/api/sync');
    delete navigator.sendBeacon;
  });

  it('shows account statistics while logged in', async () => {
    await boot();
    expect($('show-stats').hidden).toBe(true);
    let stats = { rows: [], total: { sanity: 0, worlds: 0 } };
    await boot({ routes: { 'GET /api/account': { username: 'pilot' }, 'GET /api/stats': () => stats,
      ...EMPTY_ACCOUNT } });
    expect($('show-stats').hidden).toBe(false);
    await click($('show-stats'));
    expect(shown()).toEqual(['stats']);
    expect($('no-stats').hidden).toBe(false);
    expect($('stats-table').hidden).toBe(true);
    await click(document.querySelector('#stats .back'));
    stats = { rows: [{ difficulty: 'Quick and Easy', sanity: 151189823, worlds: 2 }], total: { sanity: 151189823, worlds: 2 } };
    await click($('show-stats'));
    expect($('no-stats').hidden).toBe(true);
    expect([...$('stats-rows').querySelectorAll('th, td')].map((cell) => cell.textContent))
      .toEqual(['Quick and Easy', '151,189,823', '2']);
    expect([$('stats-sanity').textContent, $('stats-worlds').textContent]).toEqual(['151,189,823', '2']);
    await click(document.querySelector('#stats .back'));
    stats = reply(500, { error: 'Something broke' });
    await click($('show-stats'));
    expect(shown()).toEqual(['main-menu']);
    expect($('menu-error').textContent).toBe('Something broke');
  });

  it("shows the new world's upgrade costs after a stopped game", async () => {
    let current = played({ resources: [resource('cultists', { unlocked: true }), resource('tomes', { unlocked: true })],
      upgrades: [upgrade('tomes_speed_2x', 'speed', 'tomes', 370)] });
    await play({ 'POST /api/play': () => current }, { [`${SAVE_PREFIX}Hastur`]: save('Hastur', 'b') });
    current = reply(500, { error: 'Something broke' });
    await vi.advanceTimersByTimeAsync(250);
    expect(shown()).toEqual(['main-menu']);
    current = played({ player_name: 'Hastur', resources: [resource('cultists', { unlocked: true }),
      resource('tomes', { unlocked: true })], upgrades: [upgrade('tomes_speed_2x', 'speed', 'tomes', 870)] });
    await click($('load-game'));
    await click([...document.querySelectorAll('.save-row .menu-button')].find((b) => b.textContent === 'Hastur'));
    expect(document.querySelector('.upgrade-button .number').textContent).toBe('870');
  });
});
