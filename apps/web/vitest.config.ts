import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The app's tsconfig preserves JSX for Next.js; component tests need it compiled (React's
  // automatic runtime). Test-only — Next's own build is unaffected.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    // The service integration suite builds a migrated, seeded database first.
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
