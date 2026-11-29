import path from "node:path"

export default {
  root: import.meta.dirname,
  resolve: {
    alias: {
      vitest: path.resolve(import.meta.dirname, "../apps/cloud/node_modules/vitest"),
      "drizzle-orm": path.resolve(import.meta.dirname, "../apps/cloud/node_modules/drizzle-orm"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    pool: "forks",
  },
}
