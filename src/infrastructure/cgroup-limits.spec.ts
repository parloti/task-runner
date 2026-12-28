import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  readCgroupMemory,
  readCpuLimitV1,
  readCpuLimitV2,
  readCpusetLimit,
  readInheritedCpusetLimit,
  readMemoryConstraint,
} from "./cgroup-limits";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

const createDirectory = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), "runner-cgroup-"));
  directories.push(directory);
  return directory;
};

const write = (directory: string, name: string, content: string): void => {
  writeFileSync(path.join(directory, name), content);
};

describe("cgroup limit readers", () => {
  it("reads v1 cpu quotas and treats negative quotas as unlimited", () => {
    // Arrange
    const directory = createDirectory();
    write(directory, "cpu.cfs_quota_us", "200000");
    write(directory, "cpu.cfs_period_us", "100000");

    // Act & Assert
    expect(readCpuLimitV1(directory)).toBe(2);
    write(directory, "cpu.cfs_quota_us", "-1");
    expect(readCpuLimitV1(directory)).toBeUndefined();
    expect(readCpuLimitV1(path.join(directory, "absent"))).toBeUndefined();
  });

  it("rejects invalid v2 cpu quotas and missing files", () => {
    // Arrange
    const directory = createDirectory();
    const file = path.join(directory, "cpu.max");

    // Act & Assert
    for (const content of [
      "0 100000",
      "100000 0",
      "invalid 100000",
      "100000 invalid",
    ]) {
      writeFileSync(file, content);
      expect(readCpuLimitV2(file)).toBeUndefined();
    }
    expect(readCpuLimitV2(path.join(directory, "absent"))).toBeUndefined();
  });

  it("counts cpuset files and rejects malformed ranges", () => {
    // Arrange
    const directory = createDirectory();
    const file = path.join(directory, "cpuset.cpus.effective");
    writeFileSync(file, "0-2,4");

    // Act & Assert
    expect(readCpusetLimit(file)).toBe(4);
    for (const content of ["", "5-3", "bad", "99999999999999999999"]) {
      writeFileSync(file, content);
      expect(readCpusetLimit(file)).toBeUndefined();
    }
    expect(readCpusetLimit(path.join(directory, "absent"))).toBeUndefined();
  });

  it("intersects inherited cpu sets across readable levels", () => {
    // Arrange
    const first = createDirectory();
    write(first, "cpuset.cpus", "0-9");
    const second = createDirectory();
    write(second, "cpuset.cpus", "2-3");
    const missing = path.join(createDirectory(), "absent");

    // Act & Assert
    expect(readInheritedCpusetLimit([missing, first, second])).toBe(2);
  });

  it("returns no cpuset limit for disjoint inherited sets", () => {
    // Arrange
    const first = createDirectory();
    write(first, "cpuset.cpus", "0-1");
    const second = createDirectory();
    write(second, "cpuset.cpus", "4-5");

    // Act & Assert
    expect(readInheritedCpusetLimit([first, second])).toBeUndefined();
  });

  it("reads the tightest memory headroom and skips unreadable usage", () => {
    // Arrange
    const directory = createDirectory();
    const current = path.join(directory, "memory.current");
    write(directory, "memory.current", "400");

    // Act & Assert
    expect(
      readCgroupMemory({
        memoryConstraints: [
          { currentPath: path.join(directory, "absent.current"), limit: 10 },
          { currentPath: current, limit: 1000 },
        ],
      }),
    ).toEqual({ free: 600, total: 1000 });
    expect(
      readCgroupMemory({
        memoryConstraints: [
          { currentPath: path.join(directory, "absent.current"), limit: 10 },
        ],
      }),
    ).toBeUndefined();
    expect(readCgroupMemory({})).toBeUndefined();
    expect(readCgroupMemory({ memoryConstraints: [] })).toBeUndefined();
  });

  it("pairs memory limits with usage paths only for positive limits", () => {
    // Arrange
    const directory = createDirectory();
    const limit = path.join(directory, "memory.max");
    const current = path.join(directory, "memory.current");

    // Act & Assert
    for (const content of ["max", "0", "-1", "invalid"]) {
      writeFileSync(limit, content);
      expect(readMemoryConstraint(limit, current)).toBeUndefined();
    }
    writeFileSync(limit, "1000");
    expect(readMemoryConstraint(limit, current)).toEqual({
      currentPath: current,
      limit: 1000,
    });
    expect(
      readMemoryConstraint(path.join(directory, "absent"), current),
    ).toBeUndefined();
  });
});
