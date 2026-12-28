import { beforeEach, describe, expect, it, vi } from "vitest";

interface FailedTaskStore {
  read: () => Promise<readonly string[]>;
  write: (
    failedTasks: readonly string[],
    completedAt?: number,
    runId?: string,
  ) => Promise<void>;
}

interface FailedTaskStoreModule {
  createFailedTaskStore: (root: string, configPath?: string) => FailedTaskStore;
}

const fsPromises = vi.hoisted(() => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn(),
}));

const lock = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));

vi.mock("node:fs/promises", () => fsPromises);
vi.mock("../../src/infrastructure/file-lock", () => ({
  acquireFileLock: lock.acquire,
}));

const { createFailedTaskStore } = await vi.importActual<FailedTaskStoreModule>(
  "../../src/infrastructure/failed-task-store",
);

const enoent = (): Error =>
  Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  let failure: unknown = "write unexpectedly succeeded";
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  return failure;
};

beforeEach(() => {
  vi.mocked(fsPromises.mkdir).mockResolvedValue(undefined);
  vi.mocked(fsPromises.readFile).mockRejectedValue(enoent());
  vi.mocked(fsPromises.rename).mockResolvedValue(undefined);
  vi.mocked(fsPromises.rm).mockResolvedValue(undefined);
  vi.mocked(fsPromises.writeFile).mockResolvedValue(undefined);
  lock.acquire.mockImplementation(() => Promise.resolve(lock.release));
});

describe("failed task store failures", () => {
  it("wraps lock release errors after a successful write", async () => {
    // Arrange
    const releaseError = new Error("release failed");
    lock.release.mockImplementation(() => {
      throw releaseError;
    });

    // Act
    const failure = await rejection(
      createFailedTaskStore("/virtual/root").write(["check"], 1, "run"),
    );

    // Assert
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error("Expected a failure");
    expect(failure.message).toBe("Failed to release failed-task record lock");
    expect(failure.cause).toBe(releaseError);
  });

  it("combines record write and temporary cleanup failures", async () => {
    // Arrange
    const writeError = new Error("write failed");
    const cleanupError = new Error("cleanup failed");
    vi.mocked(fsPromises.writeFile).mockRejectedValue(writeError);
    vi.mocked(fsPromises.rm).mockRejectedValue(cleanupError);

    // Act
    const failure = await rejection(
      createFailedTaskStore("/virtual/root").write(["check"], 1, "run"),
    );

    // Assert
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError))
      throw new Error("Expected combined write and cleanup errors");
    expect(failure.errors).toEqual([writeError, cleanupError]);
    expect(failure.cause).toBe(cleanupError);
  });

  it("combines write and lock release failures", async () => {
    // Arrange
    const writeError = new Error("write failed");
    const releaseError = new Error("release failed");
    vi.mocked(fsPromises.writeFile).mockRejectedValue(writeError);
    lock.release.mockImplementation(() => {
      throw releaseError;
    });

    // Act
    const failure = await rejection(
      createFailedTaskStore("/virtual/root").write(["check"], 1, "run"),
    );

    // Assert
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError))
      throw new Error("Expected combined write and release errors");
    expect(failure.message).toBe(
      "Failed-task record update and lock release failed",
    );
    expect(failure.errors).toEqual([writeError, releaseError]);
    expect(failure.cause).toBe(releaseError);
  });
});
