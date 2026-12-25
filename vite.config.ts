import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/web",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../../dist/public",
    emptyOutDir: true,
    target: ["chrome91", "safari16.4"],
  },
  server: {
    host: "127.0.0.1",
    port: 5180,
    proxy: {
      "/ws": {
        target: "ws://127.0.0.1:18443",
        ws: true,
      },
    },
  },
});
