/**
 * Тестовий вхід до функцій server.mjs, у яких немає короткого маршруту.
 *
 * Збагачення, аналітика, ліміти витрат і тексти живуть усередині server.mjs і працюють у справжніх
 * екранах, але дійти до них у тесті можна було лише старими адресами, які прибрано 28.12 (таск
 * a9718c4c). Цей модуль підвантажується тестом через `NODE_OPTIONS=--import` і дописує до коду
 * сервера адреси `/api/bench/…` в мить завантаження. У самому server.mjs їх немає, на проді теж.
 */
import { register } from "node:module";

const BENCH = `
async function benchRoute(request, response, url) {
  if (request.method !== "POST" || !url.pathname.startsWith("/api/bench/")) return false;
  const body = await readJson(request);
  const prospect = body.prospectId ? findProspect(body.prospectId) : null;
  switch (url.pathname.slice("/api/bench/".length)) {
    case "import": {
      const byKey = new Map(state.prospects.map((row) => [row.dedupeKey, row]));
      for (const row of body.prospects.map(normalizeProspect)) byKey.set(row.dedupeKey, { ...(byKey.get(row.dedupeKey) ?? {}), ...row });
      state.prospects = [...byKey.values()];
      break;
    }
    case "enrich":
      prospect.contactDiscovery = await enrichProspectContacts(prospect, { product: body.productId ? signalProductText(cleanText(body.productId)) : "" });
      recordLeadResearch(prospect, { stage: "contact_enriched", summary: "bench", contactDiscovery: prospect.contactDiscovery, warnings: prospect.contactDiscovery.warnings });
      break;
    case "analyze":
      await ensureLeadIntelligenceSnapshot(prospect, { force: true, useAi: body.useAi !== false, refreshReason: "manual_refresh" });
      break;
    case "prepare":
      if (!body.onlyText) prospect.contactDiscovery ||= await enrichProspectContacts(prospect);
      if (!body.onlyText) await ensureLeadIntelligenceSnapshot(prospect, { force: false, useAi: body.useIntelligenceAi !== false, refreshReason: "prepare_outreach" });
      prospect.outreach = await prepareAndLogOutreach(prospect, "balanced", "SEQUENCE_GENERATION", { source: "bench", actor: null, language: body.language || "", approachIndex: body.approachIndex });
      prospect.status = statusAfterOutreachPlan(prospect.outreach);
      break;
    case "interaction":
      state.interactions.unshift(normalizeInteraction(prospect.id, body));
      break;
    case "transcript-key":
      state.transcriptVault = encryptSecret(body.apiToken);
      break;
    default:
      return false;
  }
  await writePersistentWorkspaceState();
  sendJson(response, 200, publicState());
  return true;
}
`;
const ANCHOR = "  noteOldRoute(request, url, 404);\n";

const hooks = `
export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (!url.endsWith("/server.mjs")) return loaded;
  const source = Buffer.from(loaded.source).toString("utf8");
  const anchor = ${JSON.stringify(ANCHOR)};
  if (source.split(anchor).length !== 2) throw new Error("bench-routes: не знайшов місця в server.mjs");
  return { ...loaded, source: source.replace(anchor, () => "  if (await benchRoute(request, response, url)) return;\\n" + anchor) + ${JSON.stringify(BENCH)} };
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);
