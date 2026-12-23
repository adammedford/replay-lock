import { defineConfig } from "vitest/config";
import { stillholds } from "stillholds/vite";

export default defineConfig({
  plugins: [stillholds()],
  test: {
    include: ["test/dogfood/**/*.test.ts"],
  },
});
