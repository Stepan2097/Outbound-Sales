// Облік фреймів (таск 95ef8e5d; нода фреймворку, розділ 7: «окремо для кожного фрейму і кожного
// сигналу: скільки надіслали, скільки змістовних відповідей, скільки демо, скільки чітких «ні»»).
//
// Кожне перше повідомлення чи лист, надіслане з «Нових», пишеться сюди з фреймом (чи тактикою),
// сигналом, джерелом і компанією, саме з тієї чернетки, що лежала в картці. Відповідь прив'язується
// до запису через людину: статус ліда в CRM (його ставить лідген, той самий, що бачить CRM) і
// мітка відповіді в LinkedIn. Нічого не надсилає і не змінює: лише рахує.

const RESPONDED = new Set(["responded", "qualified", "booked_call"]);
const NO = new Set(["not_interested", "not_icp"]);

export function emptyLedger() {
  return [];
}

export function normalizeLedger(raw) {
  return (Array.isArray(raw) ? raw : []).filter((row) => row && row.contactId && row.at).slice(-5000);
}

/**
 * Один надісланий дотик з «Нових». `drafts` чернетки людини, з яких писали (state.contactDrafts),
 * `contact` її рядок у CRM. Повертає запис або null, коли нема кого записати.
 */
export function frameSendEntry({ contactId, name = "", company = "", channel, account = "", drafts = null, now = new Date() }) {
  if (!contactId || !channel) return null;
  const frame = drafts?.frame || null;
  return {
    at: new Date(now).toISOString(),
    contactId: String(contactId),
    name: String(name || drafts?.contactName || "").slice(0, 160),
    company: String(company || "").slice(0, 160),
    channel,
    account: String(account || "").slice(0, 160),
    productId: String(drafts?.productId || ""),
    frame: frame?.id || null,
    frameLabel: frame?.label || null,
    signal: frame?.signal || null,
    sourceUrl: frame?.sourceUrl || null,
    tactic: frame ? null : drafts?.tacticUsed || (drafts?.tactic && drafts.tactic !== "auto" ? drafts.tactic : null)
  };
}

export function recordFrameSend(ledger, entry) {
  if (!entry) return false;
  ledger.push(entry);
  if (ledger.length > 5000) ledger.splice(0, ledger.length - 5000);
  return true;
}

/**
 * Таблиця по фреймах. `statusOf(contactId)` статус ліда в CRM, `labelOf(contactId)` мітка відповіді
 * (qualified, refusal, not_icp, other) або null, `bookedOf(contactId)` чи був статус «Дзвінок» в історії.
 * Людина рахується за першим дотиком у фрейм: повторний лист тій самій людині не роздуває «надіслано».
 */
export function frameTable(ledger, { productId = "", statusOf = () => "", labelOf = () => null, bookedOf = () => false, labels = {} } = {}) {
  const firsts = new Map();
  for (const row of ledger) {
    if (productId && row.productId !== productId) continue;
    const key = row.frame || (row.tactic ? `tactic:${row.tactic}` : "none");
    const person = `${key}|${row.contactId}`;
    if (!firsts.has(person)) firsts.set(person, { key, row });
  }
  const table = new Map();
  for (const { key, row } of firsts.values()) {
    const line = table.get(key) || { key, frame: row.frame, label: row.frameLabel || labels[key] || (row.tactic ? `Тактика: ${row.tactic}` : "Без фрейму"), sent: 0, meaningful: 0, demo: 0, no: 0, signals: {} };
    const status = statusOf(row.contactId) || "";
    const label = labelOf(row.contactId) || null;
    line.sent += 1;
    const demo = status === "booked_call" || bookedOf(row.contactId);
    if (demo) line.demo += 1;
    if (demo || RESPONDED.has(status) || label === "qualified") line.meaningful += 1;
    if (NO.has(status) || label === "refusal" || label === "not_icp") line.no += 1;
    if (row.signal) line.signals[row.signal] = (line.signals[row.signal] || 0) + 1;
    table.set(key, line);
  }
  const order = ["A", "B", "G", "V", "D"];
  return [...table.values()].sort((left, right) => {
    const a = order.indexOf(left.frame);
    const b = order.indexOf(right.frame);
    return (a < 0 ? 99 : a) - (b < 0 ? 99 : b) || right.sent - left.sent;
  }).map((line) => ({ ...line, signals: Object.entries(line.signals).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([text, count]) => ({ text, count })) }));
}
