import { spawn } from "node:child_process";

/**
 * Ask Git which discovered paths are ignored, retaining tracked paths.
 * @param root Configuration root inside the working tree.
 * @param paths Root-relative paths to classify.
 * @returns The ignored paths.
 * @example `ignoredFiles(root, ["models/file.gguf"])` checks Git rules.
 */
export function ignoredFiles(
  root: string,
  paths: readonly string[],
): Promise<ReadonlySet<string>> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["check-ignore", "--stdin", "-z"], {
      cwd: root,
      stdio: "pipe",
    });
    let output = "";
    let diagnostic = "";
    let inputError: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      diagnostic += chunk;
    });
    child.stdin.on("error", (error: Error) => {
      inputError = error;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || code === 1) {
        if (inputError === undefined)
          resolve(new Set(output.split("\0").filter(Boolean)));
        else reject(inputError);
        return;
      }
      reject(new Error(`Git ignore check failed: ${diagnostic.trim()}`));
    });
    child.stdin.end(paths.length === 0 ? "" : `${paths.join("\0")}\0`);
  });
}
