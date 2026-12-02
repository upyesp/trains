import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Mirrors astro.config.mjs so modules see the same build stamp in tests.
  define: { __STATIONS_REV__: JSON.stringify('test') },
  test: {
    include: ['src/**/*.test.ts'],
  },
});
