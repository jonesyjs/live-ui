import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The canvas page runs on 5173; live updates and saves go to the live-ui server on 4317.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/canvas-events": "http://127.0.0.1:4317",
      "/canvas-save": "http://127.0.0.1:4317",
      "/canvas-state": "http://127.0.0.1:4317",
    },
  },
});
