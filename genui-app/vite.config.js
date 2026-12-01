import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Generative UI page on 5175; live specs and UI events go to the live-ui server on 4317.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { rollupOptions: { input: { index: "index.html", voice: "voice.html" } } },  // two pages: screen and Voice tab
  server: {
    port: 5175,
    strictPort: true,
    proxy: {
      "/genui-events": "http://127.0.0.1:4317",
      "/ui-event": "http://127.0.0.1:4317",
      "/voice-events": "http://127.0.0.1:4317",
    },
  },
});
