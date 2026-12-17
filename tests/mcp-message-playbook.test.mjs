import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crmTools } from "../state/crm-tools.mjs";
import { instructionsFor } from "../state/mcp.mjs";

test("message_playbook: чат отримує плейбук з діалогів Степана, і вступ велить читати його перед текстом", async () => {
  const ok = (data, summary) => ({ structuredContent: data, summary });
  const tools = crmTools({ crm: async () => ({ status: 200, data: [] }), me: { id: "u1", email: "a@b.c" }, ok, fail: (m) => ({ isError: true, m }), outboundDraft: null });
  const answer = await tools.message_playbook();
  const text = answer.structuredContent.playbook;
  assert.equal(text, readFileSync(new URL("../state/message-playbook.md", import.meta.url), "utf8"));
  for (const must of [/Перше повідомлення/, /Місток до продукту/, /Дзвінок/, /Фоллоу-апи/, /Кому не писати/, /Чого не робити/, /63%/]) assert.match(text, must);
  const intro = instructionsFor({ crm: true, who: "a@b.c" });
  assert.match(intro, /message_playbook/);
  assert.match(intro, /до 300 знаків/);
});
