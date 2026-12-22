// Останній вигляд екрана — у першому кадрі (таск a4b0fdec). Новий реліз тягне всі модулі заново, і доти
// від сторінки було видно саме меню. Тож, ідучи, сторінка лишає в браузері розмітку відкритого екрана, а
// скрипт у кінці index.html ставить її ще до модулів. Це лише вигляд: не натискається, і щойно справжній
// екран намалював своє, зникає.
export const PREVIEW_KEY = "outbound:preview:v1";
const SESSION_KEY = "outbound:session:v1";
const MAX_CHARS = 600_000;
const WAIT_MS = 4000;
// Тут показують ключі доступу і паролі: їхня розмітка в браузері не лишається.
const NEVER = new Set(["view-account", "view-warmup"]);

const read = (key) => { try { return window.localStorage.getItem(key); } catch { return null; } };
const ownAccounts = () => read("outbound.accounts.scope") === "mine";
// Чиї акаунти на екрані — вирішено при відкритті: «Мої / Усі» пише новий вибір ще до перезавантаження,
// і знімок старого екрана записався б уже під новим (Тестер 22.12).
const shownOwn = ownAccounts();

export function forgetPreview() {
  try { window.localStorage.removeItem(PREVIEW_KEY); } catch { /* Нема чого забувати. */ }
}

export function savePreview() {
  // Ще стоїть минулий вигляд — свого екран не намалював, лишаємо той, що є.
  if (document.getElementById("bootPreview")) return;
  const view = document.querySelector(".workspace > .view.active");
  let userId = null;
  try { userId = JSON.parse(read(SESSION_KEY) || "null")?.auth?.user?.id || null; } catch { /* Не знаємо чий — не лишаємо. */ }
  if (!view || !userId || document.getElementById("appShell").hidden || NEVER.has(view.id) || view.querySelector('input[type="password"]') || view.textContent.trim().length < 60) return forgetPreview();
  if (ownAccounts() !== shownOwn) return forgetPreview();
  const html = view.outerHTML;
  // Де прокручено: розмова стоїть унизу, і знімок без цього стрибав би.
  const scroll = [...view.querySelectorAll("*")].flatMap((node, index) => node.scrollTop > 0 ? [[index, Math.round(node.scrollTop)]] : []);
  if (html.length > MAX_CHARS) return forgetPreview();
  const item = document.querySelector(".nav-item.active");
  try {
    window.localStorage.setItem(PREVIEW_KEY, JSON.stringify({ at: Date.now(), userId, own: shownOwn, view: view.id.slice(5), go: item?.dataset.inboxGo || "", chars: view.textContent.length, scroll, html }));
  } catch { forgetPreview(); }
}

export function dropPreview() {
  document.getElementById("bootPreview")?.remove();
}

/** Прибрати минулий вигляд, коли справжній екран має що показати, але не пізніше ніж за WAIT_MS. */
export function settlePreview() {
  const preview = document.getElementById("bootPreview");
  if (!preview) return;
  // Майже все, що було: екран малюється частинами.
  const enough = Math.max(60, Number(preview.dataset.chars) * 0.85 || 0);
  const until = Date.now() + WAIT_MS;
  const look = () => {
    if (!preview.isConnected) return;
    const live = document.querySelector(".workspace > .view.active");
    // Головного на екрані ще нема — екран сам каже це міткою, скільки б тексту не було поруч.
    const pending = live?.querySelector("[data-screen-pending]");
    if ((!pending && (live?.textContent.length || 0) >= enough) || Date.now() > until) return dropPreview();
    setTimeout(look, 50);
  };
  look();
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("pagehide", savePreview);
  // Після «load», щоб не забирати мережу в самого відкриття.
  window.addEventListener("load", keepPageAtHand);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePreview(); });
}

/** Наступне відкриття не чекатиме на повільну мережу (page-worker.js). Локально — ні: там правлять файли. */
export function keepPageAtHand() {
  if (globalThis.location?.protocol !== "https:") return;
  globalThis.navigator?.serviceWorker?.register("/page-worker.js", { updateViaCache: "none" }).catch(() => {});
}
