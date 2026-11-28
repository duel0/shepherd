import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // The operator and Injector run concurrently; their dependency caches must not overlap.
  cacheDir: "node_modules/.vite-operator",
  plugins: [react()],
  server: { port: 5173 },
});
