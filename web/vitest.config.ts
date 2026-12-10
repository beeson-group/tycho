import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { globalSetup: ['test/bundle.ts'], hookTimeout: 30_000 } });
