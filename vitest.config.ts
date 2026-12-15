import { defineConfig } from "vitest/config";

// Tests run from the repo root (vite.config.ts points the app at web/).
export default defineConfig({ test: { root: __dirname, include: ["tests/**/*.test.ts"], testTimeout: 600000 } });
