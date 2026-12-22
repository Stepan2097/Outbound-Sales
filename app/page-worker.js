// Повторне відкриття порталу не чекає на мережу (Павло 22.12: «всі сторінки довго прогружаються»):
// сервер віддає сторінку за 4 мс, але дорога до нього часом триває понад секунду. Свіжа сторінка має
// WAIT_MS; не встигла — відкривається збережена, а свіжа лягає на її місце до наступного разу.
// Тут лише сама оболонка «/» — однакова для всіх, без даних. Запити API, вхід і файли йдуть повз.
const CACHE = "outbound-page";
const PAGE = "/";
const WAIT_MS = 300;

const isPage = (response) => Boolean(response?.ok && !response.redirected && (response.headers.get("content-type") || "").startsWith("text/html"));

async function keep(response) {
  if (isPage(response)) await (await caches.open(CACHE)).put(PAGE, response);
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(fetch(PAGE, { cache: "no-cache" }).then(keep).catch(() => {}));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await self.registration.navigationPreload?.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // З параметрами в адресі (повернення зі входу Google тощо) — завжди з сервера.
  if (request.mode !== "navigate" || request.method !== "GET" || url.pathname !== PAGE || url.search) return;
  const fresh = Promise.resolve(event.preloadResponse).then((early) => early || fetch(request));
  event.waitUntil(fresh.then((response) => keep(response.clone())).catch(() => {}));
  event.respondWith((async () => {
    const kept = await caches.open(CACHE).then((cache) => cache.match(PAGE)).catch(() => null);
    if (!kept) return fresh;
    // «Встигла» — це вся сторінка: заголовки, бувало, приходили за 0,2 с, а решта ще пів секунди.
    const whole = fresh.then(async (response) => isPage(response) ? new Response(await response.clone().arrayBuffer(), { headers: response.headers }) : null);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(kept), WAIT_MS); });
    // Під час викатки замість сторінки буває 502: збережена краща за помилку.
    return Promise.race([whole.then((response) => response || kept, () => kept), late]).finally(() => clearTimeout(timer));
  })());
});
