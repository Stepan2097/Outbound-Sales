import { appendFile, readFile } from "node:fs/promises";

/**
 * Журнал чернеток (таск dae44e78): що пішло в запит до моделі і що лідген надіслав після
 * чернетки. Рядок на подію, лише дописується, поруч зі станом робочого простору.
 *  · type "prompt": з чого складено запит (правила, ходи з бібліотеки Степана, продукт зі «Смислів»,
 *    від чийого імені пишемо, що знайшла перевірка). Текстів розмови тут немає, лише ідентифікатори.
 *  · type "sent": лідген натиснув «Погодити й надіслати»; яку чернетку бачив і що надіслав.
 * Частка «без правок» рахується з рядків "sent", у яких була чернетка моделі.
 */
let path = "";

export function useDraftJournal(file) {
  path = file;
}

async function append(entry) {
  if (!path) return;
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  await appendFile(path, `${line}\n`, "utf8").catch((error) => console.warn(`[draft-journal] ${error.message}`));
}

export async function logDraftPrompt(entry) {
  await append({ type: "prompt", ...entry });
}

/** Лідген надіслав повідомлення з картки. Тексти не зберігаємо: лише довжини й міру правки. */
export async function logDraftSent({ draftText = "", sentText = "", ...rest }) {
  const changed = editShare(draftText, sentText);
  await append({
    type: "sent",
    ...rest,
    hadDraft: Boolean(String(draftText).trim()),
    draftWords: words(draftText).length,
    sentWords: words(sentText).length,
    unchanged: Boolean(String(draftText).trim()) && normalize(draftText) === normalize(sentText),
    changedShare: changed
  });
}

export async function readDraftJournal({ limit = 500, type = null } = {}) {
  if (!path) return [];
  let text = "";
  try { text = await readFile(path, "utf8"); } catch { return []; }
  return text.split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter((row) => row && (!type || row.type === type)).slice(-limit).reverse();
}

/**
 * Частка чернеток без правок за `days` днів: з усіх надісланих з картки повідомлень, де лідген
 * бачив чернетку моделі, скільки пішло слово в слово. «Дрібна правка» означає до 15% слів.
 */
export function draftUsageSummary(rows, { days = 30, now = Date.now() } = {}) {
  const since = now - days * 86_400_000;
  const sent = rows.filter((row) => row.type === "sent" && Date.parse(row.at) >= since);
  const withDraft = sent.filter((row) => row.hadDraft);
  const unchanged = withDraft.filter((row) => row.unchanged).length;
  const minor = withDraft.filter((row) => !row.unchanged && row.changedShare <= 0.15).length;
  const byKind = {};
  for (const row of withDraft) {
    const kind = row.kind || "reply";
    byKind[kind] ||= { sent: 0, unchanged: 0 };
    byKind[kind].sent += 1;
    if (row.unchanged) byKind[kind].unchanged += 1;
  }
  return {
    days,
    sent: sent.length,
    withDraft: withDraft.length,
    withoutDraft: sent.length - withDraft.length,
    unchanged,
    minorEdits: minor,
    rewritten: withDraft.length - unchanged - minor,
    unchangedShare: withDraft.length ? Math.round((unchanged / withDraft.length) * 100) / 100 : null,
    byKind
  };
}

const normalize = (text) => String(text || "").replace(/\s+/g, " ").trim();
const words = (text) => normalize(text).split(" ").filter(Boolean);

/** Частка слів, що змінилась: 1 - LCS / довша з двох послідовностей слів. */
export function editShare(before, after) {
  const a = words(before).slice(0, 400);
  const b = words(after).slice(0, 400);
  if (!a.length && !b.length) return 0;
  if (!a.length || !b.length) return 1;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    }
    prev = row;
  }
  return Math.round((1 - prev[b.length] / Math.max(a.length, b.length)) * 100) / 100;
}
