// «Звіт команди → Місяць» (Степан 23.12, таск 078df3ae; макет Б, Павло 24.12): спершу ціль і
// оплати кожного продавця, тоді місяці, шлях лідів, оплати й дзвінки. Малює work.js у своєму
// корені; тут — розмітка, форми й дії. Числа й права — сервер (/api/sales, triage/sales-api.mjs).

import { answerTurn, api, escapeAttr, escapeHtml, uaPlural } from "../core.js";
import { segmentedHtml } from "../controls.js";

const PRODUCTS = [["knowledge_base", "Knowledge Base"], ["mentorship", "Mentorship"], ["other", "Інше"]];
const REVIEW = { repeat: "цей клієнт уже платив", shared: "лід спільний", fx: "оплата не в доларах" };
const OUTCOMES = [["held", "Проведено"], ["canceled", "Скасовано"], ["no_show", "Не прийшов"]];
const HISTORY = { recorded: "записано", edited: "виправлено", confirmed: "підтверджено", rejected: "відхилено", pending: "повернуто на перевірку", refund: "повернення" };
const STEPS = { written: "Кому написали", replied: "Хто відповів", qualified: "Кваліфіковані", booked: "Кому призначено дзвінок" };
const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"];

const sales = { month: "", user: "", product: "", chart: "revenue", data: null, error: "", loading: false, form: null, list: null, history: null, busy: "", problem: "" };
let draw = () => {};
const turn = answerTurn();

const warsawDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shiftMonth = (month, count) => { const [year, number] = month.split("-").map(Number); return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7); };
const monthNow = () => warsawDay().slice(0, 7);
const viewMonth = () => sales.month || monthNow();
const monthDate = (month) => new Date(`${month}-01T12:00:00Z`);
const monthWord = (month) => { const word = monthDate(month).toLocaleDateString("uk-UA", { month: "long", year: "numeric", timeZone: "UTC" }).replace(" р.", ""); return word[0].toUpperCase() + word.slice(1); };
const monthShort = (month) => monthDate(month).toLocaleDateString("uk-UA", { month: "short", timeZone: "UTC" }).replace(".", "");
const dayShort = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const usd = (value) => `$${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Number(value || 0)) ? 0 : 2, maximumFractionDigits: 2 })}`;
const people = (count) => uaPlural(count, "людина", "людини", "людей");
const personOf = (id) => sales.data?.people.find((row) => row.id === id);
const productName = (key) => PRODUCTS.find(([value]) => value === key)?.[1] || "Інше";

const monthPath = () => `/api/sales/month?${new URLSearchParams({ month: viewMonth(), ...(sales.user ? { user: sales.user } : {}) })}`;

export async function loadSales(render, { quiet = false } = {}) {
  if (render) draw = render;
  const mine = turn.next();
  sales.loading = !quiet;
  if (!quiet) draw();
  try {
    const data = await api(monthPath());
    if (!turn.is(mine)) return;
    sales.data = data;
    sales.error = "";
  } catch (error) {
    if (!turn.is(mine)) return;
    sales.error = error.message || "немає відповіді";
  }
  sales.loading = false;
  draw();
}

// ── Розмітка ────────────────────────────────────────────────────────────────

export function salesToolbarHtml() {
  const month = viewMonth();
  const who = sales.data?.admin ? `<label class="work-user"><span>Хто</span><select id="salesUser" data-sales-pick="user"><option value="">Уся команда</option>${(sales.roster || sales.data.people).map((row) => `<option value="${escapeAttr(row.id)}" ${row.id === sales.user ? "selected" : ""}>${escapeHtml(row.name)}</option>`).join("")}</select></label>` : "";
  return `<div class="sales-when">
      <button type="button" class="icon-button" data-sales="prev" title="Попередній місяць" aria-label="Попередній місяць"><i data-lucide="chevron-left"></i></button>
      <input type="month" data-sales-pick="month" value="${month}" max="${monthNow()}" aria-label="Місяць" />
      <button type="button" class="icon-button" data-sales="next" title="Наступний місяць" aria-label="Наступний місяць" ${month >= monthNow() ? "disabled" : ""}><i data-lucide="chevron-right"></i></button>
    </div>${who}
    <button type="button" class="primary-button" data-sales="add" ${sales.data?.ready ? "" : "disabled"}><i data-lucide="plus"></i><span>Додати оплату</span></button>`;
}

const STATE = {
  hit: () => ["is-hit", "circle-check", "Ціль виконано"],
  min: (stand) => ["is-min", "circle-dot", `Мінімум є, до цілі ${usd(stand.toTarget)}`],
  below: (stand) => ["is-below", "triangle-alert", `Нижче мінімуму, бракує ${usd(stand.toMin)}`]
};

/** Смуга до цілі з двома позначками: мінімум і ціль. Суцільне — підтверджено, штрихи — чекає. */
function progressHtml({ money, stand }) {
  const scale = Math.max(stand.target * 1.5, money.confirmed + money.pending);
  const at = (value) => `${Math.max(0, Math.min(100, (value / scale) * 100)).toFixed(2)}%`;
  const label = `Підтверджено ${usd(money.confirmed)}, ${stand.percent}% цілі. Мінімум ${usd(stand.min)}, ціль ${usd(stand.target)}`;
  return `<div class="sales-progress ${STATE[stand.state](stand)[0]}" role="img" aria-label="${escapeAttr(label)}">
    <div class="sales-track"><i class="sales-fill" style="width:${at(money.confirmed)}"></i>${money.pending ? `<i class="sales-pending" style="left:${at(money.confirmed)};width:${at(money.pending)}"></i>` : ""}<b style="left:${at(stand.min)}"></b><b style="left:${at(stand.target)}"></b></div>
    <div class="sales-marks"><span style="left:${at(stand.min)}">мінімум ${usd(stand.min)}</span><span style="left:${at(stand.target)}">ціль ${usd(stand.target)}</span></div>
  </div>`;
}

const BONUS = { eligible: (stand) => `Умову бонусу ${usd(stand.bonus)} виконано. Виплату вирішує керівник.`, rule: (stand) => `Бонус ${usd(stand.bonus)}: ціль зібрано кількома оплатами, правило ще не затверджено.` };

function personHtml(row, index) {
  const { money, stand, calls, forecast } = row;
  const [tone, icon, word] = stand ? STATE[stand.state](stand) : ["", "", ""];
  const small = [["replied", row.replied, "відповіли"], ["held", calls.held, uaPlural(calls.held, "дзвінок", "дзвінки", "дзвінків")], ["paid", money.paid, uaPlural(money.paid, "клієнт оплатив", "клієнти оплатили", "клієнтів оплатили")]];
  return `<article class="sales-card sales-person" data-key="${escapeAttr(row.id)}">
    <h3><i class="sales-dot" style="background:${COLORS[index] || "var(--faint)"}"></i>${escapeHtml(row.name)}${row.active ? "" : "<small>вже не в команді</small>"}</h3>
    <p class="sales-sum"><b>${usd(money.confirmed)}</b>${stand ? `<span>${stand.percent}% цілі</span>` : ""}</p>
    ${stand ? `<p class="sales-state ${tone}"><i data-lucide="${icon}"></i>${escapeHtml(word)}</p>${progressHtml(row)}` : `<p class="work-muted">На цей місяць цілі немає: вони діють із січня 2027.</p>`}
    ${stand?.state === "below" && !sales.data.partial && !sales.data.future ? '<p class="sales-note">Ризик карних пунктів: вирішує керівник, автоматично нічого не знімається.</p>' : ""}
    ${money.pending ? `<p class="sales-note"><i class="sales-hatch"></i>чекає підтвердження: ${usd(money.pending)}</p>` : ""}
    ${money.notCounted ? `<p class="sales-note">підтверджено, але не в ціль: ${usd(money.notCounted)}</p>` : ""}
    ${money.refunded ? `<p class="sales-note">повернуто: ${usd(money.refunded)}, уже відняте</p>` : ""}
    ${stand && BONUS[stand.bonusState] ? `<p class="sales-note">${BONUS[stand.bonusState](stand)}</p>` : ""}
    ${forecast ? `<p>Прогноз на кінець місяця: <b>${usd(forecast.end)}</b><small>простий темп за ${forecast.elapsed} з ${forecast.days} днів, не обіцянка</small></p>` : sales.data.partial ? '<p class="work-muted">Прогнозу немає, доки немає підтверджених оплат.</p>' : ""}
    <dl class="sales-mini">${small.map(([key, value, label]) => `<div><dt>${label}</dt><dd>${key === "replied" ? `<button type="button" data-sales-people="replied" data-sales-who="${escapeAttr(row.id)}">${value}</button>` : value}</dd></div>`).join("")}</dl>
  </article>`;
}

const peopleShown = () => sales.data.people.filter((row) => row.active || row.money.confirmed || row.money.pending || row.calls.held || sales.data.months.some((month) => month.people[row.id]?.confirmed || month.people[row.id]?.held));

function chartHtml() {
  const { months, target, partial, month: current } = sales.data;
  const shown = peopleShown();
  const money = sales.chart === "revenue";
  const value = (month, id) => { const cell = month.people[id]; return !cell ? 0 : !money ? cell.held : sales.product ? cell.byProduct[sales.product] : cell.confirmed; };
  const lines = money && target && !sales.product ? [[target.min, "мінімум"], [target.target, "ціль"]] : [];
  const top = Math.max(money ? 1000 : 4, ...lines.map(([line]) => line), ...months.flatMap((month) => shown.map((row) => value(month, row.id))));
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000].find((size) => top / size <= 4) || Math.ceil(top / 4);
  const max = Math.ceil(top / step) * step;
  const table = `<table class="sales-table"><caption>${money ? "Підтверджені оплати" : "Проведені дзвінки"} по місяцях</caption><thead><tr><th>Місяць</th>${shown.map((row) => `<th>${escapeHtml(row.name)}</th>`).join("")}</tr></thead><tbody>${months.map((month) => `<tr><td>${escapeHtml(monthWord(month.month))}</td>${shown.map((row) => `<td>${money ? usd(value(month, row.id)) : value(month, row.id)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  return `<section class="sales-card sales-chart ${lines.length ? "has-lines" : ""}">
    <header><h3>По місяцях</h3>${segmentedHtml([["revenue", "Оплати"], ["calls", "Дзвінки"]], sales.chart, "data-sales-chart", { label: "Що показати" })}</header>
    ${shown.length > 1 ? `<p class="sales-legend">${shown.map((row, index) => `<span><i style="background:${COLORS[index] || "var(--faint)"}"></i>${escapeHtml(row.name)}</span>`).join("")}</p>` : ""}
    <div class="sales-plot" aria-hidden="true">
      ${Array.from({ length: Math.round(max / step) + 1 }, (_, index) => `<div class="sales-grid" style="bottom:${(index * step / max) * 100}%"><span>${money ? usd(index * step) : index * step}</span></div>`).join("")}
      ${lines.map(([line, word]) => `<div class="sales-line" style="bottom:${(line / max) * 100}%"><span>${word}<br>${usd(line)}</span></div>`).join("")}
      <div class="sales-columns">${months.map((month) => `<div class="sales-month">${shown.map((row, index) => { const amount = value(month, row.id); return `<i style="height:${(amount / max) * 100}%;background:${COLORS[index] || "var(--faint)"}" title="${escapeAttr(`${monthWord(month.month)} · ${row.name}: ${money ? usd(amount) : amount}`)}">${amount && (!money || shown.length === 1) ? `<b>${money ? usd(amount) : amount}</b>` : ""}</i>`; }).join("")}</div>`).join("")}</div>
    </div>
    <div class="sales-axis" aria-hidden="true">${months.map((month) => `<span>${escapeHtml(monthShort(month.month))}${partial && month.month === current ? "*" : ""}</span>`).join("")}</div>
    ${partial ? `<p class="work-muted">* Місяць неповний: дані до ${dayShort(sales.data.to)}.</p>` : ""}
    <details><summary>Таблицею</summary>${table}</details>
  </section>`;
}

/** Порівняння: неповний місяць — з тими самими числами попереднього. */
function deltaHtml(now, before, format = String) {
  const { prevFrom, prevTo } = sales.data;
  const against = `${dayShort(prevFrom)}–${dayShort(prevTo)}`;
  const diff = now - before;
  return `<em class="work-delta ${diff > 0 ? "is-good" : diff < 0 ? "is-bad" : ""}" title="${escapeAttr(`${against}: ${format(before)}`)}">${diff ? `${diff > 0 ? "▲" : "▼"} ` : ""}було ${escapeHtml(format(before))} за ${against}</em>`;
}

function funnelHtml() {
  const { total, previous, ready } = sales.data;
  const steps = [
    ["written", "Написали", total.written, null],
    ["replied", "Відповіли", total.replied, total.written ? total.repliedToWritten / total.written : null],
    ["qualified", "Кваліфіковані", total.qualified, null],
    ["booked", "Дзвінок призначено", total.booked, total.replied ? total.booked / total.replied : null],
    ["", "Дзвінок проведено", ready ? total.calls.held : null, total.booked ? total.calls.held / total.booked : null],
    ["", "Оплатили", ready ? total.money.paid : null, total.calls.held ? total.money.paid / total.calls.held : null]
  ];
  const most = Math.max(1, ...steps.map(([, , count]) => count || 0));
  const { canceled, no_show: missed, scheduled } = total.calls;
  return `<section class="sales-card"><header><h3>Шлях лідів</h3></header>
    <div class="sales-funnel">${steps.map(([key, label, count, rate]) => `<div><span>${label}</span><div><i style="width:${((count || 0) / most) * 100}%"></i></div>${key && count ? `<button type="button" data-sales-people="${key}" aria-label="${escapeAttr(`${label}: ${count}, відкрити список`)}">${count}</button>` : `<b>${count ?? "немає даних"}</b>`}<em>${rate != null && rate <= 1 && count ? `${Math.round(rate * 100)}%` : ""}</em></div>`).join("")}</div>
    <p class="work-muted">Скасовано ${canceled}, не прийшли ${missed}, попереду ${scheduled}. Числа кроків: усі люди за місяць, як «за період» у «Статистиці». Відсоток відповідей: з тих, кому написали цього місяця; решта: від попереднього кроку.</p>
    <p>Відповіли ${total.replied} ${deltaHtml(total.replied, previous.replied)}</p>
    ${ready ? `<p>Проведено дзвінків ${total.calls.held} ${deltaHtml(total.calls.held, previous.held)}</p>
    <p>Оплати ${usd(total.money.confirmed)} ${deltaHtml(total.money.confirmed, previous.confirmed, usd)}</p>
    ${total.money.average ? `<p class="work-muted">Середня оплата клієнта ${usd(total.money.average)}${total.calls.held ? `, на один проведений дзвінок ${usd(total.money.confirmed / total.calls.held)}` : ""}.</p>` : ""}` : ""}
  </section>`;
}

function weeksHtml() {
  const { weeks, ready } = sales.data;
  if (weeks.length < 2) return "";
  const block = (key, title) => {
    const most = Math.max(1, ...weeks.map((week) => week[key]));
    return `<div><h4>${title}</h4><div class="sales-weeks">${weeks.map((week) => `<div><b>${week[key]}</b><i style="height:${(week[key] / most) * 56}px"></i><small>${Number(week.from.slice(8))}–${Number(week.to.slice(8))}</small></div>`).join("")}</div></div>`;
  };
  return `<section class="sales-card"><header><h3>По тижнях</h3></header><div class="sales-trends">${block("replied", "Відповіли")}${block("booked", "Призначено дзвінків")}${ready ? block("held", "Проведено дзвінків") : ""}</div>${sales.data.partial ? '<p class="work-muted">Останній тиждень неповний.</p>' : ""}</section>`;
}

const STATUS = { pending: ["is-wait", "Чекає керівника"], confirmed: ["is-ok", "Підтверджено"], rejected: ["is-off", "Відхилено"] };

function paymentHtml(row) {
  const { admin, me } = sales.data;
  const busy = sales.busy === row.id;
  const [tone, word] = STATUS[row.status];
  const button = (action, label, extra = "") => `<button type="button" ${extra} data-sales-act="${action}" data-sales-id="${escapeAttr(row.id)}" ${busy ? "disabled" : ""}>${label}</button>`;
  const actions = [];
  if (admin && row.status === "pending" && row.ownerId !== me) actions.push(...(row.review.length ? [button("count", "Підтвердити в ціль", 'class="primary-button"'), button("nocount", "Підтвердити, але не в ціль")] : [button("confirm", "Підтвердити", 'class="primary-button"')]), button("reject", "Відхилити"));
  if (row.status === "pending") actions.push(button("edit", "Виправити"));
  if (admin && row.status === "confirmed" && row.net > 0) actions.push(button("refund", "Повернення"));
  if (admin && row.status !== "pending" && !row.refunds.length) actions.push(button("reopen", "На перевірку"));
  actions.push(button("history", "Історія"));
  const sum = row.net !== row.usd ? `<b>${usd(row.net)}</b><small>було ${usd(row.usd)}</small>` : `<b>${usd(row.usd)}</b>${row.currency === "USD" ? "" : `<small>${row.amount} ${escapeHtml(row.currency)}, курс ${row.fxRate}</small>`}`;
  return `<li data-key="${escapeAttr(row.id)}" class="sales-payment">
    <time datetime="${row.paidOn}">${dayShort(row.paidOn)}</time>
    <div><b>${escapeHtml(row.lead)}</b><small>${escapeHtml([personOf(row.ownerId)?.name || row.ownerEmail, productName(row.product), `№ ${row.ref}`].join(" · "))}</small>
      ${row.review.length && row.status !== "rejected" ? `<small class="sales-review">${row.status === "pending" ? "Потрібне рішення" : row.counts ? "Зараховано в ціль" : "Не в ціль"}: ${escapeHtml(row.review.map((key) => REVIEW[key]).join(", "))}</small>` : ""}
      ${row.proof ? `<small>Підтвердження: ${escapeHtml(row.proof)}</small>` : ""}</div>
    <div class="sales-amount">${sum}</div>
    <span class="sales-tag ${tone}">${word}${row.status === "pending" && admin && row.ownerId === me ? ", іншого" : ""}</span>
    <div class="sales-actions">${actions.join("")}</div>
    ${sales.history?.id === row.id ? `<ol class="sales-history">${sales.history.rows ? sales.history.rows.map((entry) => `<li>${escapeHtml(new Date(entry.at).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Warsaw" }))} · ${HISTORY[entry.what] || "змінено"} · ${usd(entry.usd)} · ${escapeHtml(entry.by || "")}</li>`).join("") : `<li>${escapeHtml(sales.history.error || "Читаю…")}</li>`}</ol>` : ""}
  </li>`;
}

function paymentsHtml() {
  const { payments } = sales.data;
  const rows = payments.filter((row) => !sales.product || row.product === sales.product).sort((left, right) => Number(right.status === "pending") - Number(left.status === "pending"));
  return `<section class="sales-card"><header><h3>Оплати</h3>
      <select id="salesProduct" data-sales-pick="product" aria-label="Продукт"><option value="">Усі продукти</option>${PRODUCTS.map(([key, label]) => `<option value="${key}" ${key === sales.product ? "selected" : ""}>${label}</option>`).join("")}</select></header>
    ${sales.product ? '<p class="work-muted">Фільтр діє на оплати й графік. Ціль рахує всі продукти.</p>' : ""}
    ${rows.length ? `<ul class="sales-list">${rows.map(paymentHtml).join("")}</ul>` : '<p class="work-empty">Оплат за цей місяць ще немає.</p>'}
  </section>`;
}

function callsHtml() {
  const { calls } = sales.data;
  const names = { ...Object.fromEntries(OUTCOMES), scheduled: "Попереду" };
  return `<section class="sales-card"><header><h3>Дзвінки</h3><button type="button" data-sales="call">Позначити дзвінок</button></header>
    ${calls.length ? `<ul class="sales-list">${calls.map((row) => `<li data-key="${escapeAttr(row.id)}" class="sales-call"><time datetime="${row.on}">${dayShort(row.on)}</time><div><b>${escapeHtml(row.lead)}</b><small>${escapeHtml(personOf(row.ownerId)?.name || "")}</small></div>
      <select aria-label="${escapeAttr(`Результат дзвінка: ${row.lead}`)}" data-sales-outcome="${escapeAttr(row.id)}" ${sales.busy === row.id || !row.contactId ? "disabled" : ""}>${Object.entries(names).map(([key, label]) => `<option value="${key}" ${key === row.outcome ? "selected" : ""}>${label}</option>`).join("")}</select></li>`).join("")}</ul>` : '<p class="work-empty">CRM знає, кому дзвінок призначено, але не знає, чи він відбувся. Позначте його тут.</p>'}
  </section>`;
}

function listHtml() {
  const { list } = sales;
  if (!list) return "";
  const body = list.error ? `<p class="esp-notice is-bad" role="status">${escapeHtml(list.error)}</p>` : !list.rows ? '<p class="work-empty" role="status">Читаю список…</p>'
    : `<p class="work-muted">${list.total} ${people(list.total)}${list.total > list.rows.length ? `, показано ${list.rows.length} останніх` : ""}</p>
      <ul class="sales-list">${list.rows.map((row, index) => `<li data-key="${escapeAttr(row.contactId || index)}" class="sales-call"><time>${escapeHtml(new Date(row.at).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", timeZone: "Europe/Warsaw" }))}</time><div><b>${escapeHtml(row.name)}</b><small>${escapeHtml(row.company)}</small></div>${row.contactId ? `<span class="sales-actions">${list.step === "booked" ? `<button type="button" data-sales-call-lead="${index}">Чи відбувся</button>` : ""}</span>` : ""}</li>`).join("")}</ul>`;
  return `<section class="sales-card sales-panel" id="salesPanel" tabindex="-1"><header><h3>${STEPS[list.step]}</h3><button type="button" class="icon-button" data-sales="close-list" aria-label="Закрити список"><i data-lucide="x"></i></button></header>${body}</section>`;
}

const field = (name, label, control, hint = "") => `<label class="sales-field" data-key="field-${name}"><span>${label}</span>${control}${hint ? `<small>${hint}</small>` : ""}</label>`;
const input = (name, type, extra = "") => `<input name="${name}" type="${type}" data-sales-field="${name}" value="${escapeAttr(sales.form.values[name] ?? "")}" ${extra} />`;
const select = (name, options) => `<select name="${name}" id="salesField-${name}" data-sales-field="${name}">${options.map(([value, label]) => `<option value="${escapeAttr(value)}" ${String(value) === String(sales.form.values[name] ?? "") ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>`;

function leadPicker() {
  const { form } = sales;
  if (form.lead) return `<p class="sales-lead"><b>${escapeHtml(form.lead.name)}</b> ${escapeHtml(form.lead.company || "")} ${form.edit ? "" : '<button type="button" data-sales="drop-lead">Змінити</button>'}</p>`;
  const found = form.found ? form.found.length ? `<ul class="sales-found">${form.found.map((row, index) => `<li><button type="button" data-sales-lead="${index}"><b>${escapeHtml(row.name)}</b> ${escapeHtml(row.company || "")}</button></li>`).join("")}</ul>` : `<p class="work-muted">${sales.data.admin ? "Нікого не знайдено." : "Серед ваших лідів нікого не знайдено."}</p>` : "";
  return `${field("q", "Лід", input("q", "search", 'autocomplete="off" placeholder="Ім\'я або компанія"'))}${found}`;
}

function formHtml() {
  const { form } = sales;
  if (!form) return "";
  const { values, kind } = form;
  const today = warsawDay();
  const owners = sales.data.admin && !form.edit && form.lead ? field("ownerId", "Хто привів ліда", select("ownerId", [["", "Оберіть"], ...(sales.roster || sales.data.people).map((row) => [row.id, row.name])])) : "";
  let title; let body;
  if (kind === "payment") {
    const foreign = String(values.currency || "USD").toUpperCase() !== "USD";
    title = form.edit ? "Виправити оплату" : "Нова оплата";
    body = `${leadPicker()}${owners}
      ${!form.edit && form.lead?.sales?.length ? field("saleId", "Це нова угода чи ще одна частина", select("saleId", [["", "Нова угода"], ...form.lead.sales.map((sale) => [sale.saleId, `Частина угоди від ${dayShort(sale.on)}, ${productName(sale.product)}`])])) : ""}
      ${field("amount", "Сума, яку заплатив клієнт", input("amount", "number", 'min="0.01" step="0.01" inputmode="decimal" required'))}
      ${field("currency", "Валюта", select("currency", [["USD", "USD"], ["EUR", "EUR"], ["GBP", "GBP"], ["UAH", "UAH"], ["PLN", "PLN"]]))}
      ${foreign ? field("fxRate", "Курс до долара", input("fxRate", "number", 'min="0.000001" step="0.000001" inputmode="decimal" required')) + field("fxSource", "Звідки курс", input("fxSource", "text", 'required maxlength="120"')) : ""}
      ${field("fee", "Комісія, якщо відома", input("fee", "number", 'min="0" step="0.01" inputmode="decimal"'), "Зараз у ціль іде сума до комісії")}
      ${field("paidOn", "Коли прийшли гроші", input("paidOn", "date", `max="${today}" required`))}
      ${field("product", "Продукт", select("product", [["", "Оберіть"], ...PRODUCTS]))}
      ${field("ref", "Номер оплати", input("ref", "text", 'required maxlength="120"'), "З інвойсу, банку чи платіжної системи")}
      ${field("proof", "Підтвердження", input("proof", "text", 'maxlength="500"'), "Посилання або опис")}
      <label class="sales-check"><input type="checkbox" data-sales-field="shared" ${values.shared ? "checked" : ""} /><span>Ліда вели разом з іншою людиною</span></label>`;
  } else if (kind === "call") {
    title = "Дзвінок";
    body = `${leadPicker()}${owners}${field("on", "День дзвінка", input("on", "date", "required"))}${field("outcome", "Результат", select("outcome", [["", "Оберіть"], ...OUTCOMES, ["scheduled", "Попереду"]]))}`;
  } else if (kind === "refund") {
    title = `Повернення: ${form.payment.lead}`;
    body = `${field("amount", "Скільки повернули, USD", input("amount", "number", `min="0.01" max="${form.payment.net}" step="0.01" inputmode="decimal" required`), `Лишилось від оплати ${usd(form.payment.net)}`)}${field("on", "Коли", input("on", "date", `min="${form.payment.paidOn}" max="${today}" required`))}${field("kind", "Що це", select("kind", [["refund", "Повернення"], ["chargeback", "Чарджбек"]]))}<p class="work-muted">Сума зменшить місяць оплати: ${escapeHtml(monthWord(form.payment.paidOn.slice(0, 7)))}.</p>`;
  } else {
    title = "Мінімум, ціль і бонус";
    body = `${field("month", "Діє з місяця", input("month", "month", "required"))}${field("userId", "Для кого", select("userId", [["", "Для всіх"], ...(sales.roster || sales.data.people).map((row) => [row.id, row.name])]))}${field("min", "Мінімум, USD", input("min", "number", 'min="0" step="1" required'))}${field("target", "Ціль, USD", input("target", "number", 'min="1" step="1" required'))}${field("bonus", "Бонус, USD", input("bonus", "number", 'min="0" step="1" required'))}${field("reason", "Чому змінюється", input("reason", "text", 'required maxlength="300"'), "Лишиться в історії")}`;
  }
  return `<form class="sales-card sales-form" id="salesForm" data-key="form-${form.id}" data-sales-form novalidate>
    <header><h3 tabindex="-1">${escapeHtml(title)}</h3><button type="button" class="icon-button" data-sales="close-form" aria-label="Закрити"><i data-lucide="x"></i></button></header>
    <div class="sales-fields">${body}</div>
    ${form.error ? `<p class="esp-notice is-bad" role="alert">${escapeHtml(form.error)}</p>` : ""}
    <button type="submit" class="primary-button" ${form.saving ? "disabled" : ""}>${form.saving ? "Зберігаю…" : form.failed ? "Спробувати ще раз" : "Зберегти"}</button>
  </form>`;
}

function noticeHtml() {
  const { notice } = sales.data;
  if (!notice) return "";
  const lines = notice.kind === "personal" ? notice.body.lines || [] : [`Команда на ${dayShort(notice.tuesday)}: ${usd(notice.body.confirmed)} підтверджено, ${usd(notice.body.pending)} чекають.`, ...(notice.body.people || []).map((row) => `${row.name}: ${usd(row.confirmed)}, дзвінків ${row.held}, відповіли ${row.replied}${row.forecast ? `, прогноз ${usd(row.forecast)}` : ""}.`)];
  return `<section class="sales-card sales-notice" data-key="${escapeAttr(notice.id)}"><header><h3>Вівторковий підсумок</h3><button type="button" data-sales="read" data-sales-id="${escapeAttr(notice.id)}">Прочитано</button></header>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}</section>`;
}

const problemHtml = (words) => `<p class="esp-notice is-bad" role="status">${escapeHtml(words)} <button type="button" data-sales="reload">Повторити</button></p>`;

export function salesHtml() {
  const month = viewMonth();
  const title = `<h2 class="work-title">${escapeHtml(monthWord(month))}${sales.data?.partial && sales.data.month === month ? `, до ${dayShort(sales.data.to)}` : ""}</h2>`;
  // Числа іншого місяця чи людини під новим вибором не стоять.
  const fits = sales.data && sales.data.month === month && (sales.data.admin ? (sales.data.who || "") === sales.user : true);
  if (!fits) return `${title}${sales.error ? problemHtml(`Місяць не прочитався: ${sales.error}`) : '<p class="work-empty" role="status">Читаю місяць…</p>'}`;
  const { data } = sales;
  if (data.admin && !data.who) sales.roster = data.people.map(({ id, name }) => ({ id, name }));
  const shown = peopleShown();
  return `${title}
    ${sales.error ? problemHtml(`Не оновилось: ${sales.error}`) : ""}${sales.problem ? problemHtml(sales.problem) : ""}
    ${data.ready ? "" : '<p class="esp-notice" role="status">Облік оплат і проведених дзвінків ще не увімкнено в базі CRM. Нижче те, що CRM уже рахує.</p>'}
    ${noticeHtml()}${formHtml()}
    ${data.ready ? shown.length ? `<div class="sales-people">${shown.map(personHtml).join("")}</div>` : '<p class="work-empty">За цей місяць тут ще нікого.</p>' : ""}
    ${listHtml()}
    ${data.ready ? chartHtml() : ""}
    <div class="sales-two">${funnelHtml()}${data.ready ? paymentsHtml() : weeksHtml()}</div>
    ${data.ready ? `<div class="sales-two">${callsHtml()}${weeksHtml()}</div>` : ""}
    ${data.ready && data.admin ? '<p><button type="button" data-sales="target">Змінити мінімум і ціль</button></p>' : ""}`;
}

// ── Дії ─────────────────────────────────────────────────────────────────────

const post = (path, body) => api(`/api/sales/${path}`, { method: "POST", body: JSON.stringify(body) });
const newId = () => crypto.randomUUID();

function openForm(form) {
  sales.form = { id: newId(), error: "", ...form };
  draw();
  document.getElementById("salesForm")?.scrollIntoView({ block: "start", behavior: "smooth" });
  document.querySelector("#salesForm h3")?.focus({ preventScroll: true });
}

async function openList(step, who) {
  const list = { step };
  sales.list = list;
  draw();
  document.getElementById("salesPanel")?.scrollIntoView({ block: "start", behavior: "smooth" });
  try {
    const query = new URLSearchParams({ month: viewMonth(), step, ...(who || sales.user ? { user: who || sales.user } : {}) });
    Object.assign(list, await api(`/api/sales/people?${query}`));
  } catch (error) { list.error = error.message; }
  if (sales.list === list) draw();
}

let searchTimer = null;
const searchTurn = answerTurn();
function searchLeads(words) {
  clearTimeout(searchTimer);
  const { form } = sales;
  const mine = searchTurn.next();
  if (words.trim().length < 2) { form.found = null; return draw(); }
  searchTimer = setTimeout(async () => {
    try {
      const { rows } = await api(`/api/sales/leads?${new URLSearchParams({ q: words })}`);
      if (!searchTurn.is(mine) || sales.form !== form) return;
      Object.assign(form, { found: rows, error: "" });
    } catch (error) { if (sales.form === form) form.error = `Пошук не відповів: ${error.message}`; }
    draw();
  }, 300);
}

function pickLead(lead) {
  Object.assign(sales.form, { lead, found: null, error: "" });
  sales.form.values.ownerId = lead.ownerId && (sales.roster || sales.data.people).some((row) => row.id === lead.ownerId) ? lead.ownerId : "";
  draw();
}

/** id запису живе разом із формою: повтор після обриву — той самий запис, а не другий. */
async function submit() {
  const { form } = sales;
  if (form.saving) return;
  const { values } = form;
  const missing = (form.kind === "payment" || form.kind === "call") && !form.lead ? "Оберіть ліда зі списку."
    : sales.data.admin && !form.edit && (form.kind === "payment" || form.kind === "call") && !values.ownerId ? "Оберіть, хто привів ліда." : "";
  if (missing) { form.error = missing; return draw(); }
  Object.assign(form, { saving: true, error: "" });
  draw();
  try {
    if (form.kind === "payment") await post(form.edit ? "payments/edit" : "payments", form.edit ? { ...values, id: form.edit.id, version: form.edit.version } : { ...values, id: form.id, contactId: form.lead.id });
    if (form.kind === "call") await post("calls", { ...values, id: form.id, contactId: form.lead.id });
    if (form.kind === "refund") await post("refunds", { ...values, id: form.id, paymentId: form.payment.id });
    if (form.kind === "target") await post("targets", values);
    if (sales.form === form) sales.form = null;
    // Записане стоїть у своєму місяці: показуємо саме його.
    const day = form.kind === "payment" ? values.paidOn : form.kind === "call" ? values.on : "";
    if (day && day.slice(0, 7) <= monthNow()) sales.month = day.slice(0, 7) === monthNow() ? "" : day.slice(0, 7);
    await loadSales(null, { quiet: true });
  } catch (error) {
    Object.assign(form, { saving: false, failed: true, error: error.message || "Не збереглось." });
    draw();
  }
}

async function act(action, id) {
  const row = sales.data.payments.find((payment) => payment.id === id);
  if (!row || sales.busy) return;
  if (action === "edit") return openForm({ kind: "payment", edit: row, lead: { name: row.lead, company: "" }, values: { amount: row.amount, currency: row.currency, fxRate: row.fxRate, fxSource: row.fxSource || "", fee: row.fee ?? "", paidOn: row.paidOn, product: row.product, ref: row.ref, proof: row.proof || "", note: row.note || "", shared: row.review.includes("shared") } });
  if (action === "refund") return openForm({ kind: "refund", payment: row, values: { amount: row.net, on: warsawDay(), kind: "refund" } });
  if (action === "history") {
    if (sales.history?.id === id) { sales.history = null; return draw(); }
    const history = { id };
    sales.history = history;
    draw();
    try { history.rows = (await api(`/api/sales/payments/history?${new URLSearchParams({ id })}`)).rows; } catch (error) { history.error = error.message; }
    return draw();
  }
  const body = { id, version: row.version, action: action === "count" || action === "nocount" ? "confirm" : action, ...(action === "count" ? { counts: true } : action === "nocount" ? { counts: false } : {}) };
  await change(id, () => post("payments/decide", body));
}

async function change(id, run) {
  Object.assign(sales, { busy: id, problem: "" });
  draw();
  try { await run(); } catch (error) { sales.problem = error.message || "Не збереглось."; }
  sales.busy = "";
  await loadSales(null, { quiet: true });
}

function pick(name, value) {
  if (name === "month") { if (!value) return; sales.month = value === monthNow() ? "" : value; }
  if (name === "user") sales.user = value;
  if (name === "product") { sales.product = value; return draw(); }
  Object.assign(sales, { list: null, history: null, problem: "", error: "" });
  void loadSales();
}

const inside = (event) => document.getElementById("workRoot")?.contains(event.target);

document.addEventListener("click", (event) => {
  if (!inside(event)) return;
  const control = event.target.closest("[data-sales], [data-sales-act], [data-sales-people], [data-sales-chart], [data-sales-lead], [data-sales-call-lead]");
  if (!control || control.disabled) return;
  const { dataset } = control;
  if (dataset.salesAct) return void act(dataset.salesAct, dataset.salesId);
  if (dataset.salesPeople) return void openList(dataset.salesPeople, dataset.salesWho);
  if (dataset.salesChart) { sales.chart = dataset.salesChart; return draw(); }
  if (dataset.salesLead) return pickLead(sales.form.found[Number(dataset.salesLead)]);
  if (dataset.salesCallLead) {
    const row = sales.list.rows[Number(dataset.salesCallLead)];
    openForm({ kind: "call", lead: null, values: { on: "", outcome: "" } });
    return pickLead({ id: row.contactId, name: row.name, company: row.company, ownerId: row.ownerId });
  }
  const action = dataset.sales;
  if (action === "prev") pick("month", shiftMonth(viewMonth(), -1));
  if (action === "next" && viewMonth() < monthNow()) pick("month", shiftMonth(viewMonth(), 1));
  if (action === "reload") { sales.problem = ""; void loadSales(null, { quiet: Boolean(sales.data) }); }
  if (action === "add") openForm({ kind: "payment", lead: null, values: { currency: "USD", paidOn: warsawDay(), product: "" } });
  if (action === "call") openForm({ kind: "call", lead: null, values: { on: warsawDay(), outcome: "" } });
  if (action === "target") openForm({ kind: "target", values: { month: monthNow(), userId: "", min: sales.data.target?.min ?? 2500, target: sales.data.target?.target ?? 5000, bonus: sales.data.target?.bonus ?? 100, reason: "" } });
  if (action === "drop-lead") { sales.form.lead = null; draw(); }
  if (action === "close-form") { sales.form = null; draw(); }
  if (action === "close-list") { sales.list = null; draw(); }
  if (action === "read") void change(dataset.salesId, () => post("notices/read", { id: dataset.salesId }));
});

const keep = (event) => {
  const name = event.target.dataset?.salesField;
  if (!name || !sales.form || !inside(event)) return false;
  sales.form.values[name] = event.target.type === "checkbox" ? event.target.checked : event.target.value;
  return name;
};
document.addEventListener("input", (event) => { if (keep(event) === "q") searchLeads(event.target.value); });
document.addEventListener("change", (event) => {
  if (!inside(event)) return;
  if (keep(event) === "currency") return draw();
  if (event.target.dataset.salesPick) return pick(event.target.dataset.salesPick, event.target.value);
  if (event.target.dataset.salesOutcome) {
    const row = sales.data.calls.find((call) => call.id === event.target.dataset.salesOutcome);
    void change(row.id, () => post("calls", { id: row.id, contactId: row.contactId, on: row.on, outcome: event.target.value }));
  }
});
document.addEventListener("submit", (event) => {
  if (!event.target.matches?.("[data-sales-form]")) return;
  event.preventDefault();
  void submit();
});
