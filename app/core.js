// The shell of the workspace: sign-in, the menu, the header line, the one
// request helper and the small formatting helpers every screen uses. It knows
// the four screens by name only — each screen registers what opening it means
// (`onScreen`), so nothing here imports a screen.

import { dropPreview, forgetPreview, settlePreview } from "./boot-preview.js";
import { forgetReads, forgetScreens, getCacheEpoch, getCacheScope, invalidateReads, loadScreens, recallRead, rememberRead, setCacheScope } from "./cache.js";

let busyAction = "";

let busyMessage = "";

export let uiNotice = "";

export let authState = null;

let authMode = "login";

let profileTabId = null;

let heartbeatTimer = null;
const USER_IDLE_MS = 3 * 60 * 1000;
let lastUserActivity = Date.now();
let activityListening = false;

const views = [...document.querySelectorAll(".view")];

const navItems = [...document.querySelectorAll(".nav-item")];

/**
 * Українська множина: 1 контакт, 2 контакти, 5 контактів. Англійський оригінал
 * обходився одним "s", тут без трьох форм виходить безграмотно.
 */
export const uaPlural = (count, one, few, many) => {
  const number = Math.abs(Math.trunc(Number(count) || 0));
  const mod10 = number % 10;
  const mod100 = number % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
};

/**
 * Читання, яке сторінка позначила `stale: true` (власник 02.11: «всі сторінки
 * мають кешуватися щоб постійно не завантажуватися з нуля»): уперше за життя
 * вкладки воно одразу віддає збережену минулого разу відповідь (cache.js), а
 * справжнє читання йде фоном. Коли свіжа відповідь інша, сторінку, з якої
 * читали, відкривається знову — і те саме читання бере свіжу відповідь, уже
 * без мережі. Далі — звичайні читання: сторінка, на яку повертаються, і так
 * показує, що було, поки читає нове.
 */
const staleServed = new Set();
// path → { payload, at }: the fresh answer the reopened page takes.
const staleFresh = new Map();
// path → { promise, taken }: the background read behind a saved answer.
const staleFlights = new Map();
const STALE_FRESH_MS = 60_000;
let shownView = "";
let reopenTimer = null;
const reopenViews = new Set();

function reopenLater(view) {
  reopenViews.add(view);
  window.clearTimeout(reopenTimer);
  reopenTimer = window.setTimeout(() => {
    const views = [...reopenViews];
    reopenViews.clear();
    if (!views.includes(shownView)) return;
    // Екран з `fresh` бере свіжу відповідь і міняє лише нове; решта відкривається ще раз.
    for (const hooks of screenHooks.get(shownView) || []) (hooks.fresh || hooks.open)?.();
  }, 150);
}

async function staleRead(path, options) {
  const { stale, ...rest } = options;
  const fresh = staleFresh.get(path);
  staleFresh.delete(path);
  if (fresh && Date.now() - fresh.at < STALE_FRESH_MS) return fresh.payload;
  const flight = staleFlights.get(path);
  if (flight) {
    flight.taken = true;
    return flight.promise;
  }
  const saved = staleServed.has(path) ? undefined : recallRead(path);
  staleServed.add(path);
  if (saved === undefined) {
    const payload = await api(path, rest);
    rememberRead(path, payload);
    return payload;
  }
  const view = shownView;
  const entry = { taken: false, promise: api(path, rest) };
  staleFlights.set(path, entry);
  entry.promise.then((payload) => {
    staleFlights.delete(path);
    rememberRead(path, payload);
    if (entry.taken || JSON.stringify(payload) === JSON.stringify(saved)) return;
    staleFresh.set(path, { payload, at: Date.now() });
    reopenLater(view);
  }, () => staleFlights.delete(path));
  return saved;
}

const onlyOwnAccounts = () => {
  try { return globalThis.localStorage?.getItem("outbound.accounts.scope") === "mine"; } catch { return false; }
};

export async function api(path, options = {}) {
  if (options.stale) return staleRead(path, options);
  const requestEpoch = getCacheEpoch();
  const init = {
    ...options,
    headers: {
      "Content-Type": "application/json",
      // «Мої / Усі» акаунти LinkedIn для адміна (таск 6f6b200a, app/account-assign.js).
      ...(onlyOwnAccounts() ? { "x-accounts-scope": "mine" } : {}),
      ...(options.headers || {})
    }
  };
  // Проксі перед порталом відповідає 502/503/504 без JSON, поки портал перезапускається після деплою
  // (Марко 23.10, таск de89bd49: «Звіт команди» інколи відкривається з помилкою, після перезавантаження —
  // ні). Читання (GET) тоді тихо повторюється двічі — через 1,5 і 3 с; запис — ніколи, щоб нічого не задвоїти.
  const read = ["GET", "HEAD"].includes(String(options.method || "GET").toUpperCase());
  let response;
  let fromGateway = false;
  for (const wait of [1500, 3000, null]) {
    response = await fetch(path, init);
    fromGateway = [502, 503, 504].includes(response.status) && !String(response.headers?.get?.("content-type") || "").includes("application/json");
    if (!fromGateway || !read || wait === null) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  if (requestEpoch !== getCacheEpoch() && !path.startsWith("/api/auth/")) {
    const failure = new Error("Session changed");
    failure.name = "AbortError";
    throw failure;
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    if (requestEpoch !== getCacheEpoch() && !path.startsWith("/api/auth/")) {
      const failure = new Error("Session changed");
      failure.name = "AbortError";
      throw failure;
    }
    if (response.status === 401 && path !== "/api/auth/status" && !path.startsWith("/api/auth/")) {
      authState = { authenticated: false, bootstrapRequired: Boolean(body.bootstrapRequired) };
      showAuthGate();
    }
    const failure = new Error(body.error || (fromGateway
      ? "Портал щойно перезапускався й не встиг відповісти. Оновіть сторінку за хвилину."
      : `Request failed with ${response.status}`));
    failure.status = response.status;
    failure.payload = body;
    throw failure;
  }
  const payload = await response.json();
  if (requestEpoch !== getCacheEpoch() && !path.startsWith("/api/auth/")) {
    const failure = new Error("Session changed");
    failure.name = "AbortError";
    throw failure;
  }
  if (!["GET", "HEAD"].includes(String(options.method || "GET").toUpperCase()) && path !== "/api/account/heartbeat") {
    // A fresh answer read before this write is no longer fresh.
    staleFresh.clear();
    // Display snapshots stay (Павло 22.12): each is redrawn from a fresh read the moment its screen
    // opens, and throwing them away on every write left the next reload with an empty page.
    invalidateReads("", { retryPending: true });
  }
  return payload;
}

export function render() {
  renderTopbar();
  for (const list of screenHooks.values()) for (const hooks of list) hooks.render?.();
  renderSidebarUser();
  refreshIcons();
}

export function renderTopbar() {
  // Цей рядок під заголовком — місце для того, що зараз відбувається: прогрес
  // довгої дії або підсумок останньої. Коли не відбувається нічого, він зникає
  // замість того, щоб показувати лічильники, які й так видно на своїх екранах.
  const meta = document.getElementById("workspaceMeta");
  const line = busyMessage || uiNotice || "";
  meta.textContent = line;
  meta.hidden = !line;
}

export async function bootApplication() {
  // Усі файли на місці: перезапуск із index.html (bootGuard) більше не потрібен.
  globalThis.outboundStarted = true;
  try { window.sessionStorage.removeItem("outboundBootTries"); } catch { /* лише лічильник */ }
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  if (hash.get("type") === "recovery" && hash.get("access_token")) {
    authMode = "reset";
    window.sessionStorage.setItem("outboundRecoveryToken", hash.get("access_token"));
  }
  // The person this browser was last confirmed as walks straight in — the shell and the last screens
  // are drawn at once — while the server is asked beside it. Every read and write is still
  // authorised by the server itself; a «no» from it closes the workspace and forgets the snapshots.
  const known = authMode === "reset" ? null : recallSession();
  const checking = api("/api/auth/status");
  let entered = null;
  if (known) {
    setAuthState(known);
    entered = enterWorkspace({ confirmed: false });
  }
  const scope = getCacheScope();
  const fresh = await checking;
  // Still inside: a read of the first screen may have been refused and shown the sign-in meanwhile.
  const inside = Boolean(known) && getCacheScope() === scope;
  if (!fresh.authenticated) {
    if (fresh.bootstrapRequired) authMode = "bootstrap";
    authState = fresh;
    showAuthGate();
    return;
  }
  setAuthState(fresh);
  if (inside && getCacheScope() === scope) {
    rememberSession(fresh);
    renderSidebarUser();
    await entered;
    return;
  }
  await enterWorkspace();
}

// Who this browser was last confirmed as: a name and a role, never a token. Kept for half a day and
// forgotten with the sign-out.
const SESSION_KEY = "outbound:session:v1";
const SESSION_MS = 12 * 3_600_000;

function recallSession() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SESSION_KEY) || "null");
    return saved?.auth?.authenticated && Date.now() - saved.at < SESSION_MS ? saved.auth : null;
  } catch { return null; }
}

function rememberSession(auth) {
  try { window.localStorage.setItem(SESSION_KEY, JSON.stringify({ at: Date.now(), auth: { ...auth, team: [] } })); } catch { /* The next open just waits for the server. */ }
}

function forgetSession() {
  try { window.localStorage.removeItem(SESSION_KEY); } catch { /* Nothing to forget. */ }
  forgetPreview();
  dropPreview();
}

function showAuthGate() {
  // Whoever signs in next in this tab starts from their own answers, not from
  // the screens the last person left in memory.
  if (getCacheScope()) setCacheScope("");
  else forgetScreens();
  forgetReads();
  forgetSession();
  window.clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  document.getElementById("authGate").hidden = false;
  document.getElementById("appShell").hidden = true;
  renderAuthForm();
  refreshIcons();
}

async function enterWorkspace({ confirmed = true } = {}) {
  setAuthState(authState);
  if (confirmed) rememberSession(authState);
  document.getElementById("authGate").hidden = true;
  document.getElementById("appShell").hidden = false;
  // The screen first: it draws from memory at once and starts its own reads,
  // which need nothing from the state read. Waiting for it first was half a
  // second of empty page before the screen had even asked for its data.
  // A link to a screen wins over the tab somebody last left.
  const saved = linkedView() || rememberedView();
  // The last snapshots of this person's screens, so the first screen is drawn from them at once.
  const own = getCacheScope();
  await loadScreens();
  // The server said «no», or named somebody else, while the snapshots were being read.
  if (own !== getCacheScope()) return;
  // Перший вхід (Марко 20.10): адмін — на Головну (нагляд за командою), лідген — у
  // Вхідні (там його робота). Далі відкривається та вкладка, на якій людина була.
  setView(saved || (authState?.user?.role === "admin" ? "home" : "inbox"));
  render();
  settlePreview();
  startActivityHeartbeat();
  for (const hook of enterHooks) {
    try { hook(); } catch { /* a counter that cannot be read must not stop anybody entering */ }
  }
  void warmScreens();
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Екрани, яких на цьому комп'ютері ще не відкривали, читаються наперед, по одному, коли відкритий уже
 * намальовано (таск a4b0fdec): перше натискання в меню показує дані, а не «Завантажую». Прочитане раніше
 * не чіпаємо — воно й так з'явиться одразу. `warm` екрана дає адреси або власне читання.
 */
async function warmScreens() {
  const epoch = getCacheEpoch();
  await pause(2000);
  for (const [view, list] of [...screenHooks]) {
    for (const hooks of list) {
      if (!hooks.warm || view === shownView) continue;
      let wanted = [];
      try { wanted = hooks.warm() || []; } catch { continue; }
      for (const path of wanted) {
        if (epoch !== getCacheEpoch() || document.visibilityState === "hidden") return;
        if (staleServed.has(path) || recallRead(path) !== undefined) continue;
        try { rememberRead(path, await api(path)); } catch { /* екран прочитає сам, коли відкриють */ }
        await pause(100);
      }
    }
  }
}

/**
 * What to do the moment somebody is inside, whatever screen they land on. The
 * menu item with a counter on it cannot wait until its own screen is opened:
 * a seller who comes back on «Контакти» is exactly the one who needs to see
 * that a reply is waiting.
 */
const enterHooks = [];

export function onWorkspaceEnter(hook) {
  enterHooks.push(hook);
}

function renderAuthForm() {
  const bootstrap = authMode === "bootstrap";
  const recover = authMode === "recover";
  const reset = authMode === "reset";
  // Реєстрація просить те саме, що й створення власника, але дає інше: акаунт,
  // а не доступ. Пускає підтвердження в CRM, і форма каже це до того, як
  // людина натисне, а не після.
  const register = authMode === "register";
  const named = bootstrap || register;
  setText("authEyebrow", bootstrap ? "Створення власника робочого простору" : register ? "Новий акаунт" : recover || reset ? "Відновлення доступу" : "Захищений робочий простір");
  setText("authTitle", bootstrap ? "Налаштувати Outbound OS" : register ? "Реєстрація" : recover ? "Відновити пароль" : reset ? "Вибери новий пароль" : "Вхід");
  setText("authDescription", bootstrap
    ? "Створи перший адміністраторський акаунт для своєї команди. Потрібен токен запуску: його задають на сервері у змінній OUTBOUND_BOOTSTRAP_TOKEN."
    : register
      ? "Створи робочий акаунт. Вхід відкриється, коли акаунт підтвердять — якщо його вже підтверджено, ти зайдеш одразу."
      : recover ? "Запитаємо в Supabase захищене посилання для скидання пароля."
        : reset ? "Задай новий пароль для свого акаунта." : "Заходь робочим акаунтом компанії.");
  document.querySelector(".auth-name-field").hidden = !named;
  document.querySelector(".auth-email-field").hidden = reset;
  document.querySelector(".auth-password-field").hidden = recover;
  document.querySelector(".auth-confirm-field").hidden = !named && !reset;
  document.querySelector(".auth-token-field").hidden = !bootstrap;
  document.getElementById("authTokenInput").required = bootstrap;
  document.getElementById("authEmailInput").required = !reset;
  document.getElementById("authPasswordInput").required = !recover;
  document.getElementById("authConfirmInput").required = named || reset;
  document.getElementById("authNameInput").required = bootstrap;
  document.getElementById("authPasswordInput").autocomplete = named || reset ? "new-password" : "current-password";
  setText("authSubmitBtn", "");
  document.getElementById("authSubmitBtn").innerHTML = `<i data-lucide="${recover ? "mail" : reset ? "key-round" : bootstrap ? "shield-check" : register ? "user-plus" : "log-in"}"></i><span>${recover ? "Надіслати посилання" : reset ? "Зберегти новий пароль" : bootstrap ? "Створити робочий простір" : register ? "Створити акаунт" : "Увійти"}</span>`;
  const modeButton = document.getElementById("authModeBtn");
  modeButton.hidden = bootstrap || reset;
  modeButton.textContent = recover || register ? "Назад до входу" : "Забув пароль?";
  // Під час створення власника реєстрація не пропонується: перший акаунт має
  // бути адміністраторським, і другий вхід у ту саму мить лише заплутав би.
  const registerButton = document.getElementById("authRegisterBtn");
  registerButton.hidden = bootstrap || reset || register || recover;
}

/**
 * Хто зараз у застосунку — внизу сайдбара, там, де раніше стояв технічний
 * статус провайдера («mock_ready»). Продавцеві потрібні дві речі: пересвідчитись,
 * що він під своїм акаунтом, і вийти; стан AI-провайдера має свій екран.
 */
function renderSidebarUser() {
  const user = authState?.user;
  // Пошта, а не ім'я: під чиїм акаунтом ти сидиш — питання про адресу, і саме
  // її людина звіряє. Ім'я і роль стоять у title, бо місця тут на два рядки.
  setText("sidebarUserEmail", user?.email || user?.name || "Не увійдено");
  const button = document.getElementById("sidebarUserBtn");
  // Пошта в сайдбарі обрізається — місця там на сто тридцять пікселів, — тож
  // ціла вона тут, під курсором, разом із роллю.
  if (button) {
    button.title = user
      ? `${[user.name, user.email].filter(Boolean).join(" · ")}${user.role === "admin" ? " · адміністратор" : " · продавець"} — відкрити свою картку`
      : "Відкрити свою картку";
  }
  const logout = document.getElementById("sidebarLogoutBtn");
  if (logout) logout.hidden = !user;
  void import("./account-assign.js").then(({ renderAccountsScope }) => renderAccountsScope(user)).catch(() => {});
}

export const INVITE_NOTE_DROPPED = {
  notes_off: "у цій фазі прогріву записки не можна",
  too_many_words: "задовга для цієї фази",
  has_link: "у ній посилання"
};

export const HISTORY_EVENT_LABEL = {
  "invite.requested": "Запит поставлено в чергу",
  "invite.sent": "Запит надіслано",
  "invite.cancelled": "Запит скасовано",
  "invite.reassigned": "Запит перекинуто на інший акаунт",
  "invite.failed": "Запит не вдалося надіслати",
  "invite.accepted": "Запит прийнято",
  // The folder let the person go and will not offer them again; a seller can
  // still queue them by hand.
  "campaign.skipped": "Автопідбір більше не братиме цю людину"
};

export function fillSelect(select, items, valueFn, labelFn, selectedValue) {
  select.innerHTML = items
    .map((item) => {
      const value = valueFn(item);
      return `<option value="${escapeAttr(value)}" ${value === selectedValue ? "selected" : ""}>${escapeHtml(labelFn(item))}</option>`;
    })
    .join("");
}

export function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

export function setHtml(id, html) {
  const element = document.getElementById(id);
  if (element) element.innerHTML = html;
}

export async function runUiAction(actionName, message, work) {
  if (busyAction) return;
  busyAction = actionName;
  busyMessage = message;
  uiNotice = "";
  renderTopbar();
  refreshIcons();
  try {
    await work();
    uiNotice = {
      "contact-drafts": "Чернетки готові. Перечитай їх перед відправкою — надсилає людина, не система."
    }[actionName] || "Готово.";
  } catch (error) {
    uiNotice = error?.message || "Не вдалося. Спробуй ще раз.";
  } finally {
    busyAction = "";
    busyMessage = "";
    render();
  }
}

// Versioned: when «Головна» arrived (10.10.2026) everybody was opened on it once,
// whatever tab they had last; from then on the tab they leave is the one they get.
const VIEW_MEMORY_KEY = "outboundActiveView.v2";

/**
 * The tab survives a reload. Reopening on the dashboard threw away where
 * somebody was working, and the longer the tab takes to be useful — the warm-up
 * reloads two databases — the more that costs.
 *
 * Wrapped because storage throws in a private window and when site data is
 * blocked, and a workspace that cannot remember a tab must still open on one.
 */
function rememberView(viewName) {
  try { window.localStorage.setItem(VIEW_MEMORY_KEY, viewName); } catch {}
}

function rememberedView() {
  let saved = null;
  try { saved = window.localStorage.getItem(VIEW_MEMORY_KEY); } catch {}
  // Only a tab that still exists: a view removed in an update must not leave
  // somebody staring at a blank shell with no way back.
  return saved && document.getElementById(`view-${saved}`) ? saved : null;
}

/**
 * A link to a screen: «…/#campaigns/<id>/review» opens «Кампанії» on that
 * campaign's step — what somebody sends to the owner to look at. The screen
 * reads the rest of the address itself.
 */
function linkedView() {
  const view = window.location.hash.replace(/^#/, "").split("/")[0];
  return /^[a-z-]+$/.test(view) && document.getElementById(`view-${view}`) ? view : null;
}

function setView(viewName) {
  // Somebody already went to another screen: the last look of the first one is in the way.
  if (shownView && shownView !== viewName) dropPreview();
  // Another screen's address is not left in the bar: a reload would open it.
  if (linkedView() && linkedView() !== viewName) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  views.forEach((view) => view.classList.toggle("active", view.id === `view-${viewName}`));
  navItems.forEach((item) => item.classList.toggle("active", item.dataset.view === viewName));
  // A screen inside a folded channel folder unfolds it: the active item is never hidden.
  const group = navItems.find((item) => item.dataset.view === viewName)?.closest("[data-nav-group]");
  if (group) setNavGroupOpen(group, true);
  document.getElementById("pageTitle").textContent =
    {
      home: "Головна",
      work: "Звіт команди",
      stats: "Статистика продажів",
      workspace: "Кампанії LinkedIn",
      warmup: "Акаунти LinkedIn",
      "mail-warmup": "Скриньки й прогрів",
      campaigns: "Кампанії пошти",
      "mail-inbox": "Відповіді на листи",
      leads: "Ліди",
      reports: "Звіти кампаній",
      // «Нові ліди» чи «Розмови LinkedIn»: заголовок ставить today.js за режимом (таск e7e9da44).
      inbox: document.getElementById("pageTitle").textContent,
      pitch: "Що продаємо",
      contacts: "Контакти й папки",
      account: "Налаштування"
    }[viewName] || "Outbound Sales OS";
  rememberView(viewName);
  shownView = viewName;
  for (const hooks of screenHooks.get(viewName) || []) hooks.open?.();
}

/**
 * What each screen does when it is opened and when the workspace redraws.
 *
 * The shell knows the four screens by name only; each screen says for itself
 * what opening it means (`onScreen`), so the shell imports none of them and a
 * screen can change without touching it. Every screen loads its data when it
 * is opened rather than at boot: the warm-up and the CRM are other databases,
 * and a tab nobody opens should not pay for them.
 */
const screenHooks = new Map();

/**
 * Черга відповідей одного екрана (таск 8aa7ef3a): `const mine = turn.next()` перед читанням,
 * `if (!turn.is(mine)) return` після. Запізніла відповідь на попередній вибір не лягає під новий.
 */
export function answerTurn() {
  let current = 0;
  return { next: () => (current += 1), is: (mine) => mine === current };
}

export { patchHtml } from "./patch.js";

export function onScreen(view, hooks) {
  // A list, not one set: a screen can be drawn by more than one module (the
  // settings and the ESP mailboxes share «Налаштування»), and a second
  // registration must add to the first rather than replace its `open`.
  screenHooks.set(view, [...(screenHooks.get(view) || []), hooks]);
}

/**
 * Список із власною прокруткою, що перемальовується (дія, фільтр, автооновлення),
 * лишається там, де людина його догорнула (суддя 19.10, таск 02cb2276): запам'ятати
 * scrollTop до перемальовування й повернути після. Повертає функцію «повернути».
 */
export function keepScroll(root, selectors) {
  const saved = selectors.map((selector) => root?.querySelector(selector)?.scrollTop || 0);
  return () => selectors.forEach((selector, index) => {
    const element = root?.querySelector(selector);
    if (element && saved[index]) element.scrollTop = saved[index];
  });
}

/**
 * Draws the icons that are not drawn yet. Lucide leaves `data-lucide` on the svg it makes, so asked
 * plainly it redraws every icon of the page on each render; here it is shown only the new ones.
 */
export function refreshIcons(root = document) {
  if (!window.lucide) return;
  const fresh = root.querySelectorAll("[data-lucide]:not(svg)");
  if (!fresh.length) return;
  for (const icon of fresh) icon.setAttribute("data-icon-new", icon.getAttribute("data-lucide"));
  window.lucide.createIcons({ root, nameAttr: "data-icon-new" });
  for (const icon of root.querySelectorAll("svg[data-icon-new]")) icon.removeAttribute("data-icon-new");
}

// The icons come from another host and hold nothing up: the page is drawn without them, they land after.
document.getElementById("lucideScript")?.addEventListener("load", () => refreshIcons());

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

export function linkIfUrl(value) {
  const text = String(value || "");
  if (/^https?:\/\//i.test(text)) {
    return `<a href="${escapeAttr(text)}" target="_blank" rel="noreferrer">${escapeHtml(shortUrl(text))}</a>`;
  }
  return escapeHtml(text);
}

function shortUrl(value) {
  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 64);
  } catch {
    return value;
  }
}

export function relativeTime(value) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "невідомо";
  const diffMs = Date.now() - timestamp;
  const minutes = Math.max(0, Math.round(diffMs / 60000));
  if (minutes < 1) return "щойно";
  if (minutes < 60) return `${minutes} хв тому`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} год тому`;
  return `${Math.round(hours / 24)} дн тому`;
}

/**
 * The sidebar's channel folders — LinkedIn and Пошта. A click on a folder's
 * name folds or unfolds it; which ones are folded is this browser's to
 * remember (a convenience, so it may be lost and the menu still works).
 */
const NAV_GROUPS_KEY = "outbound:nav-groups-folded";

function foldedNavGroups() {
  try { return new Set(JSON.parse(window.localStorage.getItem(NAV_GROUPS_KEY) || "[]")); } catch { return new Set(); }
}

function setNavGroupOpen(group, open, remember = false) {
  group.classList.toggle("is-folded", !open);
  group.querySelector(".nav-group-toggle")?.setAttribute("aria-expanded", String(open));
  if (!remember) return;
  const folded = foldedNavGroups();
  if (open) folded.delete(group.dataset.navGroup); else folded.add(group.dataset.navGroup);
  try { window.localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify([...folded])); } catch { /* лише зручність */ }
}

for (const group of document.querySelectorAll("[data-nav-group]")) {
  if (foldedNavGroups().has(group.dataset.navGroup) && !group.querySelector(".nav-item.active")) setNavGroupOpen(group, false);
  group.querySelector(".nav-group-toggle")?.addEventListener("click", () => setNavGroupOpen(group, group.classList.contains("is-folded"), true));
}

navItems.forEach((item) => {
  item.addEventListener("click", () => {
    setView(item.dataset.view);
    document.getElementById("sidebar")?.classList.remove("is-more-open");
    document.getElementById("navMoreBtn")?.setAttribute("aria-expanded", "false");
  });
});

document.getElementById("authModeBtn").addEventListener("click", () => {
  // З входу веде до відновлення, звідусіль інде — назад до входу. Напис на
  // кнопці каже саме це, і раніше з реєстрації вона повела б у відновлення.
  authMode = authMode === "login" ? "recover" : "login";
  setText("authMessage", "");
  renderAuthForm();
  refreshIcons();
});

document.getElementById("authRegisterBtn").addEventListener("click", () => {
  authMode = "register";
  setText("authMessage", "");
  renderAuthForm();
  refreshIcons();
});

document.getElementById("authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("authEmailInput").value;
  const password = document.getElementById("authPasswordInput").value;
  const confirmation = document.getElementById("authConfirmInput").value;
  try {
    if (["bootstrap", "register", "reset"].includes(authMode) && password !== confirmation) throw new Error("Паролі не збігаються.");
    if (authMode === "register") {
      const result = await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: document.getElementById("authNameInput").value, email, password })
      });
      // Акаунт створено, доступу ще немає — це половина справи, а не збій.
      // Повертаємо на вхід, щоб людина не реєструвалася вдруге, і лишаємо
      // пояснення на екрані.
      if (result.pending) {
        authMode = "login";
        renderAuthForm();
        refreshIcons();
        setText("authMessage", result.message || "Акаунт створено. Вхід відкриється після підтвердження.");
        return;
      }
      authState = result.auth;
      await enterWorkspace();
      return;
    }
    if (authMode === "recover") {
      const result = await api("/api/auth/recover", { method: "POST", body: JSON.stringify({ email }) });
      setText("authMessage", result.message || "Посилання для скидання запитано.");
      return;
    }
    if (authMode === "reset") {
      await api("/api/auth/complete-recovery", { method: "POST", body: JSON.stringify({ accessToken: window.sessionStorage.getItem("outboundRecoveryToken"), password }) });
      window.sessionStorage.removeItem("outboundRecoveryToken");
      window.history.replaceState({}, "", window.location.pathname);
      authMode = "login";
      setText("authMessage", "Пароль змінено. Увійди з новим паролем.");
      renderAuthForm();
      return;
    }
    const bootstrap = authMode === "bootstrap";
    const result = await api(bootstrap ? "/api/auth/bootstrap" : "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("authNameInput").value,
        email,
        password,
        ...(bootstrap ? { bootstrapToken: document.getElementById("authTokenInput").value } : {})
      })
    });
    authState = result.auth;
    await enterWorkspace();
  } catch (error) {
    setText("authMessage", error.message || "Не вдалося увійти.");
  }
});

export async function signOut() {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  authState = { authenticated: false, bootstrapRequired: false };
  authMode = "login";
  showAuthGate();
}

document.getElementById("sidebarLogoutBtn").addEventListener("click", signOut);

document.getElementById("sidebarUserBtn").addEventListener("click", () => setView("account"));

export function setFormValue(id, value) {
  const element = document.getElementById(id);
  if (element) element.value = value || "";
}

/**
 * Б'ється лише поки вкладку видно. Скільки з цього зарахувати — вирішує
 * сервер; тут немає жодного припущення про час.
 */
/**
 * Смуга над екраном для адміна: стан порталу не пишеться на диск.
 *
 * Сервер кладе попередження у відповідь серцебиття лише адміну й лише поки записи не
 * проходять (state/write-health.mjs). Перший же вдалий запис прибирає його з відповіді,
 * і смуга зникає з наступним ударом. Текст каже, що зміни зникнуть після перезапуску:
 * без цього речення людина бачить свої правки на екрані й не має причини зупинитись.
 */
export function renderSystemNotice(alerts) {
  const host = document.getElementById("systemNotice");
  if (!host) return;
  const failed = (Array.isArray(alerts) ? alerts : []).find((alert) => alert?.kind === "state_write_failed");
  if (!failed) {
    host.hidden = true;
    host.textContent = "";
    host.title = "";
    return;
  }
  const since = failed.since ? new Date(failed.since).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  // Повний текст помилки з шляхами лишається в підказці: у рядку він витісняв головне.
  host.title = failed.message || "";
  host.innerHTML = `<i data-lucide="triangle-alert"></i><p><b>Зміни не зберігаються на диск${since ? ` з ${escapeHtml(since)}` : ""}.</b> Усе, що зроблено після цього часу, зникне після перезапуску порталу. Не запускай деплой і напиши в чат розробки. Помилка: ${escapeHtml(failed.code || "ERROR")}, невдалих записів поспіль: ${escapeHtml(String(failed.failures || 1))}.</p>`;
  host.hidden = false;
  refreshIcons(host);
}

function startActivityHeartbeat() {
  try {
    profileTabId = window.sessionStorage.getItem("outboundTabId");
    if (!profileTabId) {
      profileTabId = crypto.randomUUID();
      window.sessionStorage.setItem("outboundTabId", profileTabId);
    }
  } catch {
    profileTabId = "default";
  }
  // Як у CRM (27.10, «максимально точний підрахунок часу»): вкладка на екрані ще не
  // робота — серцебиття йде, лише коли за останні 3 хв рухали мишею, гортали чи друкували.
  const beat = () => {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - lastUserActivity > USER_IDLE_MS) return;
    api("/api/account/heartbeat", { method: "POST", body: JSON.stringify({ tabId: profileTabId }) })
      .then((beat) => renderSystemNotice(beat?.systemAlerts))
      .catch(() => {});
  };
  if (!activityListening) {
    activityListening = true;
    const seen = () => { lastUserActivity = Date.now(); };
    for (const name of ["mousedown", "keydown", "scroll", "touchstart", "mousemove"]) window.addEventListener(name, seen, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") seen(); });
  }
  window.clearInterval(heartbeatTimer);
  beat();
  heartbeatTimer = window.setInterval(beat, 60000);
}

export function setUiNotice(value) {
  uiNotice = value;
}
export function setAuthState(value) {
  authState = value;
  const user = value?.user;
  const identity = user?.id || user?.email;
  setCacheScope(value?.authenticated && identity
    ? JSON.stringify([window.location.origin, value.workspaceId || window.location.origin, identity, user.role || "",
        // «Мої» і «Усі» акаунти — різні відповіді на ті самі читання, тож і знімки екранів окремі.
        ...(onlyOwnAccounts() ? ["mine"] : [])])
    : "");
}

// Телефон (таск e7e9da44): нижня панель з п'ятьох пунктів, «Ще» розгортає весь сайдбар аркушем.
document.getElementById("navMoreBtn")?.addEventListener("click", () => {
  const sidebar = document.getElementById("sidebar");
  const open = !sidebar?.classList.contains("is-more-open");
  sidebar?.classList.toggle("is-more-open", open);
  document.getElementById("navMoreBtn")?.setAttribute("aria-expanded", String(open));
});
