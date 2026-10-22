import { randomBytes } from "node:crypto";
import { createPasswordHash } from "../server/auth";
import { readHidden } from "./read-hidden";

const password = await readHidden("New shared password (hidden): ");
const confirmation = await readHidden("Repeat password (hidden): ");
if (password !== confirmation) throw new Error("Passwords do not match");
const passwordHash = await createPasswordHash(password);
process.stdout.write(`ACCESS_PASSWORD_HASH=${passwordHash}\n`);
process.stdout.write(`AUTH_SECRET=${randomBytes(32).toString("hex")}\n`);
process.stdout.write("Save these values only in ignored .env.local and Vercel server environment variables.\n");
