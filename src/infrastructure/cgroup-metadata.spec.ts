import { describe, expect, it } from "vitest";

import {
  ancestorDirectories,
  readCgroupMounts,
  resolveV1Controller,
} from "./cgroup-metadata";

describe("cgroup metadata parsing", () => {
  it("lists directories only within the cgroup mount", () => {
    // Act & Assert
    expect(ancestorDirectories("/outside/job", "/sys/fs/cgroup")).toEqual([
      "/outside/job",
    ]);
    expect(ancestorDirectories("/sys/fs/cgroup/job", "/sys/fs/cgroup")).toEqual(
      ["/sys/fs/cgroup/job", "/sys/fs/cgroup"],
    );
    expect(ancestorDirectories("/a/b", "/")).toEqual(["/a/b", "/a", "/"]);
  });

  it("skips mount records without complete fields", () => {
    // Act & Assert
    expect(readCgroupMounts("incomplete - cgroup2 rw")).toEqual([]);
    expect(
      readCgroupMounts(
        "29 23 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup rw\nbroken",
      ),
    ).toEqual([
      {
        controllers: ["rw"],
        mountPoint: "/sys/fs/cgroup",
        root: "/",
        type: "cgroup2",
      },
    ]);
  });

  it("finds no v1 controller outside the mounted root", () => {
    // Arrange
    const memberships = [{ controllers: ["cpu"], path: "/other/job" }];
    const mounts = [
      {
        controllers: ["cpu"],
        mountPoint: "/sys/fs/cgroup/cpu",
        root: "/tenant",
        type: "cgroup",
      },
    ];

    // Act & Assert
    expect(resolveV1Controller("cpu", memberships, mounts)).toBeUndefined();
  });
});
