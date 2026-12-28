import { readFileSync } from "node:fs";
import { availableParallelism, cpus, freemem, totalmem } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(import("node:fs"), async (importOriginal) => ({
  ...(await importOriginal()),
  readFileSync: vi.fn(),
}));
vi.mock(import("node:os"), async (importOriginal) => ({
  ...(await importOriginal()),
  availableParallelism: vi.fn(),
  cpus: vi.fn(),
  freemem: vi.fn(),
  totalmem: vi.fn(),
}));

const { createAutoConcurrencyController } = await vi.importActual<
  typeof import("../../src/infrastructure/auto-concurrency")
>("../../src/infrastructure/auto-concurrency");
const { monitorHostResources } = await vi.importActual<
  typeof import("../../src/infrastructure/host-resources")
>("../../src/infrastructure/host-resources");

const originalPlatform = process.platform;

interface HostFixture {
  readonly files: Map<string, string>;
  setCpuUsage(value: number): void;
  setFreeMemory(value: number): void;
}

interface Settings {
  readonly available?: number;
  readonly cpuCount?: number;
  readonly cpuUsage?: number;
  readonly files?: Readonly<Record<string, string>>;
  readonly freeMemory?: number;
  readonly totalMemory?: number;
}

/**
 * Restore `process.platform` after a resource-reader test.
 * @example `restoreTestPlatform()` restores the original platform.
 */
function restoreTestPlatform(): void {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: originalPlatform,
  });
}

/**
 * Set the platform value used by resource-reader tests.
 * @param platform Platform name to expose through `process.platform`.
 * @example `setTestPlatform("linux")` enables cgroup fixture paths.
 */
function setTestPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });
}

/**
 * Configure deterministic CPU, memory, and cgroup samples.
 * @param settings Optional host values and virtual file contents.
 * @returns The virtual file map and controls for changing resource samples.
 * @example `setupHost({ cpuCount: 4 })` creates four CPU fixtures.
 */
function setupHost(settings: Settings = {}): HostFixture {
  const cpuCount = settings.cpuCount ?? 4;
  let cpuUsage = settings.cpuUsage ?? 50;
  let freeMemory = settings.freeMemory ?? 500;
  let tick = 0;
  const files = new Map(Object.entries(settings.files ?? {}));
  vi.mocked(availableParallelism).mockReturnValue(settings.available ?? 4);
  vi.mocked(cpus).mockImplementation(() => {
    tick++;
    return Array.from({ length: cpuCount }, () => ({
      model: "fixture",
      speed: 1000,
      times: {
        idle: tick * (100 - cpuUsage),
        irq: 0,
        nice: 0,
        sys: 0,
        user: tick * cpuUsage,
      },
    }));
  });
  vi.mocked(freemem).mockImplementation(() => freeMemory);
  vi.mocked(totalmem).mockReturnValue(settings.totalMemory ?? 1000);
  vi.mocked(readFileSync).mockImplementation((file) => {
    const contents = files.get(String(file));
    if (contents === undefined)
      throw new Error(`Missing fixture: ${String(file)}`);
    return contents;
  });
  return {
    files,
    setCpuUsage(value) {
      cpuUsage = value;
    },
    setFreeMemory(value) {
      freeMemory = value;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  setTestPlatform("linux");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  restoreTestPlatform();
});

describe("adaptive concurrency and host sampling", () => {
  it("derives limits from cgroup constraints and adapts to load", async () => {
    // Arrange
    setupHost({
      available: 8,
      cpuCount: 8,
      files: {
        "/proc/self/cgroup": "0::/tenant group/job\n",
        "/proc/self/mountinfo":
          "29 23 0:26 /tenant\\040group /sys/fs/cgroup/my\\040group rw - cgroup2 cgroup rw\n",
        "/sys/fs/cgroup/my group/cpu.max": "max 100000",
        "/sys/fs/cgroup/my group/job/cpu.max": "150000 100000",
        "/sys/fs/cgroup/my group/job/cpuset.cpus.effective": "0-2,4",
        "/sys/fs/cgroup/my group/job/memory.current": "700",
        "/sys/fs/cgroup/my group/job/memory.max": "1000",
        "/sys/fs/cgroup/my group/memory.current": "1000",
        "/sys/fs/cgroup/my group/memory.max": "1200",
      },
    });
    // Act
    const controller = createAutoConcurrencyController();
    await vi.advanceTimersByTimeAsync(3000);
    // Assert
    expect(controller?.maxConcurrency).toBe(2);
    expect(controller?.currentConcurrency).toBeGreaterThanOrEqual(1);
    const revision = controller?.revision;
    const waiting = controller?.waitForChange(revision ?? -1);
    controller?.close();
    await waiting;
    controller?.close();
  });

  it("falls back to host CPU count when parallelism is unavailable", () => {
    // Arrange
    setupHost({ available: 8, cpuCount: 6 });
    vi.mocked(availableParallelism).mockImplementation(() => {
      throw new Error("parallelism unavailable");
    });
    // Act
    const controller = createAutoConcurrencyController();
    // Assert
    expect(controller?.maxConcurrency).toBe(6);
    controller?.close();
  });

  it("skips resource samples with invalid memory readings", () => {
    // Arrange
    setupHost({ cpuCount: 4 });
    vi.mocked(freemem).mockReturnValue(NaN);
    // Act & Assert: invalid startup memory readings disable the controller.
    expect(createAutoConcurrencyController()).toBeUndefined();
  });

  it("falls back to host parallelism when cgroup reads fail", () => {
    // Arrange
    setupHost({ available: 3, cpuCount: 8 });
    vi.mocked(readFileSync).mockImplementation(() => {
      throw new Error("cgroups unavailable");
    });
    // Act
    const controller = createAutoConcurrencyController();
    // Assert
    expect(controller?.maxConcurrency).toBe(3);
    controller?.close();
  });

  it("samples host resources until the monitor finishes", async () => {
    // Arrange
    setupHost({
      cpuCount: 4,
      cpuUsage: 25,
      freeMemory: 500,
      totalMemory: 1000,
    });
    const finish = monitorHostResources();
    // Act
    await vi.advanceTimersByTimeAsync(3500);
    const usage = finish();
    // Assert
    expect(usage.sampleCount).toBeGreaterThanOrEqual(2);
    expect(usage.sampleIntervalMs).toBe(1000);
    expect(usage.samples.length).toBeGreaterThan(0);
    expect(usage.totalMemoryBytes).toBe(1000);
    expect(usage.minFreeMemoryBytes).toBe(500);
  });

  it("records sampling errors without throwing", () => {
    // Arrange
    setupHost({ cpuCount: 4 });
    vi.mocked(freemem).mockImplementationOnce(() => {
      throw new Error("memory probe failed");
    });
    const finish = monitorHostResources();
    // Act
    const usage = finish();
    // Assert
    expect(usage.error).toContain("memory probe failed");
  });
});
