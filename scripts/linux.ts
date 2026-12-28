import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const TASKS = new Set(["e2e", "test"]);

// Runs inside WSL: $1 is the working copy name, $2 the npm script. Files are
// replaced on every run while node_modules is kept and reinstalled only when
// the lockfile or patches change.
const linuxScript = `
set -e
dir="$HOME/.cache/linux-checks/$1"
mkdir -p "$dir"
# Suites of one repository share this copy; the gate may start them together.
exec 9>"$dir.lock"
flock 9
find "$dir" -name node_modules -prune -o ! -type d -exec rm -f {} +
tar -x -C "$dir"
cd "$dir"
export CI=true HUSKY=0
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh"
  if [ -f .nvmrc ]; then nvm use >/dev/null 2>&1 || nvm install >/dev/null; fi
fi
if ! command -v npm >/dev/null; then
  echo "npm is not installed in this WSL distribution. Install Node.js (for example with nvm) and retry." >&2
  exit 127
fi
hash="$(cat package-lock.json patches/* 2>/dev/null | sha256sum)"
if [ "$hash" != "$(cat node_modules/.linux-lock-hash 2>/dev/null)" ]; then
  npm ci
  echo "$hash" > node_modules/.linux-lock-hash
fi
npm run "$2" </dev/null
`;

const waitForExit = (child: ChildProcess): Promise<number> =>
  new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });

const listWorkingTreeFiles = (repositoryPath: string): string[] => {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: repositoryPath, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "git ls-files failed.");
  }
  return result.stdout
    .split("\0")
    .filter(
      (file) => file !== "" && existsSync(path.join(repositoryPath, file)),
    );
};

const runInWsl = async (task: string): Promise<number> => {
  const distribution = process.env["LINUX_WSL_DISTRO"];
  const wslArguments = distribution ? ["-d", distribution] : [];
  const probe = spawnSync("wsl.exe", [...wslArguments, "--exec", "true"], {
    stdio: "ignore",
  });
  if (probe.error !== undefined || probe.status !== 0) {
    throw new Error(
      `WSL distribution ${distribution ?? "(default)"} is not available. ` +
        "Install one with `wsl --install -d Ubuntu`, or set LINUX_WSL_DISTRO.",
    );
  }

  const repositoryPath = process.cwd();
  const workingCopy = `${path.basename(repositoryPath)}-${createHash("sha256")
    .update(repositoryPath.toLowerCase())
    .digest("hex")
    .slice(0, 8)}`;
  const listDirectory = mkdtempSync(path.join(os.tmpdir(), "linux-checks-"));
  const listFile = path.join(listDirectory, "files");
  writeFileSync(
    listFile,
    `${listWorkingTreeFiles(repositoryPath).join("\0")}\0`,
  );

  try {
    // bsdtar ships with Windows and streams the current working tree,
    // including uncommitted changes, into the Linux file system.
    const archive = spawn(
      "tar.exe",
      ["-c", "-f", "-", "--null", "-T", listFile],
      { cwd: repositoryPath, stdio: ["ignore", "pipe", "inherit"] },
    );
    const linux = spawn(
      "wsl.exe",
      [
        ...wslArguments,
        "--exec",
        "bash",
        "-lc",
        linuxScript,
        "linux-checks",
        workingCopy,
        task,
      ],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
    archive.stdout.pipe(linux.stdin);
    const [archiveStatus, linuxStatus] = await Promise.all([
      waitForExit(archive),
      waitForExit(linux),
    ]);
    if (archiveStatus !== 0) {
      throw new Error("Could not archive the working tree.");
    }
    return linuxStatus;
  } finally {
    rmSync(listDirectory, { force: true, recursive: true });
  }
};

const main = async (): Promise<void> => {
  const task = process.argv[2] ?? "";
  if (!TASKS.has(task)) {
    throw new Error(`Usage: linux.ts <${[...TASKS].join("|")}>`);
  }
  if (process.platform !== "win32") {
    // The validation gate selects both suites; outside Windows the regular
    // suite already covers this host, so running it again adds nothing.
    console.log(
      `Skipping ${task}:linux: it runs through WSL on Windows only; \`npm run ${task}\` covers ${process.platform}.`,
    );
    return;
  }
  process.exitCode = await runInWsl(task);
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
