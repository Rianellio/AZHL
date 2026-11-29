import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    // The service integration suite builds a migrated, seeded database first.
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
