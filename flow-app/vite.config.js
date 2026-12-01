import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// React Flow page on 5174; live updates and saves go to the live-ui server on 4317.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/canvas-events": "http://127.0.0.1:4317",
      "/canvas-save": "http://127.0.0.1:4317",
    },
  },
});
