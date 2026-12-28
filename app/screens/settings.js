// Налаштування — who is in the workspace, and your own password. Every control
// here does something, and says what:
//
//   · роль біля людини (лише адмін)   → /api/account/role: хто керує користувачами тут;
//   · кошик біля людини (лише адмін)  → /api/account/users/remove: людина більше не входить;
//   · «Створити новий акаунт» (адмін) → /api/account/users: для того, кого ще нема в CRM;
//   · «Свій пароль»                   → /api/account/password: вхід самого себе.
//
// Результат кожної дії стоїть поруч із нею: у рядку людини або під формою (таск 8aa7ef3a).
//
// Не тут і більше: вибір моделі, діаграми витрат і часу. У застосунку не лишилось
// нічого, що кликало б модель, тож вибирати було нічого, а витрати стояли б на
// нулі. Дані про активність сервер збирає далі; екрана для них нема.

import {
  answerTurn, api, authState, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, relativeTime, setAuthState, setText, uaPlural
} from "../core.js";
import { getCacheEpoch, onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { segmentedHtml } from "../controls.js";
import { renderAccountAssignments } from "../account-assign.js";
import { renderBaseRecords } from "../base-records.js";

onScreen("account", { open: () => void loadSettingsScreen(), fresh: () => loadAssignments({ refresh: true }), render: () => renderAccount(), warm: () => (authState?.user?.role === "admin" ? ["/api/accounts/assignments"] : []) });

/**
 * База користувачів одна — та, що в CRM.
 *
 * Цей застосунок нікого не запрошує: хто є в CRM і підтверджений там, той
 * входить своїм акаунтом CRM. Єдине, що ставиться в цьому списку, — роль у цьому
 * застосунку; кого пускати, відповідає CRM.
 */
const ROLE_LABEL = { admin: "Адміністратор", seller: "Продавець" };

/**
 * Команда на екрані. `notes` — результат дії в рядку людини, `pending` — дія, що ще зберігається
 * (для ролі — нова роль), `gone` — прибрані щойно: на місці рядка лишається, що сталося.
 */
const team = { directory: null, readError: "", turn: answerTurn(), notes: new Map(), pending: new Map(), gone: [] };

/** «Повторити» поруч із помилкою читання. */
const retryHtml = (what) => ` <button type="button" class="text-button" data-settings-retry="${what}">Повторити</button>`;

const statusHtml = (note) => `<span class="settings-status${note?.bad ? " is-bad" : ""}" role="status">${escapeHtml(note?.text || "")}</span>`;

/** Результат форми — рядком під її полями. */
function formNote(formId, text, bad = false) {
  let node = document.getElementById(`${formId}Note`);
  if (!node) {
    node = document.createElement("p");
    node.id = `${formId}Note`;
    node.setAttribute("role", "status");
    document.getElementById(formId).append(node);
  }
  node.className = `settings-status${bad ? " is-bad" : ""}`;
  node.textContent = text;
}

/**
 * Ім'я, тільки якщо воно ім'я. Уламок адреси ним не є: «pavlo.work.101» над
 * «pavlo.work.101@gmail.com» — це одна адреса, написана двічі. А «Stepan» на
 * stepan@… — ім'я, яке просто збіглося з адресою, і воно лишається.
 */
function personDisplayName(name, email) {
  const clean = String(name || "").trim().toLowerCase();
  const address = String(email || "").trim().toLowerCase();
  const local = address.split("@")[0];
  if (!clean || clean === address) return "";
  if (clean === local && /[._\-\d]/.test(local)) return "";
  return String(name).trim();
}

/**
 * Хто ти і чим можеш керувати. Ім'я, пошта й роль уже є в сесії, тож окремого
 * запиту за «карткою» немає; команду бачить і править лише адміністратор —
 * продавцю в цьому списку нічого не належить.
 */
export function renderAccount() {
  const user = authState?.user;
  if (!user) return;
  // Пошта показується один раз: як заголовок, коли імені немає, і як підпис,
  // коли ім'я є.
  const displayName = personDisplayName(user.name, user.email);
  setText("profileName", displayName || user.email || "Профіль");
  const emailLine = document.getElementById("profileEmail");
  emailLine.textContent = displayName ? user.email || "" : "";
  emailLine.hidden = !emailLine.textContent;
  setText("accountRolePill", ROLE_LABEL[user.role] || user.role || "seller");
  const initials = (displayName || user.email || "?").split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("");
  setText("profileInitials", initials);
  document.getElementById("teamPanel").hidden = user.role !== "admin";
  document.getElementById("accountAssignPanel").hidden = user.role !== "admin";
  document.getElementById("baseRecordsPanel").hidden = user.role !== "admin";
}

/** Акаунти читаються, коли відкрито «Налаштування», а не з кожним малюванням будь-якого екрана. */
function loadAssignments(options) {
  void renderAccountAssignments(authState?.user, options);
}

function teamRowHtml(person, selfEmail) {
  const self = person.email === selfEmail;
  const key = String(person.email || "").toLowerCase();
  const name = personDisplayName(person.name, person.email);
  // Один рядок про людину: чому не може увійти, або коли востаннє працювала.
  const fact = person.blocked
    || (person.lastActiveAt ? `активність ${relativeTime(person.lastActiveAt)}` : person.lastSignInAt ? `вхід ${relativeTime(person.lastSignInAt)}` : "ще не заходив");
  return `<article class="team-row${person.blocked ? " team-row-outside" : ""}" data-key="${escapeAttr(key)}" data-row-email="${escapeAttr(key)}">
    <div class="team-who">
      <strong>${escapeHtml(name || person.email)}${self ? " <em>· ви</em>" : ""}</strong>
      <span>${escapeHtml(name ? `${person.email} · ${fact}` : fact)}</span>
      ${statusHtml(team.notes.get(key))}
    </div>
    <div class="team-cell" data-label="Роль">${segmentedHtml([["seller", "Продавець"], ["admin", "Адмін"]], team.pending.get(key) || person.role, "data-role", { disabled: self })}</div>
    <div class="team-cell team-remove">${person.id && person.signedInHere !== false ? `<button class="icon-button" type="button" data-copy-mcp="${escapeAttr(person.id)}" title="Скопіювати адресу MCP цієї людини" aria-label="Скопіювати адресу MCP ${escapeAttr(person.email)}"><i data-lucide="link"></i></button>` : ""}${self ? "" : `<button class="icon-button" type="button" data-remove-user="${escapeAttr(person.id || "")}" data-remove-email="${escapeAttr(person.email)}" title="Прибрати акаунт назовсім" aria-label="Прибрати акаунт ${escapeAttr(person.email)}"><i data-lucide="trash-2"></i></button>`}</div>
  </article>`;
}

/**
 * Адміністратор бачить усю базу CRM. Усі, одним списком: ті, кого CRM не пускає,
 * стоять у кінці й підписані чому, але вони тут — список користувачів, який
 * когось не показує, змушує шукати зниклих деінде.
 */
function renderTeam() {
  const people = team.directory?.people || [];
  const selfEmail = String(authState?.user?.email || "").toLowerCase();
  const rows = people.map((person) => teamRowHtml(person, selfEmail));
  for (const gone of team.gone) {
    if (people.some((person) => String(person.email || "").toLowerCase() === gone.email)) continue;
    rows.splice(gone.at, 0, `<div class="team-gone" data-key="gone:${escapeAttr(gone.email)}">${statusHtml(gone)}</div>`);
  }
  patchHtml(document.getElementById("teamUserList"), rows.join(""));
  const total = people.length;
  const blocked = people.filter((person) => person.blocked).length;
  const summary = `${total} ${uaPlural(total, "людина", "людини", "людей")}${blocked ? ` · ${blocked} ${uaPlural(blocked, "не може", "не можуть", "не можуть")} увійти` : ""}`;
  const text = !team.directory
    ? (team.readError ? `Список команди зараз недоступний: ${team.readError}` : "Читаю список…")
    : `${summary}${team.readError ? ` · не вдалося оновити: ${team.readError}` : ""}`;
  patchHtml(document.getElementById("teamUserNote"), `${escapeHtml(text)}${team.readError ? retryHtml("team") : ""}`);
  refreshIcons();
}

/** `keepOrder` — після дії: рядки лишаються на своїх місцях, нові стають у кінець. */
async function loadTeamDirectory({ keepOrder = false } = {}) {
  const user = authState?.user;
  if (!user || user.role !== "admin") return;
  const selfEmail = String(user.email || "").toLowerCase();
  const epoch = getCacheEpoch();
  const mine = team.turn.next();
  // Останній список цієї вкладки — одразу, поки CRM відповідає (`app/cache.js`).
  if (!team.directory) {
    const remembered = recallScreen("team")?.value;
    if (remembered?.people && remembered.selfEmail === selfEmail) team.directory = remembered;
  }
  team.readError = "";
  renderTeam();
  try {
    const directory = await api("/api/account/directory");
    if (!team.turn.is(mine) || epoch !== getCacheEpoch()) return;
    if (keepOrder && team.directory) {
      const places = new Map(team.directory.people.map((person, index) => [person.email, index]));
      const place = (person) => places.get(person.email) ?? places.size;
      directory.people.sort((left, right) => place(left) - place(right));
    }
    team.directory = directory;
    rememberScreen("team", { ...directory, selfEmail });
  } catch (error) {
    if (!team.turn.is(mine) || epoch !== getCacheEpoch()) return;
    // Показаний список лишається; про збій сказано поруч.
    team.readError = error.message || "немає відповіді";
  }
  renderTeam();
}

export async function loadSettingsScreen() {
  team.notes.clear();
  team.gone = [];
  chatgpt.copied = "";
  chatgpt.note = "";
  formNote("accountPasswordForm", "");
  formNote("teamUserForm", "");
  renderAccount();
  renderChatgpt();
  loadAssignments();
  void renderBaseRecords(authState?.user);
  await Promise.all([loadTeamDirectory(), loadChatgpt(), loadMcpLog()]);
}

function noteTeamRow(email, text, bad = false) {
  team.notes.set(email, { text, bad });
  renderTeam();
}

async function removeTeamUser(button) {
  const email = String(button.dataset.removeEmail || "").toLowerCase();
  if (team.pending.has(email)) return;
  const epoch = getCacheEpoch();
  team.pending.set(email, "");
  noteTeamRow(email, "Прибираю…");
  try {
    const result = await api("/api/account/users/remove", {
      method: "POST",
      body: JSON.stringify({ userId: button.dataset.removeUser, email: button.dataset.removeEmail })
    });
    if (epoch !== getCacheEpoch()) return;
    // Рядок у CRM цей застосунок не чіпає: то чужа система обліку. Якщо він
    // лишився — про це сказано прямо, бо піввидалення, про яке мовчать, потім
    // виглядає як «воно не спрацювало».
    const text = result.crmProfileRemains
      ? `Акаунт ${result.email || ""} прибрано. Рядок у CRM лишився — прибери його там, якщо він більше не потрібен.`
      : `Акаунт ${result.email || ""} прибрано.`;
    const people = team.directory?.people || [];
    const at = people.findIndex((person) => String(person.email || "").toLowerCase() === email);
    if (at >= 0) people.splice(at, 1);
    team.gone.push({ email, at: Math.max(0, at), text });
    team.pending.delete(email);
    noteTeamRow(email, text);
    await loadTeamDirectory({ keepOrder: true });
  } catch (error) {
    if (epoch !== getCacheEpoch()) return;
    team.pending.delete(email);
    noteTeamRow(email, error.message || "Не вдалося прибрати акаунт.", true);
  }
}

async function changeTeamRole(email, role) {
  if (team.pending.has(email)) return;
  const epoch = getCacheEpoch();
  team.pending.set(email, role);
  noteTeamRow(email, "Зберігаю…");
  let note = { text: "Роль змінено." };
  try {
    await api("/api/account/role", { method: "POST", body: JSON.stringify({ email, role }) });
    const person = team.directory?.people.find((row) => String(row.email || "").toLowerCase() === email);
    if (person) person.role = role;
  } catch (error) {
    note = { text: error.message || "Не вдалося змінити роль.", bad: true };
  }
  if (epoch !== getCacheEpoch()) return;
  team.pending.delete(email);
  noteTeamRow(email, note.text, note.bad);
  await loadTeamDirectory({ keepOrder: true });
}

async function copyTeamMcp(email, userId) {
  const epoch = getCacheEpoch();
  try {
    const { links, person } = await api(`/api/account/tokens?user=${encodeURIComponent(userId)}`);
    const url = links?.[0]?.key ? chatgptUrl(links[0].key) : "";
    if (!url) throw new Error("Адреси немає.");
    try { await navigator.clipboard.writeText(url); } catch { window.prompt("Адреса MCP", url); }
    noteTeamRow(email, `Адресу MCP ${person} скопійовано. Дії з нею журнал запише на ${person}.`);
  } catch (error) {
    if (epoch === getCacheEpoch()) noteTeamRow(email, error.message || "Не вдалося скопіювати.", true);
  }
}

// Роль — кнопками, без випадних списків (30.11).
document.getElementById("teamUserList")?.addEventListener("click", async (event) => {
  const email = event.target.closest("[data-row-email]")?.dataset.rowEmail || "";
  const copy = event.target.closest("[data-copy-mcp]");
  if (copy?.dataset?.copyMcp) return void copyTeamMcp(email, copy.dataset.copyMcp);
  // Єдина незворотна кнопка в цьому списку, тож вона питає — і питає адресою,
  // а не «ви впевнені?»: підтверджувати треба те, що саме зникне.
  const remove = event.target.closest("[data-remove-user]");
  if (remove) {
    if (!window.confirm(`Прибрати акаунт ${remove.dataset.removeEmail || "цей акаунт"} назовсім? Це не відкотити.`)) return;
    return void removeTeamUser(remove);
  }
  const role = event.target.closest("[data-role]");
  if (!email || !role || role.classList.contains("is-on")) return;
  await changeTeamRole(email, role.dataset.role);
});

document.getElementById("view-account")?.addEventListener("click", (event) => {
  const what = event.target.closest("[data-settings-retry]")?.dataset.settingsRetry;
  if (what === "team") void loadTeamDirectory();
  else if (what === "mcp") void loadChatgpt();
  else if (what === "log") void loadMcpLog();
  else if (what === "assign") loadAssignments({ refresh: true });
  else if (what === "base") void renderBaseRecords(authState?.user);
});

document.getElementById("accountPasswordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  // Форма береться до першого await: після нього currentTarget уже null, і
  // форма, що щойно змінила пароль, падала на reset() замість того, щоб сказати
  // «Пароль змінено».
  const form = event.currentTarget;
  const password = document.getElementById("accountPasswordInput").value;
  if (password !== document.getElementById("accountPasswordConfirmInput").value) {
    formNote("accountPasswordForm", "Паролі не збігаються.", true);
    return;
  }
  const epoch = getCacheEpoch();
  formNote("accountPasswordForm", "Зберігаю…");
  try {
    await api("/api/account/password", { method: "POST", body: JSON.stringify({ password }) });
    form.reset();
    formNote("accountPasswordForm", "Пароль змінено.");
  } catch (error) {
    if (epoch === getCacheEpoch()) formNote("accountPasswordForm", error.message || "Не вдалося змінити пароль.", true);
  }
});

document.getElementById("teamUserForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  // Те саме, що з паролем: форма береться до await.
  const form = event.currentTarget;
  const epoch = getCacheEpoch();
  formNote("teamUserForm", "Створюю…");
  try {
    const result = await api("/api/account/users", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("teamUserNameInput").value,
        email: document.getElementById("teamUserEmailInput").value,
        password: document.getElementById("teamUserPasswordInput").value,
        role: document.getElementById("teamUserRoleInput").value
      })
    });
    form.reset();
    formNote("teamUserForm", result.existingAccount
      ? "Наявний робочий акаунт додано. Продавець заходить своїм поточним паролем або відновлює його."
      : "Акаунт продавця створено.");
  } catch (error) {
    if (epoch === getCacheEpoch()) formNote("teamUserForm", error.message || "Не вдалося створити акаунт.", true);
    return;
  }
  // Акаунт уже є: збій перечитування не робить створення невдалим.
  const fresh = await api("/api/auth/status").catch(() => null);
  if (epoch !== getCacheEpoch()) return;
  if (fresh) setAuthState(fresh);
  // Новий користувач має з'явитися в списку одразу, а не після повернення на екран.
  loadAssignments({ refresh: true });
  await loadTeamDirectory({ keepOrder: true });
});

/* ── ChatGPT і Claude (власник 27.11, 30.11): у кожної людини — своя постійна адреса для кожного,
   завжди видно; «Нова адреса» — старий ключ перестає працювати. Повідомлення йдуть через чергу агента. */
const chatgpt = { links: [], error: "", note: "", busy: "", copied: "", loaded: false, turn: answerTurn() };
const mcpLog = { entries: null, error: "", turn: answerTurn() };
// Вихід чи інша людина в тій самій вкладці: адреса з ключем, команда, журнал і набрані паролі
// попередньої не лишаються ні в пам'яті, ні на екрані.
onCacheReset(() => {
  chatgpt.turn.next();
  Object.assign(chatgpt, { links: [], error: "", note: "", busy: "", copied: "", loaded: false });
  renderChatgpt();
  team.turn.next();
  team.notes.clear();
  team.pending.clear();
  Object.assign(team, { directory: null, readError: "", gone: [] });
  renderTeam();
  mcpLog.turn.next();
  Object.assign(mcpLog, { entries: null, error: "" });
  renderMcpLog();
  for (const id of ["accountPasswordForm", "teamUserForm"]) {
    document.getElementById(id).reset();
    formNote(id, "");
  }
});
// Два речення, що з адресою робити (власник 30.11).
const MCP_HINT = "Додайте цю адресу як власний конектор (MCP) у ChatGPT чи Claude — без автентифікації, ключ уже в адресі. Після цього в чаті можна попросити показати розмови LinkedIn і написати людям: повідомлення стане в чергу акаунта, і агент надішле його сам.";

function chatgptUrl(key) {
  return `${window.location.origin}/mcp?key=${key}`;
}

/** Рядок стоїть одразу в остаточному вигляді: без адреси поле порожнє, а кнопки вимкнені. */
function renderChatgpt() {
  const body = document.getElementById("chatgptBody");
  if (!body) return;
  const links = chatgpt.links.length ? chatgpt.links : [{ client: "chatgpt", label: "MCP" }];
  const line = chatgpt.error || (chatgpt.loaded && !chatgpt.links.length ? "Адреси немає." : chatgpt.note);
  patchHtml(body, links.map((link) => {
    const url = link.key ? chatgptUrl(link.key) : "";
    return `<div class="settings-row" data-key="mcp-${escapeAttr(link.client)}">
      <span class="settings-label">${escapeHtml(link.label)}</span>
      <div class="chatgpt-link">
        <input type="text" readonly value="${escapeAttr(url)}" placeholder="${chatgpt.loaded ? "—" : "Читаю адресу…"}" data-link-input="${escapeAttr(link.client)}" aria-label="Адреса MCP" />
        <button type="button" class="primary-button" data-chatgpt="copy" data-client="${escapeAttr(link.client)}"${url ? "" : " disabled"}>${chatgpt.copied === link.client ? "Скопійовано" : "Копіювати"}</button>
        <button type="button" class="text-button" data-chatgpt="rotate" data-client="${escapeAttr(link.client)}"${!chatgpt.links.length || chatgpt.busy === link.client ? " disabled" : ""} title="Нова адреса — стара перестане працювати">Нова адреса</button>
        ${link.lastUsedAt ? `<span class="settings-note">працював ${escapeHtml(relativeTime(link.lastUsedAt))}</span>` : ""}
        <p class="settings-status${chatgpt.error ? " is-bad" : ""}" role="status">${escapeHtml(line)}${chatgpt.error ? retryHtml("mcp") : ""}</p>
        <p class="settings-note chatgpt-hint">${escapeHtml(MCP_HINT)}</p>
      </div>
    </div>`;
  }).join(""));
}

async function loadChatgpt() {
  const epoch = getCacheEpoch();
  const mine = chatgpt.turn.next();
  try {
    const { links } = await api("/api/account/tokens");
    if (epoch !== getCacheEpoch() || !chatgpt.turn.is(mine)) return;
    chatgpt.links = links || [];
    chatgpt.error = "";
  } catch (error) {
    if (epoch !== getCacheEpoch() || !chatgpt.turn.is(mine)) return;
    chatgpt.error = error?.message || "Адреси не вдалося прочитати.";
  }
  chatgpt.loaded = true;
  renderChatgpt();
}

document.getElementById("chatgptBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-chatgpt]");
  if (!button) return;
  const client = button.dataset.client;
  const epoch = getCacheEpoch();
  if (button.dataset.chatgpt === "copy") {
    const input = document.querySelector(`[data-link-input="${client}"]`);
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand?.("copy"); }
    if (epoch !== getCacheEpoch()) return;
    chatgpt.copied = client;
    renderChatgpt();
    return;
  }
  if (!window.confirm("Створити нову адресу? Стара одразу перестане працювати — у конекторі її треба буде замінити.")) return;
  Object.assign(chatgpt, { busy: client, copied: "", note: "", error: "" });
  renderChatgpt();
  try {
    const { links } = await api("/api/account/tokens", { method: "POST", body: JSON.stringify({ client }) });
    if (epoch !== getCacheEpoch()) return;
    // Читання, що почалось раніше, вже не поверне на екран старої адреси.
    chatgpt.turn.next();
    chatgpt.links = links || [];
    chatgpt.note = "Нова адреса діє, стара вже ні.";
  } catch (error) {
    if (epoch !== getCacheEpoch()) return;
    chatgpt.error = error?.message || "Не вийшло.";
  }
  chatgpt.busy = "";
  renderChatgpt();
});

/* Журнал дій ChatGPT і Claude — адміну (30.11). */
const MCP_TOOL_UA = {
  list_conversations: "переглянув розмови",
  read_conversation: "прочитав розмову",
  send_message: "написав у розмову",
  create_draft: "зберіг чернетку (не надіслано)",
  todays_work: "переглянув чергу",
  send_first_message: "написав перше повідомлення",
  copied_key: "скопіював",
  revoked_key: "відкликав"
};

/** Тексти журналу лишаються тільки в пам'яті вкладки: у браузер їх не пишемо. */
function renderMcpLog() {
  const entries = mcpLog.entries || [];
  const writes = entries.filter((entry) => entry.tool === "send_message" || entry.tool === "send_first_message");
  const summary = !mcpLog.entries ? (mcpLog.error ? "" : "—") : entries.length ? `${entries.length} дій, з них ${writes.length} повідомлень` : "ще нічого не робили";
  patchHtml(document.getElementById("mcpLogNote"), `${escapeHtml([summary, mcpLog.error].filter(Boolean).join(" · "))}${mcpLog.error ? retryHtml("log") : ""}`);
  const when = (iso) => new Date(iso).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  patchHtml(document.getElementById("mcpLogList"), entries.slice(0, 100).map((entry) => `<div class="mcp-log-row${entry.ok ? "" : " is-bad"}" data-key="${escapeAttr(`${entry.at}|${entry.email || ""}|${entry.tool}`)}">
    <span class="mcp-log-when">${escapeHtml(when(entry.at))}</span>
    <span class="mcp-log-who">${escapeHtml(entry.name || entry.email || "")}</span>
    <span class="mcp-log-what">${escapeHtml(MCP_TOOL_UA[entry.tool] || entry.tool)}${entry.text ? `: «${escapeHtml(entry.text)}»` : ""}${entry.tool === "copied_key" || entry.tool === "revoked_key" ? ` ${escapeHtml(entry.note || "")}` : ""}${entry.ok ? "" : ` — ${escapeHtml(entry.note || "не вдалося")}`}</span>
  </div>`).join(""));
}

async function loadMcpLog() {
  const panel = document.getElementById("mcpLogPanel");
  if (!panel) return;
  panel.hidden = authState?.user?.role !== "admin";
  if (panel.hidden) return;
  const epoch = getCacheEpoch();
  const mine = mcpLog.turn.next();
  mcpLog.error = "";
  renderMcpLog();
  try {
    const { entries } = await api("/api/account/mcp-log");
    if (epoch !== getCacheEpoch() || !mcpLog.turn.is(mine)) return;
    mcpLog.entries = entries || [];
  } catch (error) {
    if (epoch !== getCacheEpoch() || !mcpLog.turn.is(mine)) return;
    mcpLog.error = error.message || "Журнал не вдалося прочитати.";
  }
  renderMcpLog();
}
