// Display only: the game itself runs in Python (webapp.py). This sends the save to the server with the
// player's clicks and shows what comes back; library.js keeps the save in this browser.
import {
    deleteSave, listSaves, readAchievements, readRecord, readSave, readStyle, sync, writeRecord, writeSave, writeStyle,
} from "./library.js";

const TICK_MS = 250;
const urls = document.body.dataset;
const $ = (id) => document.getElementById(id);

function confirmDelete(name, onDeleted) {
    askConfirm(`Delete ${name}? This can't be undone.`, () => {
        deleteSave(name);
        if (account) {
            syncAccount().catch(console.error);
        }
        onDeleted();
    });
}

async function request(url, body, timeoutMs = 0) {
    const options = body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    };
    if (timeoutMs) {
        options.signal = AbortSignal.timeout(timeoutMs);
    }
    const response = await fetch(url, options);
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(data.error || `${url} returned ${response.status}`), { status: response.status });
    }
    return response.json();
}

function show(screen) {
    for (const section of document.querySelectorAll(".screen")) {
        section.hidden = section.id !== screen;
    }
    $("main-menu-button").hidden = screen === "main-menu";
}

function el(tag, className, text = "") {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

const formatNumber = (value) => value.toLocaleString("en-US");

function setText(node, text) {
    if (node.textContent !== text) {
        node.textContent = text;
    }
}

function setClass(node, className) {
    if (node.className !== className) {
        node.className = className;
    }
}

// Style

const stylePicker = $("style-picker");

function hasStyle(style) {
    return [...stylePicker.options].some((option) => option.value === style);
}

function applyStyle(style) {
    document.documentElement.dataset.style = style;
    stylePicker.value = style;
}

const savedStyle = readStyle();
if (savedStyle && hasStyle(savedStyle)) {
    applyStyle(savedStyle);
}
stylePicker.addEventListener("change", () => {
    applyStyle(stylePicker.value);
    writeStyle(stylePicker.value);
});

// Menus

let onConfirm = null;

function askConfirm(message, onYes) {
    $("confirm-message").textContent = message;
    onConfirm = onYes;
    $("confirm").hidden = false;
}

function confirmName() {
    const name = $("name-input").value.trim();
    if (!name) {
        $("name-error").textContent = "Please enter a name";
    } else if (readSave(name)) {
        askConfirm("Save game already exists. Overwrite?", () => {
            newGame(name).catch(console.error);
        });
    } else {
        newGame(name).catch(console.error);
    }
}

async function newGame(name) {
    try {
        const data = await request(urls.newGameUrl, {
            name, difficulty: $("difficulty").value, mode: document.querySelector('input[name="mode"]:checked').value,
        });
        startGame(data.save);
    } catch (error) {
        show("name-entry");
        $("name-error").textContent = error.message;
    }
}

// One difficulty group at a time, or every group with none pressed; pressing a group again clears it.
let groupFilter = "";

function filterAchievements() {
    const state = $("state-filter").value;
    const mode = $("mode-filter").value;
    let shown = 0;
    for (const group of document.querySelectorAll(".achievement-group")) {
        const items = group.querySelectorAll(".achievement");
        let visible = 0;
        let earned = 0;
        for (const item of items) {
            const isEarned = item.classList.contains("earned");
            if (isEarned) {
                earned += 1;
            }
            const matches = (!groupFilter || groupFilter === group.dataset.group)
                && (!state || (state === "earned") === isEarned)
                && (!mode || !item.dataset.mode || item.dataset.mode === mode);
            item.hidden = !matches;
            if (matches) {
                visible += 1;
            }
        }
        setText(group.querySelector(".group-count"), `${earned} / ${items.length}`);
        group.hidden = visible === 0;
        shown += visible;
    }
    $("no-achievements").hidden = shown > 0;
}

function markEarnedAchievements() {
    const earned = new Set(readAchievements());
    for (const item of document.querySelectorAll("[data-achievement]")) {
        item.classList.toggle("earned", earned.has(item.dataset.achievement));
    }
    filterAchievements();
}

for (const button of document.querySelectorAll(".filter-button")) {
    button.addEventListener("click", () => {
        groupFilter = groupFilter === button.dataset.group ? "" : button.dataset.group;
        for (const other of document.querySelectorAll(".filter-button")) {
            other.setAttribute("aria-pressed", String(other.dataset.group === groupFilter));
        }
        filterAchievements();
    });
}
for (const id of ["state-filter", "mode-filter"]) {
    $(id).addEventListener("change", filterAchievements);
}

function showAchievements() {
    markEarnedAchievements();
    $("achievements-back").textContent = save ? "Back to Game" : "Back to Menu";
    show("achievements");
}

function showToast(achievement) {
    const toast = el("div", "toast");
    const close = el("button", "toast-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    toast.append(close, el("span", "medal"), el("span", "toast-title", "Achievement unlocked"),
        el("span", "toast-name", achievement.name));
    $("toasts").append(toast);
    const timeout = setTimeout(() => toast.remove(), 5000);
    close.addEventListener("click", () => {
        clearTimeout(timeout);
        toast.remove();
    });
}

function showLoadList() {
    const names = listSaves();
    $("no-saves").hidden = names.length > 0;
    $("saves").replaceChildren(...names.map((name) => {
        const row = el("div", "save-row");
        const load = el("button", "menu-button", name);
        const remove = el("button", "delete-button", "Delete");
        load.type = remove.type = "button";
        load.addEventListener("click", () => {
            const loaded = readSave(name);
            if (loaded) {
                startGame(loaded);
            } else {
                show("main-menu");
                $("menu-error").textContent = `${name} can't be read. Delete it from Load Game.`;
            }
        });
        remove.addEventListener("click", () => confirmDelete(name, showLoadList));
        row.append(load, remove);
        return row;
    }));
    show("load-list");
}

$("new-game").addEventListener("click", () => {
    $("name-input").value = "";
    $("name-error").textContent = "";
    show("name-entry");
    $("name-input").focus();
});
$("load-game").addEventListener("click", showLoadList);
$("show-achievements").addEventListener("click", showAchievements);

async function showStats() {
    try {
        const data = await request(urls.statsUrl);
        $("stats-rows").replaceChildren(...data.rows.map((row) => {
            const tr = el("tr", "");
            tr.append(el("th", "", row.difficulty), el("td", "number", formatNumber(row.sanity)),
                el("td", "number", formatNumber(row.worlds)));
            return tr;
        }));
        setText($("stats-sanity"), formatNumber(data.total.sanity));
        setText($("stats-worlds"), formatNumber(data.total.worlds));
        $("no-stats").hidden = data.rows.length > 0;
        $("stats-table").hidden = data.rows.length === 0;
        show("stats");
    } catch (error) {
        $("menu-error").textContent = error.message;
    }
}

async function suggestName() {
    try {
        $("name-input").value = (await request(urls.randomNameUrl)).name;
    } catch (error) {
        $("name-error").textContent = error.message;
    }
}

$("show-stats").addEventListener("click", () => {
    showStats().catch(console.error);
});
$("random-name").addEventListener("click", () => {
    suggestName().catch(console.error);
});
$("name-form").addEventListener("submit", (event) => {
    event.preventDefault();
    confirmName();
});
for (const button of document.querySelectorAll(".back")) {
    button.addEventListener("click", () => show("main-menu"));
}
$("footer-achievements").addEventListener("click", showAchievements);

const playScreen = () => (board.onEnding ? "ending" : "game");

function backToPlay() {
    show(save ? playScreen() : "main-menu");
}

$("achievements-back").addEventListener("click", backToPlay);

// Account: optional. Logging in merges this browser's progress with the account's, and while
// logged in the server also keeps every save in the account.

let account = null;

function setAccount(username) {
    account = username;
    $("account-name").textContent = username || "";
    $("account-name").hidden = !username;
    $("login-button").hidden = Boolean(username);
    $("portfolio-button").hidden = Boolean(username) || !urls.portfolioLoginUrl;
    $("logout-button").hidden = !username;
    $("show-stats").hidden = !username;
}

const syncAccount = () => sync(account, (body) => request(urls.syncUrl, body));

// A game being played waits for the sync, then goes on from the copy this browser holds afterwards, which is the
// account's when that one is further along. A world the sync took from this browser isn't played on.
async function finishLogin(data) {
    const playing = save;
    stopGame();
    setAccount(data.username);
    const forgotten = await syncAccount();
    if (playing && !forgotten.has(playing.player_name)) {
        startGame(readSave(playing.player_name) ?? playing);
    } else {
        show("main-menu");
    }
}

async function submitLogin(url, extra = {}) {
    $("login-error").textContent = "";
    try {
        const data = await request(url, {
            username: $("login-username").value, password: $("login-password").value, ...extra,
        });
        $("login-password").value = "";
        $("login-answer").value = "";
        await finishLogin(data);
    } catch (error) {
        $("login-error").textContent = error.message;
    }
}

// The first portfolio login here: link an account the player already has, or make a new one.
function showAccountLink(name) {
    $("account-link-name").textContent = name;
    $("account-link-username").value = name;
    $("account-link-error").textContent = "";
    show("account-link");
    $("account-link-password").focus();
}

async function chooseLinkedAccount(url, body) {
    $("account-link-error").textContent = "";
    try {
        const data = await request(url, body);
        $("account-link-password").value = "";
        await finishLogin(data);
    } catch (error) {
        $("account-link-error").textContent = error.message;
    }
}

async function cancelAccountLink() {
    await request(urls.logoutUrl, {}).catch(console.error);
    show("main-menu");
}

$("account-link-form").addEventListener("submit", (event) => {
    event.preventDefault();
    chooseLinkedAccount(urls.portfolioLinkUrl, {
        username: $("account-link-username").value, password: $("account-link-password").value,
    }).catch(console.error);
});
$("account-link-new").addEventListener("click", () => {
    chooseLinkedAccount(urls.portfolioNewUrl, {}).catch(console.error);
});
$("account-link-cancel").addEventListener("click", () => {
    cancelAccountLink().catch(console.error);
});

// Names the portfolio account this browser is logged in to, when the portfolio says who that is.
if (urls.portfolioUrl) {
    fetch(`${urls.portfolioUrl}/sso/me`, { credentials: "include", signal: AbortSignal.timeout(5000) })
        .then((response) => (response.ok ? response.json() : {}))
        .then((data) => {
            if (data.username) {
                $("portfolio-button").textContent = `Log In as ${data.username}`;
            }
        })
        .catch(() => {});
}

// Reset takes two steps: the username brings up its security question, then the answer and a new
// password change it.
function showResetStep(question) {
    $("reset-question").textContent = question || "";
    for (const id of ["reset-question", "reset-answer", "reset-password", "reset-password-rule"]) {
        $(id).hidden = !question;
    }
    $("reset-username").readOnly = Boolean(question);
    $("reset-submit").textContent = question ? "Reset Password" : "Next";
}

async function submitReset() {
    $("reset-error").textContent = "";
    try {
        if ($("reset-answer").hidden) {
            const data = await request(urls.resetQuestionUrl, { username: $("reset-username").value });
            showResetStep(data.question);
            $("reset-answer").focus();
            return;
        }
        await request(urls.resetPasswordUrl, {
            username: $("reset-username").value, answer: $("reset-answer").value,
            password: $("reset-password").value,
        });
        $("reset-answer").value = "";
        $("reset-password").value = "";
        $("login-username").value = $("reset-username").value;
        $("login-error").textContent = "Password changed. Log in with your new password.";
        show("login");
    } catch (error) {
        $("reset-error").textContent = error.message;
    }
}

async function logOut() {
    await request(urls.logoutUrl, {}).catch(console.error);
    setAccount(null);
}

$("forgot-password").addEventListener("click", () => {
    $("reset-error").textContent = "";
    $("reset-username").value = $("login-username").value;
    showResetStep(null);
    show("reset");
    $("reset-username").focus();
});
$("reset-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitReset().catch(console.error);
});
$("reset-back").addEventListener("click", () => show("login"));

$("login-warning").hidden = location.protocol === "https:";
$("login-button").addEventListener("click", () => {
    $("login-error").textContent = "";
    show("login");
    $("login-username").focus();
});
$("portfolio-button").addEventListener("click", () => {
    location.href = urls.portfolioLoginUrl;
});
$("login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitLogin(urls.loginUrl).catch(console.error);
});
$("register").addEventListener("click", () => {
    submitLogin(urls.registerUrl, {
        question: $("login-question").value, answer: $("login-answer").value,
    }).catch(console.error);
});
$("login-back").addEventListener("click", backToPlay);
$("logout-button").addEventListener("click", () => {
    logOut().catch(console.error);
});
const loginError = new URLSearchParams(location.search).get("login_error");
if (loginError) {
    $("menu-error").textContent = loginError;
    history.replaceState(null, "", location.pathname);
}
request(urls.accountUrl)
    .then((data) => {
        setAccount(data.username);
        if (data.portfolio_pending) {
            showAccountLink(data.portfolio_pending.username);
        }
        return data.username ? syncAccount() : null;
    })
    .catch(console.error);
$("confirm-yes").addEventListener("click", () => {
    $("confirm").hidden = true;
    onConfirm();
});
$("confirm-no").addEventListener("click", () => {
    $("confirm").hidden = true;
});

// Game

let save = null;
let pending = [];
let busy = false;
let timer = null;
// Bumped when a game stops, so a request still in flight can't write over a deleted save
let session = 0;
const BACKUP_MS = 30_000;
// Updates normally take well under 100 ms; one still waiting after this is stuck, so it is retried.
const TICK_TIMEOUT_MS = 2000;
let lastBackup = 0;

// What is drawn for the game being played. A game that stops throws it away, so nothing of it is left for the next.
const newBoard = () => ({
    rows: null, lastView: null, upgradeKey: "", resourceOptions: "", upgradeButtons: {}, onEnding: false,
});
let board = newBoard();

// A tick deals with its own failures, so whoever starts one has nothing to wait for.
function startTick() {
    tick().catch(console.error);
}

// A clicked button stays marked as pressed until the request carrying that click comes back.
function act(type, target = "", button = null) {
    if (button) {
        button.dataset.pressed = "";
    }
    pending.push({ type, target, button });
    startTick();
}

function endGame(message) {
    stopGame();
    show("main-menu");
    $("menu-error").textContent = message;
}

// A stalled or dropped connection, or a gateway error while the server restarts, is not an answer from the game, so
// the clicks go out again. The server works from the save sent with each request, so resending can't apply them
// twice. Any other error is the server's answer, and the same save would only get it again.
function retryOrEnd(error, actions) {
    const timedOut = error.name === "TimeoutError";
    if (!timedOut && ![502, 503, 504].includes(error.status) && !(error instanceof TypeError)) {
        endGame(error.message);
        return;
    }
    pending = actions.concat(pending);
    if (timedOut) {
        startTick();
    }
}

function applyReply(data, record, actions) {
    save = data.save;
    writeSave(save);
    // Another tab may have written a newer record meanwhile, so a record this tick didn't change
    // isn't written back over it.
    if (!record || data.record.signature !== record.signature) {
        writeRecord(data.record);
    }
    render(data.view, new Set(actions.flatMap((action) => (action.type === "resource" ? [action.target] : []))));
    if (data.new_achievements.length) {
        if (!$("achievements").hidden) {
            markEarnedAchievements();
        }
        data.new_achievements.forEach(showToast);
    }
}

async function tick() {
    if (busy || !save || document.hidden) {
        return;
    }
    busy = true;
    const mySession = session;
    const actions = pending;
    pending = [];
    const backup = Boolean(account) && Date.now() - lastBackup >= BACKUP_MS;
    const record = readRecord();
    let data;
    try {
        data = await request(urls.playUrl, {
            save,
            actions: actions.map(({ type, target }) => ({ type, target })),
            record,
            backup,
        }, TICK_TIMEOUT_MS);
    } catch (error) {
        console.error(error);
        if (mySession === session) {
            busy = false;
            retryOrEnd(error, actions);
        }
        return;
    }
    if (mySession !== session) {
        return;
    }
    busy = false;
    if (backup) {
        lastBackup = Date.now();
    }
    for (const action of actions) {
        if (action.button) {
            delete action.button.dataset.pressed;
        }
    }
    try {
        applyReply(data, record, actions);
    } catch (error) {
        console.error(error);
        endGame(error.message);
        return;
    }
    if (pending.length) {
        startTick();
    }
}

function startGame(loaded) {
    stopGame();
    $("menu-error").textContent = "";
    save = loaded;
    lastBackup = Date.now();
    document.title = `Dead But Dreaming - ${save.player_name}`;
    const nameStyle = save.player_name.toLowerCase();
    applyStyle(hasStyle(nameStyle) ? nameStyle : "cthulhu");
    show("game");
    startTick();
    timer = setInterval(startTick, TICK_MS);
}

function stopGame() {
    clearInterval(timer);
    session += 1;
    save = null;
    pending = [];
    busy = false;
    board = newBoard();
    $("resources").replaceChildren();
    for (const items of document.querySelectorAll(".upgrade-items")) {
        items.replaceChildren();
    }
    document.title = "Dead But Dreaming";
}

$("main-menu-button").addEventListener("click", () => {
    if (save) {
        stopGame();
    }
    show("main-menu");
});
document.addEventListener("visibilitychange", startTick);
// sendBeacon is delivered even while the page is closing, so the account gets the final save.
window.addEventListener("pagehide", () => {
    if (!account || !save) {
        return;
    }
    const body = JSON.stringify({
        saves: { [save.player_name]: save }, record: readRecord(), reply: false,
    });
    navigator.sendBeacon(urls.syncUrl, new Blob([body], { type: "application/json" }));
});
// Taps on one resource closer together than this are dropped, which keeps a hammered button to about
// the server's cap of three taps per tick.
const TAP_MS = 80;
$("game").addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) {
        return;
    }
    if (button.dataset.action === "resource") {
        const row = board.rows[button.dataset.target];
        if (Date.now() - row.lastTap < TAP_MS) {
            return;
        }
        row.lastTap = Date.now();
    }
    act(button.dataset.action, button.dataset.target, button);
});
$("new-world").addEventListener("click", () => act("reset"));
$("endless").addEventListener("click", () => act("endless"));
$("delete-world").addEventListener("click", () => {
    confirmDelete(save.player_name, () => {
        stopGame();
        show("main-menu");
    });
});
for (const id of ["type-filter", "resource-filter"]) {
    $(id).addEventListener("change", () => {
        if (board.lastView) {
            renderUpgrades(board.lastView);
        }
    });
}

function buildRows(resources) {
    board.rows = {};
    $("resources").replaceChildren(...resources.map((resource) => {
        const row = el("div", "resource-row");
        const button = el("button", "resource");
        const detail = el("span", "resource-detail number");
        const fill = el("span", "progress-fill");
        const progress = el("span", "progress");
        const manager = el("button", "manager");
        const managerCost = el("span", "manager-cost number");
        button.type = manager.type = "button";
        button.dataset.action = "resource";
        manager.dataset.action = "manager";
        button.dataset.target = manager.dataset.target = resource.key;
        progress.append(fill);
        button.append(el("span", "resource-name", resource.name), detail, progress);
        manager.append(el("span", "", resource.manager_name), managerCost);
        row.append(button, manager);
        board.rows[resource.key] = { button, detail, fill, manager, managerCost, barKey: "", lastProgress: 0, lastTap: 0 };
        return row;
    }));
}

// The server only reports progress a few times a second, so a running bar is a CSS animation
// lasting one cycle, started at the reported progress. It restarts only when the cycle changes
// (a speed upgrade, a manager, or a new click) or a tap moved it, so it doesn't jump between updates.
function renderBar(row, resource, tapped) {
    let key = "idle";
    if (resource.unlocked && resource.processing) {
        key = resource.solid_bar ? "solid" : `run ${resource.cycle_seconds} ${resource.has_manager}`;
    }
    const clickedAgain = !resource.has_manager && resource.progress < row.lastProgress;
    row.lastProgress = resource.progress;
    if (key === row.barKey && !clickedAgain && !tapped) {
        return;
    }
    row.barKey = key;

    const fill = row.fill;
    fill.style.animation = "none";
    if (key === "idle" || key === "solid") {
        fill.style.transform = key === "solid" ? "scaleX(1)" : "scaleX(0)";
        return;
    }
    fill.style.transform = "";
    void fill.offsetWidth;
    const seconds = resource.cycle_seconds;
    const repeat = resource.has_manager ? "infinite" : "1";
    fill.style.animation = `fill-bar ${seconds}s linear ${-resource.progress * seconds}s ${repeat} forwards`;
}

function syncResourceFilter(resources) {
    const unlocked = resources.filter((resource) => resource.unlocked);
    const key = unlocked.map((resource) => resource.key).join(",");
    if (key === board.resourceOptions) {
        return;
    }
    board.resourceOptions = key;
    const select = $("resource-filter");
    const current = select.value;
    select.replaceChildren(
        new Option("All resources", ""),
        ...unlocked.map((resource) => new Option(resource.name, resource.key)),
    );
    select.value = unlocked.some((resource) => resource.key === current) ? current : "";
}

function upgradeItem(upgrade) {
    const button = el("button", "upgrade-button");
    const top = el("span", "upgrade-top");
    button.type = "button";
    button.dataset.action = "upgrade";
    button.dataset.target = upgrade.id;
    top.append(el("span", "upgrade-name", upgrade.name), el("span", "number", formatNumber(upgrade.cost)));
    button.append(top, el("span", "upgrade-detail", upgrade.description));
    board.upgradeButtons[upgrade.id] = button;
    return button;
}

function placeChildren(container, nodes) {
    const keep = new Set(nodes);
    for (const child of [...container.children]) {
        if (!keep.has(child)) {
            child.remove();
        }
    }
    nodes.forEach((node, index) => {
        if (container.children[index] !== node) {
            container.insertBefore(node, container.children[index] || null);
        }
    });
}

function renderUpgrades(view) {
    syncResourceFilter(view.resources);
    const type = $("type-filter").value;
    const resource = $("resource-filter").value;
    const shown = view.upgrades.filter((upgrade) =>
        (!type || upgrade.type === type) && (!resource || upgrade.resource === resource));

    // Buttons that stay on the list are kept, not rebuilt, so a click that is halfway done when a
    // purchase changes the list still lands.
    const key = [type, resource, ...shown.map((upgrade) => upgrade.id)].join(",");
    if (key !== board.upgradeKey) {
        board.upgradeKey = key;
        const shownIds = new Set(shown.map((upgrade) => upgrade.id));
        for (const id of Object.keys(board.upgradeButtons)) {
            if (!shownIds.has(id)) {
                delete board.upgradeButtons[id];
            }
        }
        for (const group of ["speed", "production"]) {
            const items = shown.filter((upgrade) => upgrade.type === group);
            const section = $(`${group}-upgrades`);
            section.hidden = items.length === 0;
            placeChildren(section.querySelector(".upgrade-items"),
                items.map((upgrade) => board.upgradeButtons[upgrade.id] || upgradeItem(upgrade)));
        }
        $("no-upgrades").hidden = shown.length > 0;
    }
    for (const upgrade of shown) {
        setClass(board.upgradeButtons[upgrade.id], `upgrade-button ${upgrade.affordable ? "affordable" : "unaffordable"}`);
    }
}

function render(view, tapped) {
    setText($("player-name"), `Great Old One: ${view.player_name}`);
    setText($("sanity"), formatNumber(view.sanity));
    setText($("difficulty-label"), `Difficulty: ${view.difficulty} in ${view.mode}`);
    setText($("dream-time"), `Time Since Dream Began: ${view.dream_time}`);
    setText($("worlds-devoured"), `Worlds Devoured: ${formatNumber(view.worlds_devoured)}`);
    $("devoured-label").hidden = !view.endless;
    if (view.endless) {
        setText($("devoured-label"), `World devoured in ${view.devoured_time}`);
    }

    if (view.ending !== board.onEnding) {
        board.onEnding = view.ending;
        show(playScreen());
    }
    if (view.ending) {
        setText($("ending-time"), view.devoured_time);
        setText($("ending-difficulty"), view.difficulty_name);
        setText($("ending-mode"), view.mode);
        setText($("ending-worlds"), formatNumber(view.worlds_devoured));
    }

    if (!board.rows) {
        buildRows(view.resources);
    }
    for (const resource of view.resources) {
        const row = board.rows[resource.key];
        if (resource.unlocked) {
            setClass(row.button, "resource unlocked");
            setText(row.detail, `${formatNumber(resource.rate)} Sanity`);
            row.manager.hidden = false;
            const managerState = resource.has_manager ? "hired" : resource.can_hire ? "affordable" : "unaffordable";
            setClass(row.manager, `manager ${managerState}`);
            setText(row.managerCost, resource.has_manager ? "Hired" : formatNumber(resource.manager_cost));
        } else {
            setClass(row.button, `resource locked ${resource.can_unlock ? "affordable" : "unaffordable"}`);
            setText(row.detail, `Unlock: ${formatNumber(resource.unlock_cost)}`);
            row.manager.hidden = true;
        }
        renderBar(row, resource, view.clicker && tapped.has(resource.key));
    }

    board.lastView = view;
    renderUpgrades(view);
}
