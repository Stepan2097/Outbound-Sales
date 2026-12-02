// Налаштування — who is in the workspace, and your own password. Every control
// here does something, and says what:
//
//   · роль біля людини (лише адмін)   → /api/account/role: хто керує користувачами тут;
//   · кошик біля людини (лише адмін)  → /api/account/users/remove: людина більше не входить;
//   · «Створити новий акаунт» (адмін) → /api/account/users: для того, кого ще нема в CRM;
//   · «Свій пароль»                   → /api/account/password: вхід самого себе.
//   · «Нові, коли є розмови» (адмін)  → /api/today/new-contact-policy: скільки нових
//     контактів лідген бере з конвеєра, поки в нього є відповіді чи прострочені пінги.
//   · «Пінгів на день» (адмін)        → /api/today/capacity: денна ємність лідгена; звірка
//     розкладає «перші повідомлення» й нагадування так, щоб жоден робочий день її не перевищив;
//     прапорець «Відповіді займають місце» (таск ac8b350a): нерозібрана відповідь тримає
//     одиницю ємності щодня, доки її не розберуть. Вмикати після розбору беклогу лідгена.
//
// Не тут і більше: вибір моделі, діаграми витрат і часу. У застосунку не лишилось
// нічого, що кликало б модель, тож вибирати було нічого, а витрати стояли б на
// нулі. Дані про активність сервер збирає далі; екрана для них нема.

import {
  api, authState, escapeAttr, escapeHtml, onScreen, refreshIcons, relativeTime, render, renderTopbar, setAuthState, setHtml, setText, setUiNotice, uaPlural
} from "../core.js";
import { recallScreen, rememberScreen } from "../cache.js";

onScreen("account", { open: () => void loadSettingsScreen(), render: () => renderAccount() });

/**
 * База користувачів одна — та, що в CRM.
 *
 * Цей застосунок нікого не запрошує: хто є в CRM і підтверджений там, той
 * входить своїм акаунтом CRM. Єдине, що ставиться в цьому списку, — роль у цьому
 * застосунку; кого пускати, відповідає CRM.
 */
const ROLE_LABEL = { admin: "Адміністратор", seller: "Продавець" };

/**
 * Нові контакти, коли є живі розмови (Марко 19.10: «можемо лише додати десь в
 * налаштуваннях опцію вручну для Богдана або іншого лідгена зняти обмеження, або
 * дозволити обмежену кількість»). Без запису — як завжди: спершу розмови.
 */
const POLICY_LABEL = { gate: "Ні — спершу розмови", limit: "До N на день", open: "Без обмеження" };
let contactPolicies = {};
/** Денна ємність лідгенів: { capacity: { email: n }, defaultCapacity }. */
let pingCapacity = { capacity: {}, replyHold: {}, defaultCapacity: 30 };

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
}

/** Двоє-троє варіантів кнопками в рядок — замість випадного списку (власник 30.11). */
function segmentedHtml(options, current, data, { disabled = false } = {}) {
  return `<span class="segmented"${disabled ? ' aria-disabled="true"' : ""}>${options.map(([value, label]) =>
    `<button type="button" class="${value === current ? "is-on" : ""}" ${data}="${escapeAttr(value)}"${disabled ? " disabled" : ""}>${escapeHtml(label)}</button>`).join("")}</span>`;
}

function teamRowHtml(person, selfEmail) {
  const self = person.email === selfEmail;
  const key = String(person.email || "").toLowerCase();
  const name = personDisplayName(person.name, person.email);
  // Один рядок про людину: чому не може увійти, або коли востаннє працювала.
  const fact = person.blocked
    || (person.lastActiveAt ? `активність ${relativeTime(person.lastActiveAt)}` : person.lastSignInAt ? `вхід ${relativeTime(person.lastSignInAt)}` : "ще не заходив");
  const rule = contactPolicies[key] || { mode: "gate" };
  const capacity = pingCapacity.capacity?.[key] ?? pingCapacity.defaultCapacity ?? 30;
  const hold = Boolean(pingCapacity.replyHold?.[key]);
  return `<article class="team-row${person.blocked ? " team-row-outside" : ""}" data-row-email="${escapeAttr(key)}">
    <div class="team-who">
      <strong>${escapeHtml(name || person.email)}${self ? " <em>· ви</em>" : ""}</strong>
      <span>${escapeHtml(name ? `${person.email} · ${fact}` : fact)}</span>
    </div>
    <div class="team-cell" data-label="Роль">${segmentedHtml([["seller", "Продавець"], ["admin", "Адмін"]], person.role, "data-role", { disabled: self })}</div>
    <div class="team-cell team-remove">${person.id && person.signedInHere !== false ? `<button class="icon-button" type="button" data-copy-mcp="${escapeAttr(person.id)}" title="Скопіювати адресу MCP цієї людини" aria-label="Скопіювати адресу MCP ${escapeAttr(person.email)}"><i data-lucide="link"></i></button><button class="icon-button" type="button" data-rotate-mcp="${escapeAttr(person.id)}" data-rotate-email="${escapeAttr(person.email)}" title="Нова адреса MCP: стара перестане працювати" aria-label="Нова адреса MCP ${escapeAttr(person.email)}"><i data-lucide="refresh-cw"></i></button>` : ""}${self ? "" : `<button class="icon-button" type="button" data-remove-user="${escapeAttr(person.id || "")}" data-remove-email="${escapeAttr(person.email)}" title="Прибрати акаунт назовсім" aria-label="Прибрати акаунт ${escapeAttr(person.email)}"><i data-lucide="trash-2"></i></button>`}</div>
  </article>`;
}

async function saveReplyHold(email, replyHold) {
  let note;
  try {
    pingCapacity = await api("/api/today/capacity", { method: "POST", body: JSON.stringify({ email, replyHold }) });
    note = replyHold
      ? `${email}: нерозібрані відповіді тепер займають місце в дні; нагадування понад ємність звірка перенесе далі.`
      : `${email}: відповіді більше не займають місце, день наповнюється до ємності як раніше.`;
  } catch (error) {
    note = error.message || "Не вдалося зберегти.";
  }
  await loadTeamDirectory();
  setText("teamUserNote", note);
}

async function saveCapacity(email, capacity) {
  let note;
  try {
    pingCapacity = await api("/api/today/capacity", { method: "POST", body: JSON.stringify({ email, capacity }) });
    note = `${email}: ${pingCapacity.capacity?.[email] ?? pingCapacity.defaultCapacity} пінгів на день — звірка розкладе решту на наступні робочі дні.`;
  } catch (error) {
    note = error.message || "Не вдалося зберегти.";
  }
  await loadTeamDirectory();
  setText("teamUserNote", note);
}

/** Зберегти й сказати, що тепер діє; рядок пишеться після перечитування списку, бо воно пише туди підсумок. */
async function savePolicy(email, mode, limit) {
  let note;
  try {
    const result = await api("/api/today/new-contact-policy", { method: "POST", body: JSON.stringify({ email, mode, limit }) });
    contactPolicies = result.policies || {};
    const rule = contactPolicies[email];
    note = `${email}: ${rule ? (rule.mode === "limit" ? `до ${rule.limit} нових на день, навіть коли є розмови` : "нові контакти без обмеження") : "нові контакти — лише коли розмови розібрано"}.`;
  } catch (error) {
    note = error.message || "Не вдалося зберегти.";
  }
  await loadTeamDirectory();
  setText("teamUserNote", note);
}

/**
 * Адміністратор бачить усю базу CRM. Усі, одним списком: ті, кого CRM не пускає,
 * стоять у кінці й підписані чому, але вони тут — список користувачів, який
 * когось не показує, змушує шукати зниклих деінде.
 */
function renderTeamDirectory(directory, selfEmail) {
  setHtml("teamUserList", directory.people.map((person) => teamRowHtml(person, selfEmail)).join(""));
  const total = directory.people.length;
  const blocked = total - directory.canSignIn;
  setText("teamUserNote", `${total} ${uaPlural(total, "людина", "людини", "людей")}${blocked ? ` · ${blocked} ${uaPlural(blocked, "не може", "не можуть", "не можуть")} увійти` : ""}`);
  refreshIcons();
}

async function loadTeamDirectory() {
  const user = authState?.user;
  if (!user || user.role !== "admin") return;
  const selfEmail = String(user.email || "").toLowerCase();
  // Останній список цієї вкладки — одразу, поки CRM відповідає (`app/cache.js`).
  const remembered = recallScreen("team")?.value;
  if (remembered?.people && remembered.selfEmail === selfEmail) renderTeamDirectory(remembered, selfEmail);
  try {
    const [directory, policy, capacity] = await Promise.all([
      api("/api/account/directory"),
      api("/api/today/new-contact-policy").catch(() => ({ policies: {} })),
      api("/api/today/capacity").catch(() => ({ capacity: {}, replyHold: {}, defaultCapacity: 30 }))
    ]);
    contactPolicies = policy.policies || {};
    pingCapacity = capacity;
    renderTeamDirectory(directory, selfEmail);
    rememberScreen("team", { ...directory, selfEmail });
  } catch (error) {
    // Список приходить із Supabase; без нього тут було б порожньо, і про це
    // сказано, а не промовчано.
    setHtml("teamUserList", "");
    setText("teamUserNote", `Список команди зараз недоступний: ${error.message}`);
  }
  refreshIcons();
}

export async function loadSettingsScreen() {
  renderAccount();
  renderChatgpt();
  await Promise.all([loadTeamDirectory(), loadChatgpt(), loadMcpLog()]);
}

async function removeTeamUser(button) {
  button.disabled = true;
  try {
    const result = await api("/api/account/users/remove", {
      method: "POST",
      body: JSON.stringify({ userId: button.dataset.removeUser, email: button.dataset.removeEmail })
    });
    await loadTeamDirectory();
    // Рядок у CRM цей застосунок не чіпає: то чужа система обліку. Якщо він
    // лишився — про це сказано прямо, бо піввидалення, про яке мовчать, потім
    // виглядає як «воно не спрацювало». Нотатка пишеться після перечитування
    // списку, бо перечитування пише в той самий рядок свій підсумок.
    setText("teamUserNote", result.crmProfileRemains
      ? `Акаунт ${result.email || ""} прибрано. Рядок у CRM лишився — прибери його там, якщо він більше не потрібен.`
      : `Акаунт ${result.email || ""} прибрано.`);
  } catch (error) {
    setText("teamUserNote", error.message || "Не вдалося прибрати акаунт.");
    button.disabled = false;
  }
  refreshIcons();
}

document.getElementById("teamUserList")?.addEventListener("change", (event) => {
  const capacity = event.target.closest("[data-capacity-email]");
  if (capacity?.dataset?.capacityEmail) return void saveCapacity(capacity.dataset.capacityEmail, Number(capacity.value));
  const limit = event.target.closest("[data-policy-limit]");
  if (limit?.dataset?.policyLimit) return void savePolicy(limit.dataset.policyLimit, "limit", Number(limit.value));
});

// Роль, «нові, коли є розмови» й «відповіді в дні» — кнопками, без випадних списків (30.11).
document.getElementById("teamUserList")?.addEventListener("click", async (event) => {
  // Єдина незворотна кнопка в цьому списку, тож вона питає — і питає адресою,
  // а не «ви впевнені?»: підтверджувати треба те, що саме зникне.
  const copy = event.target.closest("[data-copy-mcp]");
  if (copy?.dataset?.copyMcp) {
    try {
      const { links, person } = await api(`/api/account/tokens?user=${encodeURIComponent(copy.dataset.copyMcp)}`);
      const url = links?.[0]?.key ? chatgptUrl(links[0].key) : "";
      if (!url) throw new Error("Адреси немає.");
      try { await navigator.clipboard.writeText(url); } catch { window.prompt("Адреса MCP", url); }
      setText("teamUserNote", `Адресу MCP ${person} скопійовано. Дії з нею журнал запише на ${person}.`);
    } catch (error) {
      setText("teamUserNote", error.message || "Не вдалося скопіювати.");
    }
    return;
  }
  // Засвічену адресу (передали в чат) адмін замінює сам: стара гасне, нова лише в буфері (02.12).
  const rotate = event.target.closest("[data-rotate-mcp]");
  if (rotate?.dataset?.rotateMcp) {
    const email = rotate.dataset.rotateEmail || "цієї людини";
    if (!window.confirm(`Нова адреса MCP для ${email}? Стара перестане працювати одразу, і ChatGPT чи Claude з нею треба буде підключити заново.`)) return;
    try {
      const { links, person } = await api(`/api/account/tokens?user=${encodeURIComponent(rotate.dataset.rotateMcp)}`, { method: "POST", body: JSON.stringify({}) });
      const url = links?.[0]?.key ? chatgptUrl(links[0].key) : "";
      if (url) { try { await navigator.clipboard.writeText(url); } catch { window.prompt("Нова адреса MCP", url); } }
      setText("teamUserNote", `Адресу MCP ${person} замінено: стара вже не працює${url ? ", нову скопійовано" : ""}.`);
    } catch (error) {
      setText("teamUserNote", error.message || "Не вдалося замінити адресу.");
    }
    return;
  }
  const remove = event.target.closest("[data-remove-user]");
  if (remove) {
    const email = remove.dataset.removeEmail || "цей акаунт";
    if (!window.confirm(`Прибрати акаунт ${email} назовсім? Це не відкотити.`)) return;
    return void removeTeamUser(remove);
  }
  const row = event.target.closest("[data-row-email]");
  if (!row) return;
  const email = row.dataset.rowEmail;
  const policy = event.target.closest("[data-policy]");
  if (policy) return void savePolicy(email, policy.dataset.policy, Number(contactPolicies[email]?.limit) || 5);
  const hold = event.target.closest("[data-hold]");
  if (hold) return void saveReplyHold(email, hold.dataset.hold === "1");
  const role = event.target.closest("[data-role]");
  if (!role || role.classList.contains("is-on")) return;
  for (const button of row.querySelectorAll("[data-role]")) button.disabled = true;
  try {
    await api("/api/account/role", { method: "POST", body: JSON.stringify({ email, role: role.dataset.role }) });
  } catch (error) {
    setText("teamUserNote", error.message);
  }
  await loadTeamDirectory();
});


document.getElementById("accountPasswordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  // Форма береться до першого await: після нього currentTarget уже null, і
  // форма, що щойно змінила пароль, падала на reset() замість того, щоб сказати
  // «Пароль змінено».
  const form = event.currentTarget;
  const password = document.getElementById("accountPasswordInput").value;
  if (password !== document.getElementById("accountPasswordConfirmInput").value) {
    setUiNotice("Паролі не збігаються.");
    renderTopbar();
    return;
  }
  try {
    await api("/api/account/password", { method: "POST", body: JSON.stringify({ password }) });
    form.reset();
    setUiNotice("Пароль змінено.");
  } catch (error) {
    setUiNotice(error.message || "Не вдалося змінити пароль.");
  }
  renderTopbar();
});

document.getElementById("teamUserForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  // Те саме, що з паролем: форма береться до await.
  const form = event.currentTarget;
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
    setAuthState(await api("/api/auth/status"));
    setUiNotice(result.existingAccount
      ? "Наявний робочий акаунт додано. Продавець заходить своїм поточним паролем або відновлює його."
      : "Акаунт продавця створено.");
    render();
    // Новий користувач має з'явитися в списку одразу, а не після повернення на екран.
    await loadTeamDirectory();
  } catch (error) {
    setUiNotice(error.message || "Не вдалося створити акаунт.");
    renderTopbar();
  }
});

/* ── ChatGPT і Claude (власник 27.11, 30.11): у кожної людини — своя постійна адреса для кожного,
   завжди видно; «Нова адреса» — старий ключ перестає працювати. Повідомлення йдуть через чергу агента. */
const chatgpt = { links: [], error: "", busy: "", loaded: false };
// Два речення, що з адресою робити (власник 30.11).
const MCP_HINT = "Додайте цю адресу як власний конектор (MCP) у ChatGPT чи Claude — без автентифікації, ключ уже в адресі. Після цього в чаті можна попросити показати розмови LinkedIn і написати людям: повідомлення стане в чергу акаунта, і агент надішле його сам.";

function chatgptUrl(key) {
  return `${window.location.origin}/mcp?key=${key}`;
}

function renderChatgpt() {
  const body = document.getElementById("chatgptBody");
  if (!body) return;
  if (!chatgpt.loaded) {
    body.innerHTML = '<div class="settings-row"><span class="settings-label">MCP</span><span class="settings-note">Завантажую адресу…</span></div>';
    return;
  }
  body.innerHTML = chatgpt.links.map((link) => `<div class="settings-row">
      <span class="settings-label">${escapeHtml(link.label)}</span>
      <div class="chatgpt-link">
        <input type="text" readonly value="${escapeAttr(chatgptUrl(link.key))}" data-link-input="${escapeAttr(link.client)}" aria-label="Адреса MCP" />
        <button type="button" class="primary-button" data-chatgpt="copy" data-client="${escapeAttr(link.client)}">Копіювати</button>
        <button type="button" class="text-button" data-chatgpt="rotate" data-client="${escapeAttr(link.client)}" ${chatgpt.busy === link.client ? "disabled" : ""} title="Нова адреса — стара перестане працювати">Нова адреса</button>
        ${link.lastUsedAt ? `<span class="settings-note">працював ${escapeHtml(relativeTime(link.lastUsedAt))}</span>` : ""}
        <p class="settings-note chatgpt-hint">${escapeHtml(MCP_HINT)}</p>
      </div>
    </div>`).join("") + (chatgpt.error ? `<p class="chatgpt-error">${escapeHtml(chatgpt.error)}</p>` : "");
}

async function loadChatgpt() {
  try {
    chatgpt.links = (await api("/api/account/tokens")).links || [];
    chatgpt.error = "";
  } catch (error) {
    chatgpt.error = error?.message || "Адреси не вдалося прочитати.";
  }
  chatgpt.loaded = true;
  renderChatgpt();
}

document.getElementById("chatgptBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-chatgpt]");
  if (!button) return;
  const client = button.dataset.client;
  if (button.dataset.chatgpt === "copy") {
    const input = document.querySelector(`[data-link-input="${client}"]`);
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand?.("copy"); }
    button.textContent = "Скопійовано";
    return;
  }
  if (!window.confirm("Створити нову адресу? Стара одразу перестане працювати — у конекторі її треба буде замінити.")) return;
  chatgpt.busy = client;
  renderChatgpt();
  try {
    chatgpt.links = (await api("/api/account/tokens", { method: "POST", body: JSON.stringify({ client }) })).links || [];
    chatgpt.error = "";
  } catch (error) {
    chatgpt.error = error?.message || "Не вийшло.";
  } finally {
    chatgpt.busy = "";
    renderChatgpt();
  }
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
  rotated_key: "замінив"
};

async function loadMcpLog() {
  const panel = document.getElementById("mcpLogPanel");
  if (!panel) return;
  panel.hidden = authState?.user?.role !== "admin";
  if (panel.hidden) return;
  let entries = [];
  try {
    entries = (await api("/api/account/mcp-log")).entries || [];
  } catch (error) {
    setText("mcpLogNote", error.message || "Журнал не вдалося прочитати.");
    return;
  }
  const writes = entries.filter((entry) => entry.tool === "send_message" || entry.tool === "send_first_message");
  setText("mcpLogNote", entries.length ? `${entries.length} дій, з них ${writes.length} повідомлень` : "ще нічого не робили");
  const when = (iso) => new Date(iso).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  setHtml("mcpLogList", entries.slice(0, 100).map((entry) => `<div class="mcp-log-row${entry.ok ? "" : " is-bad"}">
    <span class="mcp-log-when">${escapeHtml(when(entry.at))}</span>
    <span class="mcp-log-who">${escapeHtml(entry.name || entry.email || "")}</span>
    <span class="mcp-log-what">${escapeHtml(MCP_TOOL_UA[entry.tool] || entry.tool)}${entry.text ? `: «${escapeHtml(entry.text)}»` : ""}${entry.tool === "copied_key" || entry.tool === "rotated_key" ? ` ${escapeHtml(entry.note || "")}` : ""}${entry.ok ? "" : ` — ${escapeHtml(entry.note || "не вдалося")}`}</span>
  </div>`).join(""));
}
