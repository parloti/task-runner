import { defineConfig } from "vitest/config";

const config = defineConfig({
  cacheDir: "temp/.vitest/unit",
  environments: { ssr: { resolve: { conditions: ["source"] } } },
  test: {
    clearMocks: true,
    coverage: {
      enabled: true,
      include: ["src/**/*.ts", "tests/support/**/*.ts"],
      reportsDirectory: "coverage/unit",
      thresholds: {
        branches: 95,
        functions: 95,
        lines: 95,
        perFile: true,
        statements: 95,
      },
    },
    fsModuleCachePath: "temp/.vitest-cache/unit",
    include: ["src/**/*.spec.ts", "tests/support/**/*.spec.ts"],
    mockReset: true,
    name: "task-runner-unit",
    restoreMocks: true,
    setupFiles: ["vitest.setup.ts"],
    silent: true,
    testTimeout: 60_000,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});

export default config;
