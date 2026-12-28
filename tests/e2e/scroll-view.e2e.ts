import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const ESC = "\u{1B}";
const ETX = "\u{3}";

const { ScrollView } = await vi.importActual<
  typeof import("../../src/presentation/scroll-view")
>("../../src/presentation/scroll-view");
const { setTerminalRawMode } = await vi.importActual<
  typeof import("../../src/presentation/scroll-view-lifecycle")
>("../../src/presentation/scroll-view-lifecycle");

interface CapturedOutput {
  readonly stream: NodeJS.WritableStream & { columns?: number; rows?: number };
  text(): string;
}

interface CaptureOptions {
  readonly columns?: number;
  readonly rows?: number;
}

interface FakeInput {
  readonly input: PassThrough & {
    isRaw: boolean;
    isTTY: boolean;
    setRawMode: (mode: boolean) => unknown;
  };
  readonly setRawMode: ReturnType<typeof vi.fn>;
}

/**
 * Create an in-memory writable stream that records every chunk written.
 * @param options Optional terminal dimensions exposed to renderers.
 * @returns The stream plus accumulated output helpers.
 * @example `captureOutput({ rows: 10, columns: 40 })` simulates a terminal.
 */
function captureOutput(options?: CaptureOptions): CapturedOutput {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: unknown, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  }) as NodeJS.WritableStream & { columns?: number; rows?: number };
  if (options?.rows !== undefined) stream.rows = options.rows;
  if (options?.columns !== undefined) stream.columns = options.columns;
  return { stream, text: () => chunks.join("") };
}

/**
 * Create a fake TTY input stream for scroll-view tests.
 * @returns The stream plus its raw-mode spy for assertions.
 * @example `const { input, setRawMode } = fakeInput()` feeds escape sequences.
 */
function fakeInput(): FakeInput {
  const setRawMode = vi.fn();
  const input = new PassThrough() as PassThrough & {
    isRaw: boolean;
    isTTY: boolean;
    setRawMode: (mode: boolean) => unknown;
  };
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = setRawMode as (mode: boolean) => unknown;
  return { input, setRawMode };
}

const longText = Array.from(
  { length: 30 },
  (_, index) => `task-${String(index + 1)}`,
).join("\n");

const makeView = (options?: CaptureOptions) => {
  const output = captureOutput(options);
  const { input, setRawMode } = fakeInput();
  const onInterrupt = vi.fn();
  const view = new ScrollView(output.stream, {
    command: "task-runner run check",
    input,
    onInterrupt,
  });
  return { input, onInterrupt, output, setRawMode, view };
};

describe("scroll view", () => {
  it("requires a TTY input stream with raw-mode support", () => {
    // Arrange
    const output = captureOutput();
    const input = new PassThrough();
    // Act & Assert
    expect(() => {
      new ScrollView(output.stream, { input, onInterrupt: vi.fn() }).start();
    }).toThrow("--scroll requires interactive terminal input");
    (input as PassThrough & { isTTY?: boolean }).isTTY = true;
    expect(() => {
      new ScrollView(output.stream, { input, onInterrupt: vi.fn() }).start();
    }).toThrow("--scroll requires interactive terminal input");
  });

  it("renders a paged frame with header, footer, and navigation", () => {
    // Arrange
    const { input, onInterrupt, output, view } = makeView();
    view.start();
    // Act
    view.render(longText, "Tasks: 30 | succeeded: 30");
    // Assert: header command, footer range, and summary are visible.
    const first = output.text();
    expect(first).toContain("task-runner run check");
    expect(first).toContain("Lines 1-");
    expect(first).toContain("succeeded: 30");
    // Act: keyboard navigation moves the offset.
    input.emit("data", `${ESC}[6~`); // PageDown
    input.emit("data", `${ESC}[B`); // Down
    input.emit("data", `${ESC}[<65;1;1M`); // wheel down
    const scrolled = output.text();
    expect(scrolled).toContain("Lines ");
    // Act: Home/End and Ctrl+C.
    input.emit("data", `${ESC}[H`);
    input.emit("data", `${ESC}OF`);
    input.emit("data", ETX);
    // Assert
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    view.stop();
    expect(output.text()).toContain(`${ESC}[?1049l`);
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it("handles split escape sequences and unknown input", () => {
    // Arrange
    const { input, output, view } = makeView({ columns: 30, rows: 6 });
    view.start();
    view.render(longText, "summary");
    // Act: a bare ESC waits for the rest of the sequence.
    input.emit("data", ESC);
    input.emit("data", "[A"); // completes Up
    input.emit("data", `${ESC}]`); // invalid sequence drops the ESC
    input.emit("data", "x"); // plain character is ignored
    input.emit("data", `${ESC}[5~`); // PageUp
    input.emit("data", `${ESC}OA`); // alternate Up
    input.emit("data", `${ESC}[1~`); // Home variant
    input.emit("data", `${ESC}[7~`);
    input.emit("data", `${ESC}[4~`); // End variant
    input.emit("data", `${ESC}[8~`);
    input.emit("data", `${ESC}[F`);
    input.emit("data", `${ESC}[<64;1;1M`); // wheel up
    // Assert
    expect(output.text()).toContain("Lines ");
    view.stop();
  });

  it("renders without a header on very short terminals", () => {
    // Arrange
    const { output, view } = makeView({ columns: 20, rows: 2 });
    // Act
    view.start();
    view.render("one\ntwo", "summary");
    view.stop();
    // Assert
    expect(output.text()).toContain("Lines 1-");
    expect(output.text()).not.toContain("task-runner run check");
  });

  it("supports raw-mode lifecycle helpers directly", () => {
    // Arrange
    const { input, setRawMode } = fakeInput();
    // Act & Assert
    setTerminalRawMode(input, true);
    expect(setRawMode).toHaveBeenCalledWith(true);
    expect(() => {
      setTerminalRawMode({}, true);
    }).toThrow("Terminal raw mode is unavailable");
  });
});
