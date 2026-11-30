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
    <div class="team-cell" data-label="Пінгів на день"><input type="number" min="5" max="200" step="1" value="${escapeAttr(capacity)}" data-capacity-email="${escapeAttr(key)}" aria-label="Пінгів на день"></div>
    <div class="team-cell team-policy" data-label="Нові, коли є розмови">
      ${segmentedHtml([["gate", "Ні"], ["limit", "До N"], ["open", "Так"]], rule.mode, "data-policy")}
      ${rule.mode === "limit" ? `<input type="number" min="1" max="100" step="1" value="${escapeAttr(rule.limit || 5)}" data-policy-limit="${escapeAttr(key)}" aria-label="Скільки нових на день">` : ""}
    </div>
    <div class="team-cell" data-label="Відповіді в дні">
      <button type="button" class="settings-toggle ${hold ? "is-on" : ""}" role="switch" aria-checked="${hold}" data-hold="${hold ? "0" : "1"}" title="Нерозібрана відповідь займає місце в дні лідгена, доки її не розберуть" aria-label="Відповіді займають місце в дні"><span></span></button>
    </div>
    <div class="team-cell team-remove">${self ? "" : `<button class="icon-button" type="button" data-remove-user="${escapeAttr(person.id || "")}" data-remove-email="${escapeAttr(person.email)}" title="Прибрати акаунт назовсім" aria-label="Прибрати акаунт ${escapeAttr(person.email)}"><i data-lucide="trash-2"></i></button>`}</div>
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
  await Promise.all([loadTeamDirectory(), loadChatgpt()]);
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

/* ── ChatGPT (власник 27.11: «щоб чат гпт підключався до оутбаун і мав можливість писати листи
   людям через лінкедин … дати таку можливість Богдану»). Особистий ключ — це сама людина: ChatGPT
   бачить її розмови LinkedIn і пише з акаунтів, які вона веде; повідомлення йдуть через чергу агента. */
const chatgpt = { tokens: null, fresh: "", error: "", busy: false, loaded: false };

function chatgptUrl(key) {
  return `${window.location.origin}/mcp?key=${key}`;
}

function renderChatgpt() {
  const body = document.getElementById("chatgptBody");
  if (!body) return;
  const tokens = chatgpt.tokens || [];
  const when = (iso) => new Date(iso).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  body.innerHTML = `
    <p class="settings-note">Пише людям у LinkedIn з ваших акаунтів — через чергу агента, з тими самими лімітами.</p>
    ${chatgpt.fresh ? `<div class="chatgpt-fresh">
      <div class="chatgpt-copy"><input type="text" readonly value="${escapeHtml(chatgptUrl(chatgpt.fresh))}" id="chatgptUrlInput" aria-label="Адреса для ChatGPT" /><button type="button" class="primary-button" data-chatgpt="copy">Копіювати</button></div>
      <p class="settings-note">У ChatGPT: Налаштування → Конектори → Створити, вставте адресу, автентифікація — «Немає». Адресу показано один раз.</p>
    </div>` : ""}
    ${chatgpt.error ? `<p class="chatgpt-error">${escapeHtml(chatgpt.error)}</p>` : ""}
    ${tokens.length ? `<ul class="chatgpt-tokens">${tokens.map((token) => `<li><span>Підключено ${escapeHtml(when(token.createdAt))}${token.lastUsedAt ? ` · працював ${escapeHtml(relativeTime(token.lastUsedAt))}` : ""}</span><button type="button" class="text-button" data-chatgpt="revoke" data-id="${escapeHtml(token.id)}">Відкликати</button></li>`).join("")}</ul>` : ""}
    ${chatgpt.fresh ? "" : `<button type="button" class="${tokens.length ? "text-button" : "primary-button"}" data-chatgpt="create" ${chatgpt.busy || !chatgpt.loaded ? "disabled" : ""}>${tokens.length ? "Нова адреса" : "Підключити ChatGPT"}</button>`}`;
}

async function loadChatgpt() {
  try {
    chatgpt.tokens = (await api("/api/account/tokens")).tokens || [];
    chatgpt.error = "";
  } catch (error) {
    chatgpt.error = error?.message || "Ключі не вдалося прочитати.";
  }
  chatgpt.loaded = true;
  renderChatgpt();
}


document.getElementById("chatgptBody")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-chatgpt]");
  if (!button) return;
  const act = button.dataset.chatgpt;
  if (act === "copy") {
    const input = document.getElementById("chatgptUrlInput");
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand?.("copy"); }
    button.textContent = "Скопійовано";
    return;
  }
  chatgpt.busy = true;
  chatgpt.error = "";
  renderChatgpt();
  try {
    if (act === "create") {
      const answer = await api("/api/account/tokens", { method: "POST", body: JSON.stringify({ label: "ChatGPT" }) });
      chatgpt.fresh = answer.token;
      chatgpt.tokens = answer.tokens || [];
    } else if (act === "revoke") {
      if (!window.confirm("Відкликати ключ? ChatGPT, підключений із ним, одразу втратить доступ.")) return;
      chatgpt.tokens = (await api(`/api/account/tokens?id=${encodeURIComponent(button.dataset.id)}`, { method: "DELETE" })).tokens || [];
      chatgpt.fresh = "";
    }
  } catch (error) {
    chatgpt.error = error?.message || "Не вийшло.";
  } finally {
    chatgpt.busy = false;
    renderChatgpt();
  }
});
