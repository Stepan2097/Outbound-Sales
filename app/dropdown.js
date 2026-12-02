// Власний випадний список замість <select> (власник 30.11: «кастомні дропдауни зроби, і поточні
// багуються і самі по собі закриваються»). Рідний <select> закривається, щойно екран
// перемальовується (а картка перемальовується під час підготовки); цей стан тримає сам:
// відкритий список лишається відкритим після перемальовування, а вибір повідомляється так само,
// як у <select>, — подією `change` на прихованому полі з тим самим data-атрибутом.
let openId = "";
let wired = false;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

/**
 * options: [{ value, label, hint?, disabled?, group? }]. `field` — значення data-triage (або
 * іншого data-атрибута, див. `dataAttr`) на прихованому полі, за яким екран слухає `change`.
 */
export function dropdownHtml({ id, field, dataAttr = "data-triage", value = "", options = [], placeholder = "Оберіть…", disabled = false }) {
  const chosen = options.find((option) => String(option.value) === String(value));
  const open = openId === id && !disabled;
  let lastGroup = null;
  const items = options.map((option) => {
    const group = option.group && option.group !== lastGroup ? `<div class="dd-group">${esc(option.group)}</div>` : "";
    lastGroup = option.group || lastGroup;
    const on = String(option.value) === String(value);
    return `${group}<button type="button" role="option" class="dd-option${on ? " is-on" : ""}" aria-selected="${on}" data-dd-pick="${esc(id)}" data-dd-value="${esc(option.value)}" ${option.disabled ? "disabled" : ""}><span>${esc(option.label)}${option.hint ? `<small>${esc(option.hint)}</small>` : ""}</span>${on ? '<i data-lucide="check"></i>' : ""}</button>`;
  }).join("");
  return `<div class="dd${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}" data-dd="${esc(id)}">
    <input type="hidden" ${dataAttr}="${esc(field)}" value="${esc(value)}" />
    <button type="button" class="dd-button" data-dd-toggle="${esc(id)}" aria-haspopup="listbox" aria-expanded="${open}" ${disabled ? "disabled" : ""}>
      <span class="dd-label${chosen ? "" : " is-placeholder"}">${esc(chosen ? chosen.label : placeholder)}</span><i data-lucide="chevron-down"></i>
    </button>
    <div class="dd-menu" role="listbox">${items}</div>
  </div>`;
}

function setOpen(id) {
  openId = id;
  for (const node of document.querySelectorAll("[data-dd]")) {
    const on = node.dataset.dd === id;
    node.classList.toggle("is-open", on);
    node.querySelector("[data-dd-toggle]")?.setAttribute("aria-expanded", String(on));
    // Список, що не влазить знизу, відкривається вгору.
    if (on) {
      const menu = node.querySelector(".dd-menu");
      const rect = node.getBoundingClientRect();
      node.classList.toggle("is-up", window.innerHeight - rect.bottom < Math.min(menu?.scrollHeight || 0, 320) + 12 && rect.top > window.innerHeight - rect.bottom);
      node.querySelector(".dd-option.is-on")?.scrollIntoView?.({ block: "nearest" });
    }
  }
}

function wire() {
  if (wired || typeof document === "undefined") return;
  wired = true;
  document.addEventListener("click", (event) => {
    const toggle = event.target.closest?.("[data-dd-toggle]");
    if (toggle) return setOpen(openId === toggle.dataset.ddToggle ? "" : toggle.dataset.ddToggle);
    const pick = event.target.closest?.("[data-dd-pick]");
    if (pick) {
      const node = pick.closest("[data-dd]");
      const input = node?.querySelector('input[type="hidden"]');
      setOpen("");
      if (!input || input.value === pick.dataset.ddValue) return;
      input.value = pick.dataset.ddValue;
      const label = node.querySelector(".dd-label");
      if (label) { label.textContent = pick.querySelector("span")?.firstChild?.textContent || pick.dataset.ddValue; label.classList.remove("is-placeholder"); }
      for (const option of node.querySelectorAll(".dd-option")) option.classList.toggle("is-on", option === pick);
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (openId && !event.target.closest?.("[data-dd]")) setOpen("");
  });
  document.addEventListener("keydown", (event) => {
    if (!openId) return;
    if (event.key === "Escape") {
      const button = document.querySelector(`[data-dd="${CSS.escape(openId)}"] [data-dd-toggle]`);
      setOpen("");
      button?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const options = [...document.querySelectorAll(`[data-dd="${CSS.escape(openId)}"] .dd-option:not([disabled])`)];
      if (!options.length) return;
      event.preventDefault();
      const at = options.indexOf(document.activeElement);
      options[(at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length].focus();
    }
  });
}
wire();

/** Закрити список (екран, який йде геть). */
export function closeDropdowns() {
  if (openId) setOpen("");
}
