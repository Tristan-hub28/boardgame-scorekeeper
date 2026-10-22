// Portable launcher: also works when npm is not available on PATH.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const child = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "0.0.0.0",
    "--port",
    "5173",
    "--strictPort",
  ],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
child.on("exit", (code) => process.exit(code ?? 0));
