// Writes the packet test's plan (scripts/test-fw.sh). Not part of `npm test`.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/fw/plan.test.ts'], environment: 'node' },
});
