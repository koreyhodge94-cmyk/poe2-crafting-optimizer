import { defineConfig } from "vite";
import { resolve } from "node:path";

// The guide app. data/build/*.json is served as static files (fetched by the worker).
export default defineConfig({
  root: resolve(__dirname, "web"),
  base: "./",
  publicDir: resolve(__dirname, "data/build"),
  build: { outDir: resolve(__dirname, "dist"), emptyOutDir: true },
  worker: { format: "es" },
});
