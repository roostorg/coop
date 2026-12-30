import { defineConfig } from 'vitest/config';

import config from './vitest.config.js';

export default defineConfig({
  ...config,
  test: {
    ...config.test,
    include: ['**/__tests__/**/*.[jt]s?(x)', '**/*.integ.test.ts'],
    // Write analytics rows immediately so tests can read them back without
    // waiting out the buffer (test/integ/wait.ts relies on write order).
    env: { ANALYTICS_BATCH_FLUSH_MS: '0' },
    exclude: ['node_modules/**', 'build/**', 'e2e/**'],
    coverage: {
      ...config.test?.coverage,
      reportsDirectory: 'reports/coverage-integ',
    },
  },
});
