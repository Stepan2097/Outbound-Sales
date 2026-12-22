// Перемальовування без перемальовування (таск 8aa7ef3a; Павло 22.12: «кожна сторінка
// підвантажується цілим блоком»). Екран, як і раніше, складає весь HTML блоку, а сюди
// віддає його замість `innerHTML =`: на сторінці міняються лише рядки, підписи й
// атрибути, які справді інші. Фото не вантажаться вдруге, прокрутка, фокус і відкритий
// список лишаються.
//
// Правила для екрана:
// 1. Рядок списку й картка людини мають `data-key` (або id). Інший ключ — інший вузол:
//    набране для однієї людини не може лишитись у полі іншої.
// 2. Обробники — на сталому контейнері (делегування): вузли живуть довше за одне малювання,
//    і `addEventListener` після кожного малювання додав би другий обробник.
// 3. Поле з фокусом береже те, що в ньому набрано, доки екран не дав нового значення.
//    Без фокуса поле, як і з innerHTML, бере значення з HTML.
// 4. `data-patch-skip` — вміст вузла веде хтось інший, сюди не заходимо.

import { refreshEnhanced } from "./dropdown.js";

const ELEMENT = 1;
const TEXT = 3;
const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Значення, яке полю дав екран (за розміткою), а не те, що в ньому набрали. */
function givenValue(field) {
  if (field.nodeName !== "SELECT") return field.defaultValue;
  const options = [...field.options];
  return (options.findLast((option) => option.defaultSelected) || options.find((option) => !option.disabled) || options[0])?.value ?? "";
}

const keyOf = (node) => (node.nodeType === ELEMENT ? node.getAttribute("data-key") || node.id || "" : "");
const iconOf = (node) => (node.nodeType === ELEMENT ? node.getAttribute("data-lucide") : null);
/** Власний список поруч із <select> (dropdown.js): іде за своїм <select>, у HTML екрана його нема. */
const isCompanion = (node) => Boolean(node?.__select);
const isDrawnIcon = (node) => iconOf(node) !== null && node.nodeName.toLowerCase() === "svg";

function sameKind(old, next) {
  if (old.nodeType !== next.nodeType) return false;
  if (old.nodeType !== ELEMENT) return true;
  if (keyOf(old) !== keyOf(next)) return false;
  // Іконку вже намальовано на місці <i data-lucide>: та сама назва й ті самі класи — та сама іконка.
  if (isDrawnIcon(old)) return iconOf(old) === iconOf(next) && [...next.classList].every((name) => old.classList.contains(name)) && (old.getAttribute("style") || "") === (next.getAttribute("style") || "");
  if (old.nodeName !== next.nodeName) return false;
  if (old.nodeName === "INPUT" && old.type !== next.type) return false;
  return (old.classList[0] || "") === (next.classList[0] || "");
}

function drop(node) {
  if (node.__dd) node.__dd.remove();
  node.remove();
}

const after = (node) => {
  let next = node.nextSibling;
  while (next && isCompanion(next)) next = next.nextSibling;
  return next;
};

function patchAttributes(old, next) {
  const enhanced = Boolean(old.__dd);
  for (const { name, value } of [...next.attributes]) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  for (const { name } of [...old.attributes]) {
    if (next.hasAttribute(name) || (enhanced && name === "style")) continue;
    old.removeAttribute(name);
  }
  if (enhanced) old.style.display = "none";
}

function patchField(old, next, focused, before) {
  if (old.nodeName === "INPUT" && (next.type === "checkbox" || next.type === "radio")) {
    if (old.checked !== next.checked) old.checked = next.checked;
    return;
  }
  if (old.nodeName === "INPUT" && next.type === "file") return;
  const value = givenValue(next);
  // Екран не дав нового значення — набране в полі з фокусом лишається.
  if (old === focused && before.given === value) { if (old.value !== before.typed) old.value = before.typed; return; }
  if (old.value === value) return;
  const caret = old === focused && old.nodeName !== "SELECT" ? [old.selectionStart, old.selectionEnd] : null;
  old.value = value;
  if (caret && caret[0] !== null) { try { old.setSelectionRange(...caret); } catch { /* поле без курсора */ } }
}

function patchNode(old, next, focused) {
  if (old.nodeType !== ELEMENT) {
    if (old.data !== next.data) old.data = next.data;
    return;
  }
  if (isDrawnIcon(old) || old.hasAttribute("data-patch-skip")) return;
  const field = FIELDS.has(old.nodeName);
  const before = field ? { given: givenValue(old), typed: old.value } : null;
  patchAttributes(old, next);
  if (old.nodeName === "TEXTAREA") {
    if (old.defaultValue !== next.defaultValue) old.defaultValue = next.defaultValue;
  } else patchChildren(old, next, focused);
  if (field) {
    patchField(old, next, focused, before);
    if (old.__dd) refreshEnhanced(old);
  }
}

function patchChildren(parent, source, focused) {
  const keyed = new Map();
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const key = isCompanion(node) ? "" : keyOf(node);
    if (key && !keyed.has(key)) keyed.set(key, node);
  }
  let cursor = parent.firstChild;
  if (cursor && isCompanion(cursor)) cursor = after(cursor);
  for (const next of [...source.childNodes]) {
    const key = keyOf(next);
    let match = null;
    if (key) {
      const candidate = keyed.get(key);
      if (candidate && sameKind(candidate, next)) match = candidate;
      if (match) keyed.delete(key);
    } else if (next.nodeType !== ELEMENT) {
      // Текст і відступи між тегами — лише на своєму місці: пошук їх далі викидав би сусідні блоки з набраним.
      if (cursor?.nodeType === next.nodeType) match = cursor;
    } else {
      // Наступний схожий без ключа; пропущене до нього на сторінці вже зайве.
      let look = cursor;
      while (look && (keyOf(look) || !sameKind(look, next))) look = after(look);
      match = look;
      while (match && cursor !== match) {
        const gone = cursor;
        cursor = after(cursor);
        // Вузол із ключем ще може знадобитись нижче — прибирається наприкінці, якщо ні.
        if (keyOf(gone)) parent.insertBefore(gone, null);
        else drop(gone);
      }
    }
    if (!match) {
      parent.insertBefore(next, cursor);
      continue;
    }
    if (match === cursor) cursor = after(cursor);
    else {
      parent.insertBefore(match, cursor);
      if (match.__dd) parent.insertBefore(match.__dd, cursor);
    }
    patchNode(match, next, focused);
  }
  while (cursor) {
    const gone = cursor;
    cursor = after(cursor);
    drop(gone);
  }
}

/** Показати `html` у `target`, змінивши лише те, що справді інше. */
export function patchHtml(target, html) {
  if (!target) return;
  const wanted = target.cloneNode(false);
  wanted.innerHTML = html;
  const focused = target.ownerDocument.activeElement;
  const inside = focused && focused !== target && target.contains(focused);
  patchChildren(target, wanted, inside ? focused : null);
  // Перенесений у списку вузол втрачає фокус — повертаємо, якщо він іще на сторінці.
  if (inside && target.contains(focused) && target.ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
}
