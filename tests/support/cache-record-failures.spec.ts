import { beforeEach, describe, expect, it, vi } from "vitest";

interface CacheRecordModule {
  readCacheRecord: (file: string) => Promise<unknown>;
  writeCacheRecord: (file: string, record: unknown) => Promise<void>;
}

const records = vi.hoisted(() => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("node:fs/promises", () => records);

const { readCacheRecord, writeCacheRecord } =
  await vi.importActual<CacheRecordModule>(
    "../../src/infrastructure/cache-record",
  );

const record = {
  completedAt: "2026-01-01T00:00:00.000Z",
  fingerprint: "a".repeat(64),
  outputs: "b".repeat(64),
  version: 1 as const,
};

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
  vi.mocked(records.mkdir).mockResolvedValue(undefined);
  vi.mocked(records.readFile).mockRejectedValue(enoent());
  vi.mocked(records.rename).mockResolvedValue(undefined);
  vi.mocked(records.rm).mockResolvedValue(undefined);
  vi.mocked(records.writeFile).mockResolvedValue(undefined);
});

describe("cache record failures", () => {
  it("propagates record read errors other than a missing file", async () => {
    // Arrange
    const error = Object.assign(new Error("permission denied"), {
      code: "EACCES",
    });
    vi.mocked(records.readFile).mockRejectedValue(error);

    // Act & Assert
    await expect(readCacheRecord("/virtual/record.json")).rejects.toBe(error);
  });

  it("removes the temporary file when publishing fails", async () => {
    // Arrange
    const error = new Error("rename failed");
    vi.mocked(records.rename).mockRejectedValue(error);

    // Act & Assert
    await expect(writeCacheRecord("/virtual/record.json", record)).rejects.toBe(
      error,
    );
    expect(vi.mocked(records.rm)).toHaveBeenCalledWith(
      expect.stringContaining(".tmp"),
      { force: true },
    );
  });

  it("combines write and cleanup failures", async () => {
    // Arrange
    const writeError = new Error("write failed");
    const cleanupError = new Error("cleanup failed");
    vi.mocked(records.writeFile).mockRejectedValue(writeError);
    vi.mocked(records.rm).mockRejectedValue(cleanupError);

    // Act
    const failure = await rejection(
      writeCacheRecord("/virtual/record.json", record),
    );

    // Assert
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError))
      throw new Error("Expected combined write and cleanup errors");
    expect(failure.errors).toEqual([writeError, cleanupError]);
    expect(failure.cause).toBe(cleanupError);
  });
});
