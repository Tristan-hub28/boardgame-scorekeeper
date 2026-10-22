import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const api = spawn(process.execPath, ["--env-file=.env.local", "--import", "tsx", "scripts/dev-api.ts"],
  { cwd: root, stdio: "inherit", windowsHide: true });
const vite = spawn(process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "localhost", "--port", "5173", "--strictPort"],
  { cwd: root, stdio: "inherit", windowsHide: true });
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  api.kill();
  vite.kill();
  process.exitCode = code;
}
api.on("exit", (code) => stop(code || 1));
vite.on("exit", (code) => stop(code || 1));
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
