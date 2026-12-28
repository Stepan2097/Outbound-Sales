/**
 * Мережа дочірнього server.mjs, підмінена ззовні.
 *
 * Платні шляхи — водоспад Apify і виклик моделі — не мали тестів саме тому,
 * що «без шва в коді заглушку не поставити». Шов не потрібен: модуль,
 * підвантажений через `NODE_OPTIONS=--import`, виконується в тому ж процесі
 * до server.mjs і підміняє `globalThis.fetch`. Нічого в продакшн-коді для
 * цього міняти не треба, і сам код не знає, що його тестують.
 *
 * Що вміє:
 *   STUB_NETWORK_LOG      — файл, куди дописується кожен перехоплений виклик
 *                           (без токенів: вони лишаються в запиті й нікуди
 *                           не потрапляють);
 *   STUB_APIFY_ITEMS      — JSON {"<actor-id>": [ ...items ]}, що віддає актор;
 *   STUB_APIFY_RUN_USD    — ціна одного запуску актора (за замовчуванням 0.012);
 *   STUB_OPENROUTER_JSON  — рядок, який модель «повертає» як content;
 *   STUB_ANTHROPIC_JSON   — те саме для api.anthropic.com/v1/messages
 *                           (без нього — STUB_OPENROUTER_JSON);
 *   STUB_ANTHROPIC_STATUS — код відповіді Anthropic (напр. 401), щоб
 *                           перевірити запасний шлях;
 *   STUB_ANTHROPIC_SEQUENCE: JSON-масив відповідей моделі по черзі (остання повторюється);
 *   STUB_SITES: JSON {"<адреса>": "<html>" | {"to": "<куди веде>", "html": "…"}}, публічні сайти; інша адреса: 404
 *                           лише коли змінну задано;
 *   STUB_DELAY_MS         — скільки мілісекунд платний сервіс «думає» (одночасні виклики);
 *   STUB_ANTHROPIC_OUTPUT_TOKENS — скільки токенів відповіді порахує Anthropic (за замовчуванням 30);
 *   (вебпошук сигналів пише ще рядок «anthropic web_search brief=…» — що просили шукати).
 *
 * Будь-яка адреса, якої тут немає, кидає помилку: тест, що непомітно пішов у
 * справжній інтернет, — це тест, який одного дня спише гроші.
 */
import fs from "node:fs";

const LOG = process.env.STUB_NETWORK_LOG || "";
const APIFY_ITEMS = JSON.parse(process.env.STUB_APIFY_ITEMS || "{}");
const OPENROUTER_JSON = process.env.STUB_OPENROUTER_JSON || "";
const ANTHROPIC_JSON = process.env.STUB_ANTHROPIC_JSON ?? OPENROUTER_JSON;
const ANTHROPIC_STATUS = Number(process.env.STUB_ANTHROPIC_STATUS || 200);
/** Скільки «коштує» кожен запуск актора в заглушці. */
const SEQUENCE = JSON.parse(process.env.STUB_ANTHROPIC_SEQUENCE || "[]");
const SITES = process.env.STUB_SITES ? JSON.parse(process.env.STUB_SITES) : null;
const APIFY_RUN_USD = Number(process.env.STUB_APIFY_RUN_USD || 0.012);
const DELAY_MS = Number(process.env.STUB_DELAY_MS || 0);
const ANTHROPIC_OUTPUT_TOKENS = Number(process.env.STUB_ANTHROPIC_OUTPUT_TOKENS || 30);
const OPENROUTER_BASE = (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/+$/, "");

function note(line) {
  if (!LOG) return;
  try { fs.appendFileSync(LOG, `${line}\n`); } catch { /* тест прочитає менше, ніж було */ }
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const raw = typeof input === "string" ? input : input?.url ?? String(input);
  let url;
  try { url = new URL(raw); } catch { return realFetch(input, init); }

  // Сам сервер кличе себе (MCP-інструменти йдуть тим самим API): це не мережа, а петля.
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);

  if (url.hostname === "api.apify.com") {
    // Запуск і очікування (таск 10b3bb63 — лише об'єкт запуску каже, скільки він коштував):
    //   POST /v2/acts/<actor~id>/runs?…&maxTotalChargeUsd=…&waitForFinish=…  → запуск
    //   GET  /v2/datasets/<id>/items                                          → записи актора
    //   GET  /v2/actor-runs/<id>                                              → той самий запуск
    const run = (encoded) => ({ id: `run-${encoded}`, status: "SUCCEEDED", defaultDatasetId: `ds-${encoded}`, usageTotalUsd: APIFY_RUN_USD });
    const started = url.pathname.match(/^\/v2\/acts\/([^/]+)\/runs$/);
    if (started) {
      const actor = decodeURIComponent(started[1]).replace("~", "/");
      // Стеля витрат — те, заради чого цей виклик і рахують; токен не пишемо.
      note(`apify ${actor} charge=${url.searchParams.get("maxTotalChargeUsd")}`);
      if (DELAY_MS) await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      return json({ data: run(started[1]) }, 201);
    }
    const dataset = url.pathname.match(/^\/v2\/datasets\/ds-([^/]+)\/items$/);
    if (dataset) return json(APIFY_ITEMS[decodeURIComponent(decodeURIComponent(dataset[1])).replace("~", "/")] ?? []);
    const read = url.pathname.match(/^\/v2\/actor-runs\/run-([^/]+)$/);
    if (read) return json({ data: run(read[1]) });
    if (/^\/v2\/actor-runs\/[^/]+\/abort$/.test(url.pathname)) return json({ data: { status: "ABORTED" } });
  }

  if (url.hostname === "api.anthropic.com" && url.pathname === "/v1/messages") {
    // Що саме пішло: модель, версія API, чи є ключ (сам ключ — ніколи).
    const headers = new Headers(init.headers || {});
    let body = {};
    try { body = JSON.parse(init.body || "{}"); } catch { /* лишиться порожнім */ }
    const roles = (body.messages || []).map((message) => message.role).join(",");
    note(`anthropic messages model=${body.model} version=${headers.get("anthropic-version")} key=${headers.get("x-api-key") ? "present" : "absent"} system=${body.system ? "yes" : "no"} roles=${roles} temperature=${"temperature" in body ? "sent" : "none"}`);
    // The signal search (таск 92abd9df): what it was asked to look for, on one line.
    if ((body.tools || []).some((tool) => tool?.name === "web_search")) {
      note(`anthropic web_search brief=${String(body.messages?.[0]?.content || "").replace(/\s+/g, " ").slice(0, 600)}`);
    }
    if (DELAY_MS) await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    if (ANTHROPIC_STATUS !== 200) {
      return json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, ANTHROPIC_STATUS);
    }
    return json({
      id: "msg_stub",
      type: "message",
      role: "assistant",
      model: body.model,
      content: [{ type: "thinking", thinking: "", signature: "stub" }, { type: "text", text: SEQUENCE.length ? JSON.stringify(SEQUENCE.length > 1 ? SEQUENCE.shift() : SEQUENCE[0]) : ANTHROPIC_JSON }],
      stop_reason: "end_turn",
      usage: { input_tokens: 120, output_tokens: ANTHROPIC_OUTPUT_TOKENS }
    });
  }

  if (raw.startsWith(OPENROUTER_BASE)) {
    if (url.pathname.endsWith("/models")) {
      note("openrouter models");
      return json({ data: [{ id: "anthropic/claude-haiku-4.5" }, { id: "anthropic/claude-sonnet-5" }] });
    }
    if (url.pathname.endsWith("/chat/completions")) {
      note("openrouter chat");
      return json({
        id: "stub-1",
        model: "anthropic/claude-haiku-4.5",
        choices: [{ message: { role: "assistant", content: OPENROUTER_JSON } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      });
    }
  }

  if (SITES) {
    const page = SITES[`${url.origin}${url.pathname}`];
    note(`site ${url.origin}${url.pathname}`);
    const answer = new Response(page?.html ?? page ?? "", { status: page ? 200 : 404, headers: { "content-type": "text/html" } });
    Object.defineProperty(answer, "url", { value: page?.to || raw });
    return answer;
  }

  note(`НЕОЧІКУВАНА АДРЕСА ${url.origin}${url.pathname}`);
  throw new Error(`stub-network: тест не ходить у мережу, а код спробував ${url.origin}${url.pathname}`);
};
