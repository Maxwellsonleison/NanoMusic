import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command, mode }) => ({
  plugins: [react()],
  define: {
    // Never embed a private notice merely because it is present on the build machine.
    __NANOMUSIC_LOCAL_TERMS__: JSON.stringify(
      mode === "local-terms" ? readFileSync(new URL("./legal/NanoMusic.zh-CN.txt", import.meta.url), "utf8") : "",
    ),
    // Cargo reads the inherited environment too. Vite's .env files and
    // NODE_ENV must not turn on diagnostics in a packaged frontend.
    __NANOMUSIC_SCENE_DIAGNOSTICS__: JSON.stringify(
      command === "serve" || process.env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS === "1",
    ),
  },
  server: {
    host: process.env.TAURI_DEV_HOST || "127.0.0.1",
    strictPort: true,
    port: 5173,
    watch: {
      // Use polling instead of native file watching on Windows to avoid EBUSY errors
      usePolling: process.platform === "win32",
      // Poll every 1 second (1000ms)
      interval: 1000,
      // Completely exclude src-tauri directory from watching
      ignored: [
        '**/src-tauri/**',
        '**/target/**',
        '**/dist/**',
        '**/node_modules/**'
      ]
    }
  }
}));
