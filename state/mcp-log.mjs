import { appendFile, readFile } from "node:fs/promises";

/**
 * Журнал дій ChatGPT і Claude в Outbound (власник 30.11: «щоб в разі чого по логах глянути, хто
 * накосячив»): хто, через який клієнт, що зробив, з якого акаунта, кому, з яким текстом і чи вдалося.
 * Рядок на дію, лише дописується — поруч зі станом робочого простору.
 */
let path = "";

export function useMcpLog(file) {
  path = file;
}

export async function logMcp(entry) {
  if (!path) return;
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  await appendFile(path, `${line}\n`, "utf8").catch((error) => console.warn(`[mcp-log] ${error.message}`));
}

/** The newest entries first. */
export async function readMcpLog({ limit = 200 } = {}) {
  if (!path) return [];
  let text = "";
  try { text = await readFile(path, "utf8"); } catch { return []; }
  return text.split("\n").filter(Boolean).slice(-limit).reverse().map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}
