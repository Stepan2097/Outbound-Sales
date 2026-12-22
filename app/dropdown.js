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
      // Код міг поставити значення в <select> напряму — перед показом звіряємо підпис і пункти.
      if (node.__select) refreshEnhanced(node.__select);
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
      if (node?.__select) {
        setOpen("");
        pickInSelect(node, pick);
        return;
      }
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

// ── Усі решта <select> ─────────────────────────────────────────────────────────────────────────
// Рідний <select> у застосунку — понад п'ятдесят місць (фільтри, кампанії, статуси). Замість
// переписувати кожне, кожен <select> при появі в DOM ховається, а поруч стає цей самий власний
// список; вибір ставить значення в справжній <select> і шле на ньому `change`, тож код екранів не
// змінюється. Відкритий список запам'ятовується за відбитком (id / name / data-атрибути), тому
// переживає перемальовування екрана.
function selectKey(select) {
  if (select.id) return `#${select.id}`;
  const data = Object.entries(select.dataset).map(([key, value]) => `${key}=${value}`).join("&");
  const sig = `${select.name || ""}|${data}|${select.getAttribute("aria-label") || ""}`;
  const same = [...document.querySelectorAll("select")].filter((other) => !other.id && `${other.name || ""}|${Object.entries(other.dataset).map(([k, v]) => `${k}=${v}`).join("&")}|${other.getAttribute("aria-label") || ""}` === sig);
  return `${sig}#${Math.max(0, same.indexOf(select))}`;
}

function enhancedItems(select, key) {
  let html = "";
  const add = (option) => {
    const on = option.selected;
    html += `<button type="button" role="option" class="dd-option${on ? " is-on" : ""}" aria-selected="${on}" data-dd-pick="${esc(key)}" data-dd-value="${esc(option.value)}" ${option.disabled ? "disabled" : ""}><span>${esc(option.textContent.trim())}</span>${on ? '<i data-lucide="check"></i>' : ""}</button>`;
  };
  for (const child of select.children) {
    if (child.tagName === "OPTGROUP") {
      html += `<div class="dd-group">${esc(child.label)}</div>`;
      for (const option of child.children) add(option);
    } else if (child.tagName === "OPTION") add(child);
  }
  return html;
}

function enhancedLabel(select) {
  const option = select.options[select.selectedIndex];
  return { text: option ? option.textContent.trim() : "", placeholder: !option || option.value === "" };
}

export function refreshEnhanced(select) {
  const node = select.__dd;
  if (!node) return;
  const { text, placeholder } = enhancedLabel(select);
  const label = node.querySelector(".dd-label");
  label.textContent = text || "Оберіть…";
  label.classList.toggle("is-placeholder", placeholder);
  node.querySelector(".dd-menu").innerHTML = enhancedItems(select, node.dataset.dd);
  node.classList.toggle("is-disabled", select.disabled);
  node.querySelector(".dd-button").disabled = select.disabled;
  window.lucide?.createIcons?.({ root: node });
}

function pickInSelect(node, pick) {
  const select = node.__select;
  if (!select || select.value === pick.dataset.ddValue) return;
  select.value = pick.dataset.ddValue;
  refreshEnhanced(select);
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

export function enhanceSelect(select) {
  if (select.__dd || select.hidden || select.multiple || select.size > 1 || "native" in select.dataset || select.closest("[data-dd]")) return;
  const key = selectKey(select);
  const parentWidth = select.parentElement?.clientWidth || 0;
  const width = select.offsetWidth;
  const style = getComputedStyle(select);
  const node = document.createElement("div");
  const open = openId === key && !select.disabled;
  node.className = `dd dd-enh${open ? " is-open" : ""}${select.disabled ? " is-disabled" : ""}`;
  node.dataset.dd = key;
  node.innerHTML = `<button type="button" class="dd-button" data-dd-toggle="${esc(key)}" aria-haspopup="listbox" aria-expanded="${open}" ${select.disabled ? "disabled" : ""}${select.getAttribute("aria-label") ? ` aria-label="${esc(select.getAttribute("aria-label"))}"` : ""}><span class="dd-label"></span><i data-lucide="chevron-down"></i></button><div class="dd-menu" role="listbox"></div>`;
  // Розмір і місце в сітці — як були в рідного поля.
  if (width && parentWidth && width < parentWidth - 4) node.style.minWidth = `${width}px`;
  else node.style.width = "100%";
  for (const prop of ["flex", "gridColumn", "marginLeft", "marginRight", "marginTop", "marginBottom", "maxWidth"]) {
    const value = style[prop];
    if (value && value !== "none" && value !== "0px" && value !== "0 1 auto" && value !== "auto") node.style[prop] = value;
  }
  node.__select = select;
  select.__dd = node;
  select.style.display = "none";
  select.after(node);
  refreshEnhanced(select);
  select.addEventListener("change", () => refreshEnhanced(select));
}

export function enhanceSelects(root = document) {
  if (root.nodeType === 1 && root.tagName === "SELECT") enhanceSelect(root);
  for (const select of root.querySelectorAll?.("select") || []) enhanceSelect(select);
}

if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
  const start = () => {
    enhanceSelects(document);
    new MutationObserver((records) => {
      for (const record of records) {
        for (const added of record.addedNodes) if (added.nodeType === 1) enhanceSelects(added);
        // Скрипт підмінив <option>-и в уже підсиленому <select> — перемальовуємо пункти.
        if (record.type === "childList" && record.target?.tagName === "SELECT" && record.target.__dd) refreshEnhanced(record.target);
      }
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
