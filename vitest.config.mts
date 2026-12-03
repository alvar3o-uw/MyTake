import react from "@vitejs/plugin-react";
import { defaultExclude, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          exclude: [...defaultExclude, "**/*.test.tsx"],
        },
      },
      {
        plugins: [react()],
        resolve: { tsconfigPaths: true },
        test: {
          name: "view",
          environment: "jsdom",
          include: ["**/*.test.tsx"],
          setupFiles: ["tests/view-env.ts"],
        },
      },
    ],
  },
});
