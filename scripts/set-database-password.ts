import { readFileSync, writeFileSync } from "node:fs";
import { readHidden } from "./read-hidden";

const file = ".env.local";
const content = readFileSync(file, "utf8");
const match = content.match(/^DATABASE_URL=(.+)$/m);
if (!match) throw new Error("DATABASE_URL is missing from .env.local");
const url = new URL(match[1].trim());
if (!["postgres:", "postgresql:"].includes(url.protocol))
  throw new Error("DATABASE_URL is not a PostgreSQL URL");
const password = await readHidden("New Supabase database password (hidden): ");
const again = await readHidden("Repeat the password (hidden): ");
if (!password || password !== again) throw new Error("Passwords are empty or do not match");
url.password = password;
writeFileSync(file, content.replace(match[0], () => `DATABASE_URL=${url.toString()}`), { flag: "w" });
process.stdout.write("Updated ignored .env.local. No password was printed.\n");
