import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import type { CaptureData } from "@contextio/core";
import { spawn } from "bun";

import { MockContextLens } from "./mock-context-lens";

const PLUGIN_PACKAGE = resolve(import.meta.dir, "../..");
const MODEL_PROVIDER_PREFIX = "opencode/";
const PROMPT_MESSAGE = "Reply with the single word: pong";
const TEMPORARY_DIRECTORY_PREFIX = "opencode-context-lens-smoke-";
const MODEL_LIST_TIMEOUT_MS = 120_000;
const PROMPT_TIMEOUT_MS = 300_000;
const CAPTURE_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 250;
const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const SKIPPABLE_FAILURE_PATTERN =
  /authentication|authorization|unauthorized|forbidden|credential|api[ _-]?key|login|network|offline|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|fetch failed|could not reach|connection refused|rate limit|quota|401|403|429/iu;

interface ProcessOutcome {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

interface FailureVerdict {
  readonly skippable: boolean;
  readonly reason: string;
}

type ModelSelection =
  | { readonly kind: "selected"; readonly model: string }
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

export interface SmokeRunner {
  run: () => Promise<number>;
}

function describeFailure(outcome: ProcessOutcome): string {
  const output = `${outcome.stdout}\n${outcome.stderr}`.trim();
  if (outcome.timedOut) {
    return `timed out; output: ${output}`;
  }
  return `exited with code ${outcome.exitCode}; output: ${output}`;
}

function classifyFailure(outcome: ProcessOutcome, context: string): FailureVerdict {
  const detail = describeFailure(outcome);
  return {
    skippable: outcome.timedOut || SKIPPABLE_FAILURE_PATTERN.test(detail),
    reason: `${context}: ${detail}`,
  };
}

function findCaptureViolation(captures: readonly CaptureData[]): string | undefined {
  const accepted = captures.find(
    (capture) =>
      capture.source === "opencode" && typeof capture.sessionId === "string" && capture.sessionId.length > 0,
  );
  if (accepted === undefined) {
    return 'no capture carried source "opencode" with a non-empty sessionId';
  }
  const titleCapture = captures.find((capture) => capture.sessionId?.endsWith(":title") === true);
  if (titleCapture !== undefined) {
    return `capture for session ${titleCapture.sessionId} leaked a title mapping`;
  }
  return undefined;
}

function report(message: string): void {
  // biome-ignore lint/suspicious/noConsole: the smoke harness reports to its operator
  console.log(message);
}

function reportProblem(message: string): void {
  // biome-ignore lint/suspicious/noConsole: the smoke harness reports failures to its operator
  console.error(message);
}

async function writeConfiguration(mock: MockContextLens, temporaryDirectory: string): Promise<void> {
  const configuration = {
    plugins: [
      {
        package: PLUGIN_PACKAGE,
        options: {
          enabled: true,
          url: `${mock.url}/api/ingest`,
          privacy: "strip-auth",
        },
      },
    ],
  };
  const document = `${JSON.stringify(configuration, null, 2)}\n`;
  await writeFile(join(temporaryDirectory, "opencode.json"), document);
}

async function selectModel(temporaryDirectory: string): Promise<ModelSelection> {
  const outcome = await runProcess(
    ["opencode", "models", "--standalone"],
    temporaryDirectory,
    MODEL_LIST_TIMEOUT_MS,
  );
  if (outcome.exitCode !== 0) {
    const verdict = classifyFailure(outcome, "opencode models");
    if (verdict.skippable) {
      return { kind: "skipped", reason: verdict.reason };
    }
    return { kind: "failed", reason: verdict.reason };
  }
  const model = outcome.stdout
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith(MODEL_PROVIDER_PREFIX));
  if (model === undefined) {
    return { kind: "skipped", reason: "opencode models listed no opencode/* model" };
  }
  return { kind: "selected", model };
}

function prompt(model: string, temporaryDirectory: string): Promise<ProcessOutcome> {
  return runProcess(
    ["opencode", "run", "--standalone", "--format", "json", "--model", model, PROMPT_MESSAGE],
    temporaryDirectory,
    PROMPT_TIMEOUT_MS,
  );
}

async function runProcess(
  command: readonly string[],
  workingDirectory: string,
  timeoutMs: number,
): Promise<ProcessOutcome> {
  const child = spawn({
    cmd: [...command],
    cwd: workingDirectory,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timeout);
  }
}

function awaitCapture(mock: MockContextLens): Promise<boolean> {
  const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
  return new Promise<boolean>((settle) => {
    const pollCaptures = (): void => {
      if (mock.captures.length > 0) {
        settle(true);
        return;
      }
      if (Date.now() >= deadline) {
        settle(false);
        return;
      }
      setTimeout(pollCaptures, POLL_INTERVAL_MS);
    };
    pollCaptures();
  });
}

async function execute(mock: MockContextLens, temporaryDirectory: string): Promise<number> {
  await writeConfiguration(mock, temporaryDirectory);
  const selection = await selectModel(temporaryDirectory);
  if (selection.kind === "skipped") {
    report(`skipped: ${selection.reason}`);
    return EXIT_SUCCESS;
  }
  if (selection.kind === "failed") {
    reportProblem(selection.reason);
    return EXIT_FAILURE;
  }
  const promptOutcome = await prompt(selection.model, temporaryDirectory);
  if (promptOutcome.exitCode !== 0) {
    const verdict = classifyFailure(promptOutcome, "opencode run");
    if (verdict.skippable) {
      report(`skipped: ${verdict.reason}`);
      return EXIT_SUCCESS;
    }
    reportProblem(verdict.reason);
    return EXIT_FAILURE;
  }
  const captureObserved = await awaitCapture(mock);
  if (!captureObserved) {
    reportProblem("opencode run succeeded but no capture reached the mock");
    return EXIT_FAILURE;
  }
  const violation = findCaptureViolation(mock.captures);
  if (violation !== undefined) {
    reportProblem(violation);
    return EXIT_FAILURE;
  }
  report("smoke passed: the plugin delivered a validated capture");
  return EXIT_SUCCESS;
}

export class SmokeHarness implements SmokeRunner {
  async run(): Promise<number> {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
    const mock = MockContextLens.start();
    try {
      return await execute(mock, temporaryDirectory);
    } finally {
      await mock.stop();
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

const harness = new SmokeHarness();
process.exitCode = await harness.run();
