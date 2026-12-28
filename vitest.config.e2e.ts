import { defineConfig } from "vitest/config";

const config = defineConfig({
  cacheDir: "temp/.vitest/e2e",
  environments: { ssr: { resolve: { conditions: ["source"] } } },
  test: {
    clearMocks: true,
    coverage: {
      enabled: true,
      exclude: ["**/*.spec.ts", "src/**/__tests__"],
      include: ["src/**/*.ts"],
      reportsDirectory: "coverage/e2e",
      thresholds: {
        branches: 45,
        functions: 45,
        lines: 45,
        perFile: true,
        statements: 45,
      },
    },
    fsModuleCachePath: "temp/.vitest-cache/e2e",
    include: ["tests/e2e/**/*.e2e.ts"],
    mockReset: true,
    name: "task-runner-e2e",
    restoreMocks: true,
    setupFiles: ["vitest.setup.ts"],
    silent: true,
    testTimeout: 60_000,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});

export default config;
