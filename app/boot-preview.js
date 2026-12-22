// Останній вигляд екрана — у першому кадрі (таск a4b0fdec). Новий реліз тягне всі модулі заново, і доти
// від сторінки було видно саме меню. Тож, ідучи, сторінка лишає в браузері розмітку відкритого екрана, а
// скрипт у кінці index.html ставить її ще до модулів. Це лише вигляд: не натискається, і щойно справжній
// екран намалював своє, зникає.
export const PREVIEW_KEY = "outbound:preview:v1";
const SESSION_KEY = "outbound:session:v1";
const MAX_CHARS = 600_000;
const WAIT_MS = 2500;
// Тут показують ключі доступу і паролі: їхня розмітка в браузері не лишається.
const NEVER = new Set(["view-account", "view-warmup"]);

const read = (key) => { try { return window.localStorage.getItem(key); } catch { return null; } };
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
  const html = view.outerHTML;
  if (html.length > MAX_CHARS) return forgetPreview();
  const item = document.querySelector(".nav-item.active");
  try {
    window.localStorage.setItem(PREVIEW_KEY, JSON.stringify({ at: Date.now(), userId, own: read("outbound.accounts.scope") === "mine", view: view.id.slice(5), go: item?.dataset.inboxGo || "", chars: view.textContent.length, html }));
  } catch { forgetPreview(); }
}

export function dropPreview() {
  document.getElementById("bootPreview")?.remove();
}

/** Прибрати минулий вигляд, коли справжній екран має що показати, але не пізніше ніж за WAIT_MS. */
export function settlePreview() {
  const preview = document.getElementById("bootPreview");
  if (!preview) return;
  const enough = Math.max(60, Number(preview.dataset.chars) / 2 || 0);
  const until = Date.now() + WAIT_MS;
  const look = () => {
    if (!preview.isConnected) return;
    const live = document.querySelector(".workspace > .view.active");
    if ((live?.textContent.length || 0) >= enough || Date.now() > until) return dropPreview();
    setTimeout(look, 50);
  };
  look();
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("pagehide", savePreview);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePreview(); });
}
