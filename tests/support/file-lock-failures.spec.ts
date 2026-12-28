import { afterEach, describe, expect, it, vi } from "vitest";

interface FakeLockFile {
  content: string;
  mtimeMs: number;
}
interface FakeStat {
  mtimeMs: number;
}
interface FileLockModule {
  acquireFileLock: (lockPath: string) => Promise<() => void>;
}
const fsState = vi.hoisted(() => ({
  closeError: undefined as Error | undefined,
  eexistOnce: new Set<string>(),
  existsOverride: undefined as boolean | undefined,
  fds: new Map<number, string>(),
  files: new Map<string, FakeLockFile>(),
  mtimeQueue: [] as number[],
  nextFd: 1,
  openError: undefined as Error | undefined,
  readError: undefined as Error | undefined,
  readSequence: [] as string[],
  unlinkError: undefined as Error | undefined,
  writeError: undefined as Error | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const coded = (code: string, path: string): Error =>
    Object.assign(new Error(`${code}: ${path}`), { code });
  return {
    ...actual,
    closeSync: (fd: number): void => {
      fsState.fds.delete(fd);
      const { closeError } = fsState;
      if (closeError === undefined) return;
      fsState.closeError = undefined;
      throw closeError;
    },
    existsSync: (path: string): boolean =>
      fsState.existsOverride ?? fsState.files.has(path),
    openSync: (path: string): number => {
      if (fsState.openError !== undefined) {
        const error = fsState.openError;
        fsState.openError = undefined;
        throw error;
      }
      if (fsState.eexistOnce.delete(path) || fsState.files.has(path))
        throw coded("EEXIST", path);
      const fd = fsState.nextFd;
      fsState.nextFd += 1;
      fsState.fds.set(fd, path);
      fsState.files.set(path, { content: "", mtimeMs: Date.now() });
      return fd;
    },
    readFileSync: (path: string): string => {
      if (fsState.readError !== undefined) {
        const error = fsState.readError;
        fsState.readError = undefined;
        throw error;
      }
      if (fsState.readSequence.length > 0) {
        const value = fsState.readSequence.shift();
        if (value === undefined) throw coded("ENOENT", path);
        return value;
      }
      const file = fsState.files.get(path);
      if (file === undefined) throw coded("ENOENT", path);
      return file.content;
    },
    statSync: (path: string): FakeStat => {
      const file = fsState.files.get(path);
      if (file === undefined) throw coded("ENOENT", path);
      const mtimeMs =
        fsState.mtimeQueue.length > 0
          ? (fsState.mtimeQueue.shift() ?? file.mtimeMs)
          : file.mtimeMs;
      return { mtimeMs };
    },
    unlinkSync: (path: string): void => {
      if (fsState.unlinkError !== undefined) {
        const error = fsState.unlinkError;
        fsState.unlinkError = undefined;
        throw error;
      }
      if (!fsState.files.delete(path)) throw coded("ENOENT", path);
    },
    writeFileSync: (fd: number, data: string): void => {
      const path = fsState.fds.get(fd);
      if (path === undefined) throw new Error(`EBADF: ${String(fd)}`);
      if (fsState.writeError !== undefined) {
        const error = fsState.writeError;
        fsState.writeError = undefined;
        throw error;
      }
      fsState.files.set(path, { content: data, mtimeMs: Date.now() });
    },
  };
});

const { acquireFileLock } = await vi.importActual<FileLockModule>(
  "../../src/infrastructure/file-lock",
);

afterEach(() => {
  vi.restoreAllMocks();
  fsState.closeError = undefined;
  fsState.eexistOnce.clear();
  fsState.existsOverride = undefined;
  fsState.fds.clear();
  fsState.files.clear();
  fsState.mtimeQueue = [];
  fsState.nextFd = 1;
  fsState.openError = undefined;
  fsState.readError = undefined;
  fsState.readSequence = [];
  fsState.unlinkError = undefined;
  fsState.writeError = undefined;
});

const lockPath = "/virtual/runner.lock";

const codedError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const seedLock = (content: string): void => {
  fsState.files.set(lockPath, { content, mtimeMs: 0 });
};

describe("file lock failure handling", () => {
  it("rejects lock paths that fail for reasons other than contention", async () => {
    // Arrange
    const error = codedError("EACCES", "permission denied");
    fsState.openError = error;

    // Act & Assert
    await expect(acquireFileLock(lockPath)).rejects.toBe(error);
  });

  it("removes the partial lock when writing the owner marker fails", async () => {
    // Arrange
    const error = codedError("EIO", "write failed");
    fsState.writeError = error;

    // Act & Assert
    await expect(acquireFileLock(lockPath)).rejects.toBe(error);
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("still removes the partial lock when closing the descriptor fails", async () => {
    // Arrange
    fsState.writeError = codedError("EIO", "write failed");
    fsState.closeError = codedError("EBADF", "close failed");

    // Act & Assert
    await expect(acquireFileLock(lockPath)).rejects.toThrow("write failed");
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("combines owner-marker write and cleanup failures", async () => {
    // Arrange
    const writeError = codedError("EIO", "write failed");
    const cleanupError = codedError("EACCES", "cleanup denied");
    fsState.writeError = writeError;
    fsState.unlinkError = cleanupError;

    // Act
    let failure: unknown = "acquisition unexpectedly succeeded";
    try {
      await acquireFileLock(lockPath);
    } catch (error) {
      failure = error;
    }

    // Assert
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError))
      throw new Error("Expected combined write and cleanup errors");
    expect(failure.errors).toEqual([writeError, cleanupError]);
    expect(failure.cause).toBe(cleanupError);
  });

  it("surfaces non-ENOENT failures while releasing the lock", async () => {
    // Arrange
    const release = await acquireFileLock(lockPath);
    const error = codedError("EACCES", "unlink denied");
    fsState.unlinkError = error;

    // Act & Assert
    expect(release).toThrow(error);
    expect(fsState.files.has(lockPath)).toBe(true);
  });

  it("recovers when the lock vanishes before stale inspection", async () => {
    // Arrange
    fsState.eexistOnce.add(lockPath);
    fsState.existsOverride = false;

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    expect(fsState.files.has(lockPath)).toBe(true);
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("recovers when the owner record disappears during stale inspection", async () => {
    // Arrange
    seedLock("2147483647:stale");
    fsState.readError = codedError("ENOENT", "vanished");

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("surfaces non-ENOENT errors while inspecting a stale lock", async () => {
    // Arrange
    seedLock("2147483647:stale");
    const error = codedError("EACCES", "read denied");
    fsState.readError = error;

    // Act & Assert
    await expect(acquireFileLock(lockPath)).rejects.toBe(error);
  });

  it("keeps a freshly created empty lock file", async () => {
    // Arrange
    seedLock("");
    fsState.mtimeQueue.push(Date.now());

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("keeps the lock when the owner changes during inspection", async () => {
    // Arrange
    seedLock("2147483647:first");
    fsState.readSequence.push("2147483647:first", "2147483647:second");

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("treats EPERM process checks as a live owner", async () => {
    // Arrange
    seedLock("12345:owner");
    vi.spyOn(process, "kill")
      .mockImplementationOnce(() => {
        throw codedError("EPERM", "denied");
      })
      .mockImplementationOnce(() => {
        throw codedError("ESRCH", "gone");
      });

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("ignores cleanup errors for owners that vanished", async () => {
    // Arrange
    seedLock("2147483647:stale");
    fsState.unlinkError = codedError("ENOENT", "already gone");

    // Act
    const release = await acquireFileLock(lockPath);

    // Assert
    release();
    expect(fsState.files.has(lockPath)).toBe(false);
  });

  it("surfaces cleanup errors for owners that remain", async () => {
    // Arrange
    seedLock("2147483647:stale");
    const error = codedError("EACCES", "unlink denied");
    fsState.unlinkError = error;

    // Act & Assert
    await expect(acquireFileLock(lockPath)).rejects.toBe(error);
  });
});
