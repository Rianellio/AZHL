import { defineConfig } from "vitest/config";

// Integration suites create a database, run every migration and the seed per file.
export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
