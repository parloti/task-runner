import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const { acquireFileLock } = await vi.importActual<
  typeof import("../../src/infrastructure/file-lock")
>("../../src/infrastructure/file-lock");

/**
 * Remove a fixture directory with bounded Windows cleanup retries.
 * @param directory Temporary fixture directory to remove.
 * @example `cleanup(directory)` releases an isolated test workspace.
 */
function cleanup(directory: string): void {
  rmSync(directory, {
    force: true,
    maxRetries: 10,
    recursive: true,
    retryDelay: 100,
  });
}

/**
 * Wait for a short bounded interval.
 * @param ms Milliseconds to wait.
 * @returns A promise resolving after the delay.
 * @example `await delay(50)` yields to pending lock contenders.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a temporary directory for lock file scenarios.
 * @returns The fixture directory.
 * @example `lockFixture()` isolates one lock scenario.
 */
function lockFixture(): string {
  return mkdtempSync(path.join(os.tmpdir(), "runner-e2e-lock-"));
}

describe("file lock", () => {
  it("acquires, reports ownership, and releases cleanly", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      // Act
      const release = await acquireFileLock(lockPath);
      const owner = readFileSync(lockPath, "utf8");
      // Assert
      expect(owner).toContain(`${String(process.pid)}:`);
      release();
      expect(existsSync(lockPath)).toBe(false);
      // Act & Assert: releasing twice or after removal is safe.
      release();
      const again = await acquireFileLock(lockPath);
      again();
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      cleanup(directory);
    }
  });

  it("serializes competing acquisitions until the holder releases", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      const first = await acquireFileLock(lockPath);
      let secondAcquired = false;
      const second = (async () => {
        const release = await acquireFileLock(lockPath);
        secondAcquired = true;
        return release;
      })();
      // Act & Assert: the contender waits while the lock is held.
      await delay(120);
      expect(secondAcquired).toBe(false);
      first();
      const releaseSecond = await second;
      expect(secondAcquired).toBe(true);
      releaseSecond();
    } finally {
      cleanup(directory);
    }
  });

  it("recovers locks owned by dead or malformed processes", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      // Act & Assert: a dead pid is treated as stale.
      writeFileSync(lockPath, "99999999:stale");
      const first = await acquireFileLock(lockPath);
      first();
      expect(existsSync(lockPath)).toBe(false);
      // Act & Assert: an unparseable owner is treated as stale.
      writeFileSync(lockPath, "not-a-pid:stale");
      const second = await acquireFileLock(lockPath);
      second();
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      cleanup(directory);
    }
  });

  it("waits out fresh empty locks but removes aged ones", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      // Act: an empty fresh marker may belong to a writer mid-creation.
      writeFileSync(lockPath, "");
      const pending = acquireFileLock(lockPath);
      await delay(80);
      expect(existsSync(lockPath)).toBe(true);
      unlinkSync(lockPath);
      const release = await pending;
      release();
      expect(existsSync(lockPath)).toBe(false);
      // Act & Assert: an aged empty marker is stale and removed.
      writeFileSync(lockPath, "");
      const old = new Date(Date.now() - 10_000);
      utimesSync(lockPath, old, old);
      const aged = await acquireFileLock(lockPath);
      aged();
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      cleanup(directory);
    }
  });

  it("keeps locks owned by live processes until they disappear", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      writeFileSync(lockPath, `${String(process.pid)}:alive`);
      let acquired = false;
      const pending = (async () => {
        const release = await acquireFileLock(lockPath);
        acquired = true;
        return release;
      })();
      // Act & Assert: a live owner blocks acquisition.
      await delay(120);
      expect(acquired).toBe(false);
      unlinkSync(lockPath);
      const release = await pending;
      expect(acquired).toBe(true);
      release();
    } finally {
      cleanup(directory);
    }
  });

  it("does not remove a lock replaced by another owner on release", async () => {
    // Arrange
    const directory = lockFixture();
    const lockPath = path.join(directory, "lock");
    try {
      const release = await acquireFileLock(lockPath);
      writeFileSync(lockPath, "someone-else");
      // Act
      release();
      // Assert: the foreign lock file survives.
      expect(readFileSync(lockPath, "utf8")).toBe("someone-else");
    } finally {
      cleanup(directory);
    }
  });
});
