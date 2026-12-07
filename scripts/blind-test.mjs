#!/usr/bin/env node
/**
 * Сліпа перевірка чернеток (таск dae44e78, критерій 3). Для кожної з 30 відкладених ситуацій
 * (розмова до моменту, коли Степан відповів) пише відповідь тим самим запитом, що й «До роботи»:
 * правила, 3-5 найближчих ходів, каталог «Смислів», та сама перевірка й один повтор.
 * Відкладені ситуації в бібліотеку ходів не входили (таск 948e59cc), тож модель їх не бачила.
 *
 * Друкує лише числа. Тексти пише у файл, справжньої відповіді Степана не читає.
 *
 *   ANTHROPIC_API_KEY=… node scripts/blind-test.mjs --situations holdout-30.jsonl --state <data>/outbound-state.json --out replies.jsonl
 *
 * --state: шлях до файла стану; каталог «Смислів» читається з pitch/index.json поруч із ним.
 */
import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../state/atomic-write.mjs";
import { DEFAULT_RULES } from "../state/writing-rules.mjs";
import { nearestMoves } from "../knowledge/stepan.mjs";
import { NO_PRODUCT_RULE, checkDraft, replyDraftMessages } from "../triage/draft-prompt.mjs";
import { loadPitchBook, pitchCatalogForPrompt } from "../knowledge/pitch.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => (value.startsWith("--") ? [...pairs, [value.slice(2), all[index + 1]]] : pairs), []));
const key = String(process.env.ANTHROPIC_API_KEY || "").trim();
if (!key || !args.situations || !args.out || !args.state) {
  console.error("Потрібні ANTHROPIC_API_KEY, --situations, --state і --out.");
  process.exit(2);
}
const model = String(process.env.ANTHROPIC_WRITING_MODEL || "").trim() || "claude-sonnet-5-5";
await loadPitchBook(args.state);
const product = { id: "", name: "ADvantage", catalog: pitchCatalogForPrompt(), rule: NO_PRODUCT_RULE };
const situations = readFileSync(args.situations, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function ask(messages) {
  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const turns = messages.filter((message) => message.role !== "system").map((message) => ({ role: message.role, content: message.content }));
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 4000, output_config: { effort: "low" }, system, messages: turns })
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Anthropic HTTP ${response.status}`);
  const content = (JSON.parse(body).content || []).filter((block) => block.type === "text").map((block) => block.text).join("");
  const match = content.match(/\{[\s\S]*\}/);
  return String(match ? JSON.parse(match[0]).text || "" : "").trim();
}

async function write(situation) {
  // Знеособлений набір: «lead» це лід, «stepan» це ми.
  const conversation = situation.context.slice(-20).map((message) => ({ from: message.from === "lead" ? "them" : "us", text: String(message.text || "").slice(0, 1500), at: message.at || null }));
  const kind = conversation.at(-1)?.from === "them" ? "reply" : "follow-up";
  const input = {
    kind,
    rules: DEFAULT_RULES.linkedin,
    moves: nearestMoves({ conversation, contact: {}, kind, limit: 4 }),
    scenario: null,
    campaignApproach: null,
    followUpNumber: kind === "follow-up" ? conversation.reduce((count, message) => (message.from === "us" ? count + 1 : 0), 0) : null,
    contact: {},
    product,
    writingAs: { name: "" },
    conversation
  };
  const messages = replyDraftMessages(input);
  let text = await ask(messages);
  let issues = checkDraft(text, input);
  let retried = false;
  if (issues.length && text) {
    retried = true;
    text = await ask([...messages, { role: "assistant", content: JSON.stringify({ text }) }, { role: "user", content: `Fix this and return the whole message again as strict JSON {"text": "..."}: ${issues.join(" ")}` }]);
    issues = checkDraft(text, input);
  }
  return { id: situation.id, kind, moves: input.moves.map((move) => move.id), retried, issues, text };
}

const results = [];
const queue = [...situations];
await Promise.all([0, 1, 2].map(async () => {
  while (queue.length) {
    const situation = queue.shift();
    try {
      results.push(await write(situation));
    } catch (error) {
      results.push({ id: situation.id, error: String(error?.message || error), text: "" });
    }
  }
}));
results.sort((left, right) => left.id.localeCompare(right.id));
await writeFileAtomic(args.out, results.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
console.log(JSON.stringify({
  model,
  situations: situations.length,
  written: results.filter((row) => row.text).length,
  errors: results.filter((row) => row.error).length,
  retried: results.filter((row) => row.retried).length,
  stillWithIssues: results.filter((row) => row.issues?.length).length,
  kinds: results.reduce((acc, row) => ({ ...acc, [row.kind || "?"]: (acc[row.kind || "?"] || 0) + 1 }), {})
}));
