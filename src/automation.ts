import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AutomationRequest } from "./types";

type ApplyResult = {
  branchName: string;
  commitSha?: string;
  changedFiles: string[];
};

type CursorApplyInput = {
  branchName: string;
  workItem: AutomationRequest["workItem"];
};

type CursorApplyOutput = {
  changedFiles: string[];
  summaryForAudit?: string;
};

function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { stdio: "inherit" });
}

function runCapture(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: "utf8" }).trim();
}

function safeBranchName(issueKey: string) {
  return `jira/${issueKey}`.replace(/[^a-zA-Z0-9/_-]/g, "-");
}

function ensureGitRepo() {
  try {
    runCapture("git", ["rev-parse", "--git-dir"]);
  } catch {
    throw new Error("Not a git repository. Run `git init` first.");
  }
}

function runCursorApplyOrStub(input: CursorApplyInput): CursorApplyOutput {
  const cmd = process.env.CURSOR_APPLY_COMMAND?.trim();
  if (!cmd) {
    // Default behavior: keep the repo runnable without any external dependency.
    const changedFiles = applyCodeChangeStub({ workItem: input.workItem, dryRun: true });
    return { changedFiles, summaryForAudit: "stub: wrote generated/<ISSUE>.md" };
  }

  // Contract: external command must print a single JSON object to stdout:
  // { "changedFiles": ["path1", ...], "summaryForAudit": "..." }
  const toolPath = resolve(process.cwd(), "tools", "cursor-apply.cjs");
  const payload: CursorApplyInput = input;
  const payloadJson = JSON.stringify(payload);

  const stdout = execFileSync(cmd, [toolPath, "--input-json", payloadJson], {
    encoding: "utf8",
  }).trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(
      `CURSOR_APPLY_COMMAND output is not JSON. cmd=${cmd} output=${stdout.slice(0, 300)}`
    );
  }

  const out = parsed as Partial<CursorApplyOutput>;
  if (!out.changedFiles || !Array.isArray(out.changedFiles)) {
    throw new Error("CURSOR_APPLY_COMMAND JSON missing changedFiles: expected string[]");
  }
  return { changedFiles: out.changedFiles, summaryForAudit: out.summaryForAudit };
}

function applyCodeChangeStub(req: AutomationRequest): string[] {
  const outDir = join(process.cwd(), "generated");
  mkdirSync(outDir, { recursive: true });

  const filePath = join(outDir, `${req.workItem.issueKey}.md`);
  const content =
    `# ${req.workItem.issueKey}: ${req.workItem.summary}\n\n` +
    `- Source: ${req.workItem.source}\n` +
    (req.workItem.status ? `- Status: ${req.workItem.status}\n` : "") +
    (req.workItem.url ? `- URL: ${req.workItem.url}\n` : "") +
    (req.workItem.description ? `\n## Description\n\n${req.workItem.description}\n` : "");

  writeFileSync(filePath, content, "utf8");
  return [filePath];
}

function ensureOnBranch(branch: string) {
  const current = runCapture("git", ["branch", "--show-current"]);
  if (current === branch) return;

  const exists = runCapture("git", ["branch", "--list", branch]);
  if (exists) {
    run("git", ["checkout", branch]);
  } else {
    run("git", ["checkout", "-b", branch]);
  }
}

function stageAndCommit(message: string, allowEmpty = false): string | undefined {
  run("git", ["add", "-A"]);
  const args = ["commit", "-m", message];
  if (allowEmpty) args.splice(1, 0, "--allow-empty");
  // If there is nothing staged, don't attempt to commit.
  try {
    execFileSync("git", ["diff", "--cached", "--quiet"], { stdio: "ignore" });
    return undefined;
  } catch {
    // Non-zero means there are staged changes (or an error). Try commit; if it fails, surface it.
    run("git", args);
    return runCapture("git", ["rev-parse", "HEAD"]);
  }
}

function appendAuditLog(req: AutomationRequest, result: ApplyResult) {
  const dir = join(process.cwd(), ".automation");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "runs.ndjson");
  const entry = {
    ts: new Date().toISOString(),
    issueKey: req.workItem.issueKey,
    summary: req.workItem.summary,
    dryRun: req.dryRun,
    branchName: result.branchName,
    commitSha: result.commitSha ?? null,
    changedFiles: result.changedFiles,
  };
  writeFileSync(logPath, JSON.stringify(entry) + "\n", { encoding: "utf8", flag: "a" });
}

export function runAutomation(req: AutomationRequest): ApplyResult {
  ensureGitRepo();

  const branchName = safeBranchName(req.workItem.issueKey);
  ensureOnBranch(branchName);

  const { changedFiles } = runCursorApplyOrStub({ branchName, workItem: req.workItem });

  if (req.dryRun) {
    const result: ApplyResult = { branchName, changedFiles };
    appendAuditLog(req, result);
    return result;
  }

  const commitSha = stageAndCommit(
    `automation: apply ${req.workItem.issueKey} - ${req.workItem.summary}`.slice(0, 72)
  );

  const result: ApplyResult = { branchName, commitSha, changedFiles };
  appendAuditLog(req, result);
  return result;
}

export function readAuditTail(lines = 20): string {
  const logPath = join(process.cwd(), ".automation", "runs.ndjson");
  if (!existsSync(logPath)) return "";
  const content = readFileSync(logPath, "utf8").trimEnd();
  const all = content ? content.split("\n") : [];
  return all.slice(-lines).join("\n");
}

