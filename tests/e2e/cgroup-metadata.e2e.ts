import { describe, expect, it, vi } from "vitest";

const { minimum } = await vi.importActual<
  typeof import("../../src/infrastructure/cgroup-limits")
>("../../src/infrastructure/cgroup-limits");
const {
  ancestorDirectories,
  readCgroupMemberships,
  readCgroupMounts,
  resolveCgroupDirectory,
  resolveV1Controller,
} = await vi.importActual<
  typeof import("../../src/infrastructure/cgroup-metadata")
>("../../src/infrastructure/cgroup-metadata");

describe("cgroup metadata helpers", () => {
  it("computes the minimum of present constraints", () => {
    // Act & Assert
    expect(minimum([4, undefined, 2])).toBe(2);
    expect(minimum([undefined, 7])).toBe(7);
    expect(minimum([undefined])).toBeUndefined();
    expect(minimum([])).toBeUndefined();
  });

  it("lists directories from a cgroup path up to its mount", () => {
    // Act & Assert
    expect(
      ancestorDirectories("/sys/fs/cgroup/tenant/job", "/sys/fs/cgroup"),
    ).toEqual([
      "/sys/fs/cgroup/tenant/job",
      "/sys/fs/cgroup/tenant",
      "/sys/fs/cgroup",
    ]);
    expect(ancestorDirectories("/sys/fs/cgroup", "/sys/fs/cgroup")).toEqual([
      "/sys/fs/cgroup",
    ]);
    expect(ancestorDirectories("/other/place", "/sys/fs/cgroup")).toEqual([
      "/other/place",
    ]);
  });

  it("parses cgroup memberships and skips malformed lines", () => {
    // Act
    const memberships = readCgroupMemberships(
      "0::/tenant/job\n2:cpu,cpuacct:/legacy/job\nbad\n5:memory\n",
    );
    // Assert
    expect(memberships).toEqual([
      { controllers: [], path: "/tenant/job" },
      { controllers: ["cpu", "cpuacct"], path: "/legacy/job" },
    ]);
    expect(readCgroupMemberships("")).toEqual([]);
  });

  it("parses mountinfo records and decodes escaped paths", () => {
    // Act
    const mounts = readCgroupMounts(
      [
        "29 23 0:26 /tenant\\040group /sys/fs/cgroup/my\\040group rw - cgroup2 cgroup rw",
        "30 23 0:27 / /sys/fs/cgroup/cpu rw - cgroup cgroup rw,cpu,cpuacct",
        "malformed line",
      ].join("\n"),
    );
    // Assert
    expect(mounts).toEqual([
      {
        controllers: ["rw"],
        mountPoint: "/sys/fs/cgroup/my group",
        root: "/tenant group",
        type: "cgroup2",
      },
      {
        controllers: ["rw", "cpu", "cpuacct"],
        mountPoint: "/sys/fs/cgroup/cpu",
        root: "/",
        type: "cgroup",
      },
    ]);
  });

  it("maps membership paths into mounts and resolves v1 controllers", () => {
    // Arrange
    const mounts = readCgroupMounts(
      "29 23 0:26 /tenant /sys/fs/cgroup rw - cgroup2 cgroup rw\n" +
        "30 23 0:27 /tenant /sys/fs/cgroup/cpu rw - cgroup cgroup rw,cpu",
    );
    const unified = mounts[0];
    if (unified === undefined) throw new Error("missing fixture mount");
    // Act & Assert
    expect(resolveCgroupDirectory(unified, "/tenant/job")).toBe(
      "/sys/fs/cgroup/job",
    );
    expect(resolveCgroupDirectory(unified, "/outside/job")).toBeUndefined();
    const memberships = readCgroupMemberships("4:cpu:/tenant/job\n");
    expect(resolveV1Controller("cpu", memberships, mounts)).toEqual({
      directory: "/sys/fs/cgroup/cpu/job",
      mountPoint: "/sys/fs/cgroup/cpu",
    });
    expect(resolveV1Controller("memory", memberships, mounts)).toBeUndefined();
    expect(resolveV1Controller("cpu", [], mounts)).toBeUndefined();
  });
});
