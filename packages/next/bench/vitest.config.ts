import { defineConfig } from 'vitest/config'

// Benchmarks, not tests: `pnpm bench:content` runs them, `pnpm test` never does.
export default defineConfig({
  test: {
    include: ['bench/**/*.bench.ts'],
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    fileParallelism: false,
  },
})
