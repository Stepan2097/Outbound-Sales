/**
 * Назва акаунта LinkedIn для людей (таск 6f6b200a, Марко 17.12): «Ім'я Прізвище профілю · лідген»,
 * наприклад «Susana Alvarez · Марко»; без лідгена «… · без лідгена». Ім'я профілю береться з того,
 * що агент прочитав при вході в LinkedIn, а технічна назва Anty лишається лише в деталях акаунта.
 *
 * Модулі прогріву не знають стану Outbound, тож сервер ставить сюди «іменувальника» (`setAccountNamer`);
 * без нього (тести, окремий запуск) назва та сама, що й раніше: логін або назва Anty.
 * Записи в CRM (історія контакту) і далі пишуть логін: це адреса, яку бачила людина.
 */

let namer = null;

export function setAccountNamer(fn) {
  namer = typeof fn === "function" ? fn : null;
}

/** Технічна назва: логін або назва профілю Anty. */
export function technicalName(row, fallback = "акаунт") {
  return row?.login?.trim() || row?.label || fallback;
}

/** Назва для людей; `base`: що показувало це місце досі, воно ж запасна назва. */
export function accountLabel(row, fallback = "акаунт", base = technicalName(row, fallback)) {
  if (!namer || !row?.id) return base;
  try { return namer(row, base) || base; } catch { return base; }
}

/**
 * Ім'я профілю, яке годиться в назву. Агент інколи читає при вході підпис картинки
 * («Ver la imagen de empresa de Servicio Nacional de Empleo», Susana Alvarez 17.12): таке не ім'я людини,
 * тож назва бере технічну.
 */
export function personName(name) {
  const text = String(name || "").replace(/\s+/g, " ").trim();
  if (!text || text.split(" ").length > 5) return "";
  if (/\b(ver|view|imagen|image|photo|foto|logo|empresa|company|banner|profile picture)\b/i.test(text)) return "";
  return text;
}

/** «Ім'я профілю · лідген»: profileName порожнє, то технічна назва. */
export function standardName({ profileName = "", base = "", leadgen = "" } = {}) {
  const person = personName(profileName) || String(base || "").trim() || "акаунт";
  return `${person} · ${String(leadgen || "").trim() || "без лідгена"}`;
}
