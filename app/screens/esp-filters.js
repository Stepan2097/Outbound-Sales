// Пошта (ESP 6): чорний список, фільтр країн і перевірка списку — у «Лідах» →
// «Чорний список» (власник 05.11: «зроби десь розділ чорний список і хай там вони
// всі будуть»): усі виключення, за причиною, з пошуком, — не перші 50.
//
// Перед кожним листом — не лише при завантаженні — його отримувач проходить
// перевірки: глобальні виключення назавжди (відписки, «ні», hard bounce, скарги,
// клієнти, партнери), верифікація не старша 30 днів, без catch-all, службових
// адрес і пошти Apple, лише пошта на Google, країна не з виключених, і є джерело
// з датою. Тут видно виключення й країни, а вставлений список можна перевірити
// до того, як людей додадуть у кампанію: хто піде, хто ніколи, хто чекає даних.

import { api, escapeAttr, escapeHtml, onScreen, refreshIcons } from "../core.js";

onScreen("leads", { open: () => void loadEspFilters(), warm: () => ["/api/esp/filters"] });

// ESP 17: a person erased on their own request stays excluded by a hash — not a category to pick by hand.
const CATEGORY_EXTRA = { erased: "видалено на прохання людини" };

export const espFiltersState = { data: null, error: "", notice: "", busy: false, check: null, checkText: "", search: "" };
// Clients first: the reason the list was asked for.
const CATEGORY_ORDER = ["client", "partner", "no", "unsubscribed", "complaint", "hard_bounce", "erased"];

function blacklistHtml() {
  const { exclusions = [], categories = {} } = espFiltersState.data || {};
  if (!exclusions.length) return '<p class="esp-subtle">Чорний список порожній. Відписки й hard bounce потрапляють сюди самі.</p>';
  const query = espFiltersState.search.trim().toLowerCase();
  const shown = query ? exclusions.filter((row) => `${row.key} ${row.note || ""}`.toLowerCase().includes(query)) : exclusions;
  if (!shown.length) return `<p class="esp-subtle">У чорному списку немає «${escapeHtml(query)}».</p>`;
  const groups = new Map();
  for (const row of shown) groups.set(row.category, [...(groups.get(row.category) || []), row]);
  const rank = (category) => (CATEGORY_ORDER.includes(category) ? CATEGORY_ORDER.indexOf(category) : CATEGORY_ORDER.length);
  // A whole domain — a company — before single addresses, each in alphabetical order.
  const order = (a, b) => (b.key.startsWith("@") - a.key.startsWith("@")) || a.key.localeCompare(b.key);
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([category, rows]) => `
    <details class="esp-blacklist-group" open>
      <summary><strong>${escapeHtml(categories[category] || CATEGORY_EXTRA[category] || category)}</strong> <span class="esp-subtle">${rows.length}</span></summary>
      <div class="esp-list">${rows.sort(order).map((row) => `<div class="esp-row"><div class="esp-row-main">
        <strong>${escapeHtml(row.key)}</strong>${row.key.startsWith("@") ? ' <span class="pill tone-muted">уся компанія</span>' : ""}
        ${row.note ? `<span class="esp-subtle">${escapeHtml(row.note)}</span>` : ""}
        <span class="esp-subtle">${escapeHtml(row.actor || "")} · ${escapeHtml(new Date(row.at).toLocaleDateString())}</span>
      </div></div>`).join("")}</div>
    </details>`).join("");
}

export async function loadEspFilters() {
  try {
    espFiltersState.data = await api("/api/esp/filters", { stale: true });
    espFiltersState.error = "";
  } catch (error) {
    espFiltersState.error = error?.message || "Фільтри пошти не прочиталися.";
  }
  renderEspFilters();
}

function espCheckRowsHtml(results) {
  return results.map((row) => {
    const tone = row.ok ? "tone-live" : row.refused ? "tone-bad" : "tone-warn";
    const word = row.ok ? "піде" : row.refused ? "ніколи" : "чекає";
    return `<tr>
      <td>${escapeHtml(row.email)}</td>
      <td>${escapeHtml([row.name, row.company].filter(Boolean).join(" · "))}</td>
      <td><span class="pill ${tone}">${word}</span></td>
      <td>${escapeHtml(row.ok ? "усі перевірки пройдено" : row.label)}${row.detail && !row.ok ? `<span class="esp-subtle"> — ${escapeHtml(row.detail)}</span>` : ""}</td>
    </tr>`;
  }).join("");
}

export function renderEspFilters() {
  const root = document.getElementById("espFiltersBody");
  if (!root) return;
  const state = espFiltersState;
  if (state.error && !state.data) { root.innerHTML = `<div class="empty-state">${escapeHtml(state.error)}</div>`; return; }
  if (!state.data) { root.innerHTML = '<div class="empty-state">Читаємо фільтри пошти...</div>'; return; }
  const { exclusions = [], countries = [], categories = {}, verificationMaxDays = 30, canExclude, canSetCountries } = state.data;

  const check = state.check ? `
    <p class="esp-subtle">Піде: <b>${state.check.counts.ok}</b> · ніколи: <b>${state.check.counts.refused}</b> · чекає даних: <b>${state.check.counts.waiting}</b>${state.check.rejected.length ? ` · рядків без адреси: <b>${state.check.rejected.length}</b>` : ""}</p>
    <div class="table-wrap"><table class="esp-matrix esp-check-table"><thead><tr><th>Адреса</th><th>Хто</th><th>Чи піде</th><th>Чому</th></tr></thead>
      <tbody>${espCheckRowsHtml(state.check.results)}</tbody></table></div>` : "";

  root.innerHTML = `
    ${state.notice ? `<p class="esp-notice ${state.error ? "is-bad" : ""}">${escapeHtml(state.notice)}</p>` : ""}
    <h3 class="esp-title">Чорний список · ${exclusions.length}</h3>
    ${canExclude ? `<form class="esp-form" id="espExcludeForm">
      <input name="key" placeholder="ivan@acme.com або @acme.com (уся компанія)" required />
      <select name="category">${Object.entries(categories).map(([key, label]) => `<option value="${escapeAttr(key)}">${escapeHtml(label)}</option>`).join("")}</select>
      <input name="note" placeholder="Нотатка (необов'язково)" />
      <button type="submit"><i data-lucide="ban"></i><span>Додати в чорний список</span></button>
    </form>` : ""}
    <input class="esp-blacklist-search" id="espBlacklistSearch" type="search" placeholder="Пошук: адреса, домен, нотатка" value="${escapeAttr(state.search)}" />
    <div id="espBlacklist">${blacklistHtml()}</div>

    <p class="esp-subtle">Перед кожним листом: виключення, верифікація не старша ${verificationMaxDays} днів, без catch-all, службових адрес (abuse@, postmaster@, admin@…) і @icloud.com, лише пошта на Google, країна не з виключених, є джерело й дата.</p>

    <h3 class="esp-title">Перевірити список</h3>
    <form class="esp-leads-check" id="espLeadsCheckForm">
      <textarea name="text" rows="5" placeholder="email,name,company,country,source,source_date,verification,verified_at&#10;olena@northwind.co.uk,Olena,Northwind,UK,Apollo,2026-10-01,valid,2026-10-05">${escapeHtml(state.checkText)}</textarea>
      <button type="submit"${state.busy ? " disabled" : ""}><i data-lucide="list-checks"></i><span>${state.busy ? "Перевіряю..." : "Перевірити"}</span></button>
    </form>
    ${check}

    <h3 class="esp-title">Виключені країни</h3>
    ${canSetCountries
      ? `<form class="esp-form" id="espCountriesForm"><input name="countries" value="${escapeAttr(countries.join(", "))}" placeholder="DE, PL, AT" /><button type="submit"><i data-lucide="save"></i><span>Зберегти</span></button></form>
         <p class="esp-subtle">Зараз: ${escapeHtml(countries.join(", ") || "жодної")}. PL, AT, DK, CZ, ES, IT, NL, CA — за рішенням після юриста. Людина без країни не йде.</p>`
      : `<p>${escapeHtml(countries.join(", ") || "жодної")}</p><p class="esp-subtle">Список міняє адміністратор.</p>`}`;
  refreshIcons();
}

document.getElementById("espFiltersBody")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form).entries());
  const state = espFiltersState;
  try {
    if (form.id === "espLeadsCheckForm") {
      state.checkText = values.text || "";
      state.busy = true;
      renderEspFilters();
      state.check = await api("/api/esp/leads/check", { method: "POST", body: JSON.stringify({ text: state.checkText }) });
      state.notice = "";
    } else if (form.id === "espExcludeForm") {
      const payload = await api("/api/esp/exclusions", { method: "POST", body: JSON.stringify(values) });
      state.notice = payload.unchanged ? `${values.key} уже в чорному списку.` : `${values.key} — у чорному списку назавжди.`;
      await loadEspFilters();
    } else if (form.id === "espCountriesForm") {
      const payload = await api("/api/esp/filters/countries", { method: "POST", body: JSON.stringify({ countries: values.countries }) });
      state.notice = payload.unchanged ? "Список той самий." : `Виключені країни: ${payload.countries.join(", ") || "жодної"}.`;
      await loadEspFilters();
    }
    state.error = "";
  } catch (error) {
    state.error = error?.message || "Не вдалося.";
    state.notice = state.error;
  } finally {
    state.busy = false;
    renderEspFilters();
  }
});

// The search redraws the list only, so the field keeps its focus.
document.getElementById("espFiltersBody")?.addEventListener("input", (event) => {
  if (event.target.id !== "espBlacklistSearch") return;
  espFiltersState.search = event.target.value;
  const list = document.getElementById("espBlacklist");
  if (list) list.innerHTML = blacklistHtml();
});
