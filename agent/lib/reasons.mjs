/**
 * Why a session failed, said to a person (власник 28.10: «де нормальні
 * причини?»): «The operation was aborted due to timeout» told nobody that the
 * server's Anty had run out of memory under a browser left open for two hours.
 * A message nobody has a sentence for goes through as it is, after the known ones.
 */
const KNOWN = [
  [/портал Outbound не відповів/i,
    'сервер Outbound не відповів вчасно — агент чекав на нього посеред сесії (браузер і LinkedIn тут ні до чого)'],
  [/серверна Anty не відповіла вчасно/i,
    'серверна Anty не відповіла вчасно — вона зависла або їй забракло пам\'яті'],
  [/aborted due to timeout|ETIMEDOUT/i,
    'один із запитів посеред сесії не дочекався відповіді (агент старої версії не записав, який саме)'],
  [/is already running in Anty|Profile is still starting|belongs to another browser session/i,
    'профіль уже відкритий на сервері — попередня сесія не закрила браузер'],
  [/Target crashed|Page crashed|has been closed|Target page, context or browser has been closed/i,
    'вкладка браузера впала посеред сесії — найчастіше браузеру забракло пам\'яті'],
  [/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY|проксі .* не відповідає/i,
    'проксі профілю не відповідає — LinkedIn не відкривали'],
  [/not available in this server scope/i,
    'профілю немає на серверній Anty і в хмарі Anty теж (видалений або в іншій команді)'],
  [/Cloud profile unavailable/i,
    'хмара Anty не віддала профіль — сервер не стартує на старій копії, спробує ще'],
  [/has no proxy/i,
    'у профілю немає проксі — без нього сервер LinkedIn не відкриває'],
  [/не залогінено|login form|сторінка входу/i,
    'LinkedIn вийшов із сесії — потрібен вхід у цьому профілі'],
  [/checkpoint|captcha/i,
    'LinkedIn просить підтвердити, що це ви (код, капча або перевірка безпеки)'],
  [/сесію зупинено сторожем/i,
    'сесія йшла довше 40 хв і її зупинено — браузер завис'],
];

export function humanReason(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'сесія завершилась з помилкою, а причини агент не записав';
  for (const [pattern, said] of KNOWN) if (pattern.test(text)) return said;
  return text.slice(0, 300);
}

/** The session's own record, short: what it did, what went wrong, how the tab fared. */
export function sessionRecord(result) {
  return [
    ...(result.actions || []).slice(-15).map((action) => `зроблено: ${action.kind} — ${action.detail || ''}`),
    ...(result.errors || []).map((error) => `помилка: ${error}`),
    ...(result.memory || []).slice(-3).map((row) => `пам'ять вкладки: ${typeof row === 'string' ? row : JSON.stringify(row)}`)
  ].join('\n').slice(0, 4000);
}

/**
 * A failure that is about one person in the queue, not about the account:
 * LinkedIn sent the visit to another profile (a person already invited, a
 * renamed address). The account works and the system skips the person on its
 * own, so it is neither counted as the account failing nor said to the group
 * (власник 18.12: «не треба мені слати сповіщення про це, акаунт працює»).
 */
export function isPersonSkip(reason) {
  return /LinkedIn redirected away from the queued person/i.test(String(reason || ''));
}
