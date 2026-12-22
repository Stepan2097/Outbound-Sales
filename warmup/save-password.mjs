/**
 * Save a LinkedIn password for one account, encrypted, from standard input:
 *   … | node warmup/save-password.mjs <wl_accounts.id>
 * Standard input rather than an argument, so it is in no process list or history.
 */
import { anty } from "./db.mjs";
import { sealAccess } from "./account-access.mjs";

let password = "";
for await (const chunk of process.stdin) password += chunk;
password = password.replace(/[\r\n]+$/, "");
const id = process.argv[2];
if (!id || !password) { console.error("Потрібні id акаунта і пароль на вході"); process.exit(1); }
const rows = await anty.from("wl_accounts").select("id,label,password_cipher").eq("id", id).rows();
if (rows.length !== 1) { console.error("Акаунт не знайдено"); process.exit(1); }
await anty.from("wl_accounts").update({ password_cipher: sealAccess(rows[0], { password }), updated_at: new Date().toISOString() }).eq("id", id).rows();
console.log(`Пароль збережено зашифрованим: ${rows[0].label}`);
process.exit(0);
