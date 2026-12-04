import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// ops/outbound-data-backup: нічна копія тому /data (таск 462006c3). Скрипт запускається
// справжнім bash на тимчасових теках; logger і flock підмінено, бо на машині розробника
// їх може не бути. Тести деплою на сервері йдуть у node:20-alpine без bash: там цей файл
// пропускається, як і tests/auto-deploy-gate.test.mjs.

// fileURLToPath, бо .pathname лишає пробіл у шляху як %20, і bash такого файла не знаходить.
const script = fileURLToPath(new URL("../ops/outbound-data-backup", import.meta.url));
const hasBash = spawnSync("bash", ["-c", "true"]).status === 0;
const today = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

async function harness({ state = JSON.stringify({ version: 1, users: [{ id: "u-1" }] }) } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "outbound-data-backup-"));
  const bin = join(dir, "bin");
  const data = join(dir, "data");
  const backups = join(dir, "backups");
  const journal = join(dir, "journal.log");
  await mkdir(bin);
  await mkdir(join(data, "knowledge"), { recursive: true });
  await writeFile(journal, "");
  for (const [name, body] of [["logger", `echo "$*" >> ${JSON.stringify(journal)}`], ["flock", "true"]]) {
    await writeFile(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }
  await writeFile(join(data, "outbound-state.json"), state);
  await writeFile(join(data, "esp-journal.jsonl"), '{"seq":1}\n{"seq":2}\n{"seq":3,"half');
  await writeFile(join(data, ".secrets.key"), "ab".repeat(32));
  await writeFile(join(data, "knowledge", "note.md"), "# note\n");
  await writeFile(join(data, ".outbound-state.json.123.abcdef.tmp"), "{half");
  const run = (env = {}) => spawnSync("bash", [script], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TZ: process.env.TZ || "",
      OUTBOUND_DATA_DIR: data,
      OUTBOUND_BACKUP_DIR: backups,
      OUTBOUND_BACKUP_LOCK_FILE: join(dir, "backup.lock"),
      ...env
    },
    encoding: "utf8"
  });
  const archives = async () => (await readdir(backups).catch(() => [])).filter((name) => /^outbound-data-\d{4}-\d{2}-\d{2}\.tar\.gz$/.test(name)).sort();
  const unpack = async (name) => {
    const out = await mkdtemp(join(dir, "unpacked-"));
    const result = spawnSync("tar", ["-xzf", join(backups, name), "-C", out], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return out;
  };
  return { dir, data, backups, run, archives, unpack, journal: () => readFile(journal, "utf8"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("нічна копія: в архіві стан, журнал пошти й ключ; недописаний рядок журналу й тимчасові файли не йдуть", { skip: !hasBash }, async () => {
  const box = await harness();
  try {
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    const name = `outbound-data-${today()}.tar.gz`;
    assert.deepEqual(await box.archives(), [name]);
    const out = await box.unpack(name);
    assert.deepEqual(JSON.parse(await readFile(join(out, "outbound-state.json"), "utf8")), { version: 1, users: [{ id: "u-1" }] });
    assert.equal(await readFile(join(out, "esp-journal.jsonl"), "utf8"), '{"seq":1}\n{"seq":2}\n');
    assert.equal(await readFile(join(out, ".secrets.key"), "utf8"), "ab".repeat(32));
    assert.equal(await readFile(join(out, "knowledge", "note.md"), "utf8"), "# note\n");
    assert.ok(!(await readdir(out)).some((entry) => entry.endsWith(".tmp")), "тимчасовий файл потрапив у копію");
    // Том не чіпається: журнал у джерелі лишається з недописаним рядком.
    assert.ok((await readFile(join(box.data, "esp-journal.jsonl"), "utf8")).endsWith('"half'));
    // Копія і тека читаються лише власником: у копії лежить ключ шифрування.
    assert.equal((await stat(join(box.backups, name))).mode & 0o077, 0);
    assert.equal((await stat(box.backups)).mode & 0o077, 0);
    assert.ok(!(await readdir(box.backups)).some((entry) => entry.startsWith(".stage") || entry.endsWith(".partial")), "лишилось сміття від запуску");
    assert.match(await box.journal(), /Copied .* with the mail journal; 1 copies kept, 0 removed/);
  } finally {
    await box.cleanup();
  }
});

test("нічна копія: зберігаються останні 14, старіші прибираються; повторний запуск того ж дня не плодить копій", { skip: !hasBash }, async () => {
  const box = await harness();
  try {
    await mkdir(box.backups, { recursive: true });
    const old = Array.from({ length: 16 }, (_, index) => `outbound-data-2026-11-${String(index + 1).padStart(2, "0")}.tar.gz`);
    for (const name of old) await writeFile(join(box.backups, name), "old");
    await writeFile(join(box.backups, "notes.txt"), "чужий файл у теці копій");
    assert.equal(box.run().status, 0);
    const kept = await box.archives();
    assert.equal(kept.length, 14);
    assert.equal(kept.at(-1), `outbound-data-${today()}.tar.gz`);
    assert.deepEqual(kept.slice(0, 13), old.slice(3), "прибрано не найстаріші копії");
    assert.equal(await readFile(join(box.backups, "notes.txt"), "utf8"), "чужий файл у теці копій");
    assert.equal(box.run().status, 0);
    assert.equal((await box.archives()).length, 14);
  } finally {
    await box.cleanup();
  }
});

test("нічна копія: зіпсований файл стану не стає копією, старі копії лишаються", { skip: !hasBash }, async () => {
  const box = await harness({ state: '{"version":1,"users":[' });
  try {
    await mkdir(box.backups, { recursive: true });
    await writeFile(join(box.backups, "outbound-data-2026-11-30.tar.gz"), "old");
    const result = box.run({ OUTBOUND_BACKUP_KEEP: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not a JSON object/);
    assert.deepEqual(await box.archives(), ["outbound-data-2026-11-30.tar.gz"]);
    assert.match(await box.journal(), /FAILED: outbound-state\.json in the volume is not a JSON object/);
    assert.ok(!(await readdir(box.backups)).some((entry) => entry.startsWith(".stage") || entry.endsWith(".partial")));
  } finally {
    await box.cleanup();
  }
});

test("нічна копія: без тому чи без файла стану скрипт падає з поясненням і нічого не пише", { skip: !hasBash }, async () => {
  const box = await harness();
  try {
    await rm(join(box.data, "outbound-state.json"));
    const noState = box.run();
    assert.equal(noState.status, 1);
    assert.match(noState.stderr, /has no outbound-state\.json/);
    const noVolume = box.run({ OUTBOUND_DATA_DIR: join(box.dir, "missing") });
    assert.equal(noVolume.status, 1);
    assert.match(noVolume.stderr, /Cannot find the data volume/);
    assert.deepEqual(await box.archives(), []);
  } finally {
    await box.cleanup();
  }
});
