import process from "node:process";
import { build, spawn } from "bun";

const ENTRYPOINTS = ["src/plugin/server.ts", "src/plugin/tui.ts", "src/plugin/rpc.ts"] as const;

const HOST_EXTERNALS = ["@opencode/plugin", "@opencode/plugin/tui", "@opencode/plugin/promise/rpc"] as const;

async function runBuild(): Promise<void> {
  const result = await build({
    entrypoints: [...ENTRYPOINTS],
    outdir: "dist",
    target: "bun",
    external: [...HOST_EXTERNALS],
  });
  for (const log of result.logs) {
    // biome-ignore lint/suspicious/noConsole: build script reports through stderr
    console.error(log);
  }
  if (!result.success) {
    process.exit(1);
  }
}

async function runWatch(): Promise<void> {
  // The JavaScript build API has no watch mode, so the CLI is the only way to rebuild on change.
  const child = spawn({
    cmd: [
      "bun",
      "build",
      ...ENTRYPOINTS,
      "--outdir=dist",
      "--target=bun",
      ...HOST_EXTERNALS.map((name) => `--external=${name}`),
      "--watch",
    ],
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await child.exited;
  process.exit(exitCode ?? 1);
}

if (process.argv.includes("--watch")) {
  await runWatch();
} else {
  await runBuild();
}
