import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The completability sweep runs the planner bot over 120 courses.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    slowTestThreshold: 2_000,
  },
});
