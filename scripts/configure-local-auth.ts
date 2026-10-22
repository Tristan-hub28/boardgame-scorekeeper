import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createPasswordHash } from "../server/auth";
import { readHidden } from "./read-hidden";

const password = await readHidden("Shared test access password (hidden, at least 12 characters): ");
const confirmation = await readHidden("Repeat password (hidden): ");
if (password !== confirmation) throw new Error("Passwords do not match");
const hash = await createPasswordHash(password);
const secret = randomBytes(32).toString("hex");
const file = ".env.local";
let content = readFileSync(file, "utf8");
for (const name of ["ACCESS_PASSWORD_HASH", "AUTH_SECRET", "APP_ORIGIN"])
  content = content.replace(new RegExp(`^${name}=.*(?:\\r?\\n|$)`, "gm"), "");
if (!content.endsWith("\n")) content += "\n";
content += `APP_ORIGIN=http://localhost:5173\nACCESS_PASSWORD_HASH=${hash}\nAUTH_SECRET=${secret}\n`;
writeFileSync(file, content);
process.stdout.write("Local access is configured in ignored .env.local; no password or secret was printed.\n");
