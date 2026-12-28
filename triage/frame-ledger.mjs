// Облік фреймів (таск 95ef8e5d; нода фреймворку, розділ 7: «окремо для кожного фрейму і кожного
// сигналу: скільки надіслали, скільки змістовних відповідей, скільки демо, скільки чітких «ні»»).
//
// Кожне перше повідомлення чи лист, надіслане з «Нових», і перше повідомлення людині, що прийняла
// запит («Сьогодні», MCP; таск 1c951bb2), пишеться сюди раз: з кампанією на мить надсилання, фреймом
// (чи тактикою), сигналом, джерелом і компанією. Відповідь прив'язується
// до запису через людину: статус ліда в CRM (його ставить лідген, той самий, що бачить CRM) і
// мітка відповіді в LinkedIn. Нічого не надсилає і не змінює: лише рахує.

const RESPONDED = new Set(["responded", "qualified", "booked_call"]);
const NO = new Set(["not_interested", "not_icp"]);

/** Варіанти без фрейму й тактики: чернетка, яку «Сьогодні» пише за сценарієм кампанії, і текст людини. */
export const TEXT_VARIANTS = { scenario: "Чернетка «Сьогодні» за сценарієм кампанії", own: "Свій текст" };

const words = (value) => new Set(String(value || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
/** Чи надісланий текст це та чернетка, хай і підправлена: 60% його слів узято з неї. */
export function writtenFrom(sent, draft) {
  const own = [...words(sent)];
  const from = words(draft);
  return own.length > 0 && own.filter((word) => from.has(word)).length / own.length >= 0.6;
}

export function emptyLedger() {
  return [];
}

export function normalizeLedger(raw) {
  return (Array.isArray(raw) ? raw : []).filter((row) => row && row.contactId && row.at).slice(-5000);
}

/**
 * Один надісланий дотик. `drafts` чернетка, з якої писали (state.contactDrafts), `variant` ключ
 * TEXT_VARIANTS, коли писали не з неї, `campaign` кампанія людини зараз ({ id, name }), `outreachId`,
 * `accountId`, `replyId` рядок черги LinkedIn. Повертає запис або null, коли нема кого записати.
 */
export function frameSendEntry({ contactId, name = "", company = "", channel, account = "", drafts = null, variant = null, campaign = null, productId = "", outreachId = null, accountId = null, replyId = null, now = new Date() }) {
  if (!contactId || !channel) return null;
  const frame = drafts?.frame || null;
  return {
    at: new Date(now).toISOString(),
    contactId: String(contactId),
    name: String(name || drafts?.contactName || "").slice(0, 160),
    company: String(company || "").slice(0, 160),
    channel,
    account: String(account || "").slice(0, 160),
    productId: String(drafts?.productId || productId || ""),
    campaignId: campaign?.id ? String(campaign.id) : null,
    campaignName: campaign?.id ? String(campaign.name || "").slice(0, 120) : null,
    variant: drafts ? null : variant,
    outreachId: outreachId ? String(outreachId) : null,
    accountId: accountId ? String(accountId) : null,
    replyId: replyId ? String(replyId) : null,
    frame: frame?.id || null,
    frameLabel: frame?.label || null,
    frameVersion: frame?.version || null,
    signal: frame?.signal || null,
    sourceUrl: frame?.sourceUrl || null,
    tactic: frame ? null : drafts?.tacticUsed || (drafts?.tactic && drafts.tactic !== "auto" ? drafts.tactic : null)
  };
}

/**
 * Перше повідомлення людині записується раз. Повтор того самого рядка черги чи другий лист тій самій
 * людині нічого не додає; новий рядок черги тій самій людині означає, що попередній скасували
 * (warmup/api.mjs іншого не пустить), і стає на його місце.
 */
export function recordFrameSend(ledger, entry) {
  if (!entry) return false;
  const known = ledger.findIndex((row) => (entry.outreachId
    ? row.outreachId === entry.outreachId
    : entry.channel === "email" && row.channel === "email" && row.contactId === entry.contactId && row.productId === entry.productId));
  if (known >= 0) {
    if (!entry.outreachId || ledger[known].replyId === entry.replyId) return false;
    ledger.splice(known, 1);
  }
  ledger.push(entry);
  if (ledger.length > 5000) ledger.splice(0, ledger.length - 5000);
  return true;
}

/**
 * Таблиця: рядок на кампанію і варіант. `statusOf(contactId)` статус ліда в CRM, `labelOf(contactId)`
 * мітка відповіді (qualified, refusal, not_icp, other) або null, `bookedOf(contactId)` чи був статус
 * «Дзвінок» в історії, `answeredOf(row)` чи людина писала нам після цього повідомлення, `stateOf(row)`
 * стан у черзі LinkedIn: те, що ще чекає, стоїть окремо, а скасоване й те, що не пішло, надісланим не є.
 *
 * У кампанії людина рахується раз, за першим повідомленням: інакше одна відповідь дісталась би двом
 * варіантам. Записи без кампанії (до 24.12) лишаються за старим правилом: раз на варіант.
 */
export function frameTable(ledger, { productId = "", statusOf = () => "", labelOf = () => null, bookedOf = () => false, answeredOf = () => false, stateOf = () => "", labels = {} } = {}) {
  const firsts = new Map();
  for (const row of ledger) {
    if (productId && row.productId !== productId) continue;
    if (["cancelled", "failed", "expired"].includes(stateOf(row))) continue;
    // Повідомлення за різними версіями фреймворку рахуються окремо (розділ 7 фреймворку, v1.2).
    const key = row.frame ? `${row.frame}${row.frameVersion ? `@${row.frameVersion}` : ""}` : (row.tactic ? `tactic:${row.tactic}` : row.variant || "none");
    const person = row.campaignId ? `campaign:${row.campaignId}|${row.contactId}` : `${key}|${row.contactId}`;
    if (!firsts.has(person)) firsts.set(person, { key, row });
  }
  const table = new Map();
  for (const { key, row } of firsts.values()) {
    const place = `${row.campaignId || ""}|${key}`;
    const line = table.get(place) || {
      key, campaignId: row.campaignId || null, campaign: row.campaignId ? row.campaignName || "Кампанія без назви" : null,
      frame: row.frame, label: row.frameLabel ? `${row.frameLabel}${row.frameVersion ? ` · v${row.frameVersion}` : ""}` : labels[key] || (row.tactic ? `Тактика: ${row.tactic}` : TEXT_VARIANTS[key] || "Без фрейму"),
      sent: 0, waiting: 0, replied: 0, refused: 0, meaningful: 0, demo: 0, no: 0, signals: {}
    };
    table.set(place, line);
    // Перейменована кампанія лишається однією: назва з найновішого запису.
    if (row.campaignName) line.campaign = row.campaignName;
    if (stateOf(row) === "waiting") { line.waiting += 1; continue; }
    const status = statusOf(row.contactId) || "";
    const label = labelOf(row.contactId) || null;
    line.sent += 1;
    const demo = status === "booked_call" || bookedOf(row.contactId);
    const refused = status === "not_interested" || label === "refusal";
    if (demo) line.demo += 1;
    if (demo || RESPONDED.has(status) || label === "qualified") line.meaningful += 1;
    if (demo || refused || RESPONDED.has(status) || label || answeredOf(row)) line.replied += 1;
    if (refused) line.refused += 1;
    if (NO.has(status) || label === "refusal" || label === "not_icp") line.no += 1;
    if (row.signal) line.signals[row.signal] = (line.signals[row.signal] || 0) + 1;
  }
  const order = ["A", "B", "G", "E", "V", "D"];
  const names = new Map([...table.values()].filter((line) => line.campaignId).map((line) => [line.campaignId, line.campaign]));
  return [...table.values()].sort((left, right) => {
    if (left.campaignId !== right.campaignId) {
      if (!left.campaignId || !right.campaignId) return left.campaignId ? -1 : 1;
      return names.get(left.campaignId).localeCompare(names.get(right.campaignId), "uk") || left.campaignId.localeCompare(right.campaignId);
    }
    const a = order.indexOf(left.frame);
    const b = order.indexOf(right.frame);
    return (a < 0 ? 99 : a) - (b < 0 ? 99 : b) || right.sent - left.sent;
  }).map((line) => ({ ...line, campaign: line.campaignId ? names.get(line.campaignId) : null, signals: Object.entries(line.signals).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([text, count]) => ({ text, count })) }));
}
