// INJECTOR ENGINE dev server: same code base, its own port, injector.html at "/".
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const injectorAtRoot: Plugin = {
  name: "injector-at-root",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url === "/" || req.url?.startsWith("/?")) req.url = "/injector.html" + (req.url.slice(1) || "");
      next();
    });
  },
};

export default defineConfig({
  cacheDir: "node_modules/.vite-injector",
  plugins: [react(), injectorAtRoot],
  server: { port: 5174, strictPort: true },
  build: { rollupOptions: { input: { injector: "injector.html" } }, outDir: "dist-injector" },
});
