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

const {
  readCgroupMemory,
  readCpuLimitV1,
  readCpuLimitV2,
  readCpusetLimit,
  readInheritedCpusetLimit,
  readMemoryConstraint,
} = await vi.importActual<
  typeof import("../../src/infrastructure/cgroup-limits")
>("../../src/infrastructure/cgroup-limits");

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

describe("cgroup limit readers", () => {
  it("reads v1 and v2 CPU quotas and cpusets", () => {
    // Arrange
    setupHost({
      files: {
        "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000",
        "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "500000",
        "/sys/fs/cgroup/cpuset/cpuset.cpus.effective": "0-2,4",
        "/sys/fs/cgroup/cpusetbad/cpuset.cpus.effective": "bogus",
        "/sys/fs/cgroup/inherit/cpuset.cpus": "2-5",
        "/sys/fs/cgroup/inherit/job/cpuset.cpus": "0-3",
        "/sys/fs/cgroup/inheritnone/job/cpuset.cpus": "bad",
        "/sys/fs/cgroup/unlimited/cpu.cfs_period_us": "100000",
        "/sys/fs/cgroup/unlimited/cpu.cfs_quota_us": "-1",
        "/sys/fs/cgroup/v2/cpu.max": "150000 100000",
        "/sys/fs/cgroup/v2bad/cpu.max": "invalid",
        "/sys/fs/cgroup/v2max/cpu.max": "max 100000",
      },
    });
    // Act & Assert
    expect(readCpuLimitV1("/sys/fs/cgroup/cpu")).toBe(5);
    expect(readCpuLimitV1("/sys/fs/cgroup/unlimited")).toBeUndefined();
    expect(readCpuLimitV1("/sys/fs/cgroup/missing")).toBeUndefined();
    expect(readCpuLimitV2("/sys/fs/cgroup/v2/cpu.max")).toBe(1.5);
    expect(readCpuLimitV2("/sys/fs/cgroup/v2max/cpu.max")).toBeUndefined();
    expect(readCpuLimitV2("/sys/fs/cgroup/v2bad/cpu.max")).toBeUndefined();
    expect(readCpusetLimit("/sys/fs/cgroup/cpuset/cpuset.cpus.effective")).toBe(
      4,
    );
    expect(
      readCpusetLimit("/sys/fs/cgroup/cpusetbad/cpuset.cpus.effective"),
    ).toBeUndefined();
    expect(
      readInheritedCpusetLimit([
        "/sys/fs/cgroup/inherit/job",
        "/sys/fs/cgroup/inherit",
      ]),
    ).toBe(2);
    expect(
      readInheritedCpusetLimit(["/sys/fs/cgroup/inheritnone/job"]),
    ).toBeUndefined();
  });

  it("pairs memory limits with current-usage paths", () => {
    // Arrange
    setupHost({
      files: {
        "/sys/fs/cgroup/mem/memory.current": "400",
        "/sys/fs/cgroup/mem/memory.max": "1000",
        "/sys/fs/cgroup/memmax/memory.max": "max",
      },
    });
    // Act & Assert
    expect(
      readMemoryConstraint(
        "/sys/fs/cgroup/mem/memory.max",
        "/sys/fs/cgroup/mem/memory.current",
      ),
    ).toEqual({
      currentPath: "/sys/fs/cgroup/mem/memory.current",
      limit: 1000,
    });
    expect(
      readMemoryConstraint("/sys/fs/cgroup/memmax/memory.max", "/x"),
    ).toBeUndefined();
    expect(readMemoryConstraint("/missing", "/x")).toBeUndefined();
  });

  it("derives effective memory headroom from cgroup constraints", () => {
    // Arrange
    setupHost({
      files: {
        "/sys/fs/cgroup/mem/job-bad/memory.current": "not-a-number",
        "/sys/fs/cgroup/mem/job-bad/memory.max": "500",
        "/sys/fs/cgroup/mem/job/memory.current": "400",
        "/sys/fs/cgroup/mem/job/memory.max": "1000",
      },
    });
    // Act & Assert
    expect(
      readCgroupMemory({
        memoryConstraints: [
          { currentPath: "/sys/fs/cgroup/mem/job/memory.current", limit: 1000 },
          {
            currentPath: "/sys/fs/cgroup/mem/job-bad/memory.current",
            limit: 500,
          },
        ],
      }),
    ).toEqual({ free: 600, total: 1000 });
    expect(readCgroupMemory({})).toBeUndefined();
    expect(readCgroupMemory({ memoryConstraints: [] })).toBeUndefined();
    expect(
      readCgroupMemory({
        memoryConstraints: [{ currentPath: "/missing", limit: 10 }],
      }),
    ).toBeUndefined();
  });
});
