/**
 * Чи доходить стан робочого простору до диска.
 *
 * Невдалий запис стану раніше йшов лише в консоль контейнера: портал працював далі з
 * пам'яті, люди бачили свої зміни на екрані, а перший же деплой (тобто кожен пуш у main)
 * їх стирав. Тут одна пам'ятка на процес: остання помилка, з якого часу записи не
 * проходять і скільки їх було поспіль. Її читають `/health` (код помилки, без шляхів) і
 * відповідь серцебиття адміна (з текстом помилки), перший же вдалий запис її знімає.
 */

function fresh() {
  return { ok: true, failures: 0, failedSince: null, lastFailedAt: null, code: "", message: "", lastOkAt: null };
}

let health = fresh();

export function noteStateWriteOk(now = new Date()) {
  health = { ...fresh(), lastOkAt: new Date(now).toISOString() };
}

export function noteStateWriteFailure(error, now = new Date()) {
  const at = new Date(now).toISOString();
  health = {
    ok: false,
    failures: health.failures + 1,
    failedSince: health.failedSince || at,
    lastFailedAt: at,
    code: String(error?.code || "").slice(0, 40),
    message: String(error instanceof Error ? error.message : error || "unknown error").slice(0, 300),
    lastOkAt: health.lastOkAt
  };
}

/** Для `/health`: відкритий маршрут, тому без тексту помилки, у якому бувають шляхи. */
export function stateWriteHealth() {
  const { ok, failures, failedSince, lastFailedAt, code, lastOkAt } = health;
  return ok ? { ok: true, lastOkAt } : { ok: false, failures, failedSince, lastFailedAt, code: code || "ERROR", lastOkAt };
}

/** Для адміна в інтерфейсі: `null`, поки записи проходять. */
export function stateWriteAlert() {
  if (health.ok) return null;
  const { failures, failedSince, lastFailedAt, code, message } = health;
  return { kind: "state_write_failed", since: failedSince, lastFailedAt, failures, code: code || "ERROR", message };
}

export function resetStateWriteHealth() {
  health = fresh();
}
