import { defineConfig } from "vite";

export default defineConfig({
  cacheDir: ".vite-cache",
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:8787", changeOrigin: false },
    },
  },
});
