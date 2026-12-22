// Спільні перемикачі платформи (Павло 22.12: «кожен перемикач має перевикористовувати той самий код»).
// Вигляд — app/styles/controls.css, кольори — app/styles/tokens.css. Екран сам розмітку перемикача
// не пише: лише викликає switchHtml або segmentedHtml.

const escapeControl = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

/**
 * Увімкнено / вимкнено. Рідний прапорець із role="switch": екран слухає `change` і бере `checked`.
 * attrs — готові data-атрибути для поля (екран сам екранує значення).
 */
export function switchHtml({ on = false, label = "", attrs = "", title = "", aria = "", disabled = false } = {}) {
  return `<label class="switch"${title ? ` title="${escapeControl(title)}"` : ""}>`
    + `<input type="checkbox" role="switch" ${attrs}${on ? " checked" : ""}${disabled ? " disabled" : ""}${aria ? ` aria-label="${escapeControl(aria)}"` : ""} />`
    + (label ? `<span class="switch-label">${escapeControl(label)}</span>` : "")
    + "</label>";
}

/**
 * Один варіант із двох-п'яти кнопками в рядок: «Мої / Усі», періоди, канали.
 * options: [[value, label, hint?]] або [{ value, label, hint, title }]; attr — data-атрибут, у який іде value.
 * Вибрана кнопка має is-on і aria-pressed (або aria-selected у tablist).
 */
export function segmentedHtml(options, current, attr, { tabs = false, label = "", disabled = false, className = "" } = {}) {
  const items = options.map((option) => Array.isArray(option) ? { value: option[0], label: option[1], hint: option[2] } : option);
  const buttons = items.map((item) => {
    const on = String(item.value) === String(current);
    const state = tabs ? `role="tab" aria-selected="${on}"` : `aria-pressed="${on}"`;
    return `<button type="button" class="${on ? "is-on" : ""}" ${attr}="${escapeControl(item.value)}" ${state}${item.title ? ` title="${escapeControl(item.title)}"` : ""}${disabled ? " disabled" : ""}>`
      + `${escapeControl(item.label)}${item.hint ? `<small>${escapeControl(item.hint)}</small>` : ""}</button>`;
  }).join("");
  return `<div class="segmented${className ? ` ${className}` : ""}" role="${tabs ? "tablist" : "group"}"${label ? ` aria-label="${escapeControl(label)}"` : ""}${disabled ? ' aria-disabled="true"' : ""}>${buttons}</div>`;
}
