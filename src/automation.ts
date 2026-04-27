import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AutomationRequest } from "./types";

type ApplyResult = {
  branchName: string;
  commitSha?: string;
  changedFiles: string[];
  pushed?: boolean;
  prUrl?: string;
  mrUrl?: string;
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

function envBool(name: string, defaultValue: boolean) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  return ["1", "true", "yes", "y", "on"].includes(v.toLowerCase());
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

function ensureRemote(remote: string) {
  const out = runCapture("git", ["remote"]);
  const remotes = out ? out.split(/\r?\n/) : [];
  if (!remotes.includes(remote)) {
    throw new Error(`Missing git remote '${remote}'. Add it or set AUTOMATION_REMOTE.`);
  }
}

function pushBranch(remote: string, branch: string) {
  ensureRemote(remote);
  run("git", ["push", "-u", remote, `HEAD:${branch}`]);
}

function ensureGhAvailable() {
  try {
    runCapture("gh", ["--version"]);
  } catch {
    throw new Error("GitHub CLI 'gh' not found. Install it or disable AUTOMATION_CREATE_PR.");
  }
}

function ensureGlabAvailable() {
  try {
    runCapture("glab", ["--version"]);
  } catch {
    throw new Error("GitLab CLI 'glab' not found. Install it or disable AUTOMATION_CREATE_MR.");
  }
}

function tryGetExistingMrUrl(branch: string): string | undefined {
  try {
    const raw = runCapture("glab", ["mr", "view", branch, "-F", "json"]);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const webUrl =
      (typeof parsed.web_url === "string" && parsed.web_url) ||
      (typeof parsed.webUrl === "string" && parsed.webUrl) ||
      (typeof parsed.webUrl === "string" && parsed.webUrl);
    return typeof webUrl === "string" && webUrl ? webUrl : undefined;
  } catch {
    return undefined;
  }
}

function createOrGetMrUrl(opts: {
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}): string {
  ensureGlabAvailable();

  const existing = tryGetExistingMrUrl(opts.branch);
  if (existing) return existing;

  const args = [
    "mr",
    "create",
    "--source-branch",
    opts.branch,
    "--target-branch",
    opts.base,
    "--title",
    opts.title,
    "--description",
    opts.body,
    "--yes",
  ];
  if (opts.draft) args.push("--draft");

  // glab mr create prints human text; fetch URL via mr view for consistency.
  run("glab", args);

  const created = tryGetExistingMrUrl(opts.branch);
  if (!created) throw new Error("Failed to create MR: could not resolve MR URL");
  return created;
}

function tryGetExistingPrUrl(branch: string): string | undefined {
  try {
    const url = runCapture("gh", ["pr", "view", branch, "--json", "url", "--jq", ".url"]);
    return url || undefined;
  } catch {
    return undefined;
  }
}

function createOrGetPrUrl(opts: {
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}): string {
  ensureGhAvailable();

  const existing = tryGetExistingPrUrl(opts.branch);
  if (existing) return existing;

  const args = [
    "pr",
    "create",
    "--base",
    opts.base,
    "--head",
    opts.branch,
    "--title",
    opts.title,
    "--body",
    opts.body,
  ];
  if (opts.draft) args.push("--draft");

  const url = runCapture("gh", args);
  if (!url) throw new Error("Failed to create PR: empty gh output");
  return url;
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
    pushed: result.pushed ?? false,
    prUrl: result.prUrl ?? null,
    mrUrl: result.mrUrl ?? null,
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

  // Optional: push and open PR (demo chain: Jira -> Cursor -> commit -> PR)
  const shouldPush = envBool("AUTOMATION_PUSH", false);
  const shouldPr = envBool("AUTOMATION_CREATE_PR", false);
  const shouldMr = envBool("AUTOMATION_CREATE_MR", false);

  const remote = process.env.AUTOMATION_REMOTE?.trim() || "origin";
  const base = process.env.AUTOMATION_BASE_BRANCH?.trim() || "main";
  const draft = envBool("AUTOMATION_PR_DRAFT", true);

  if (shouldPush || shouldPr || shouldMr) {
    pushBranch(remote, branchName);
    result.pushed = true;
  }

  if (shouldPr) {
    const title = `${req.workItem.issueKey}: ${req.workItem.summary}`.slice(0, 120);
    const body =
      `## Context\n` +
      `- Jira: ${req.workItem.issueKey}\n` +
      (req.workItem.url ? `- URL: ${req.workItem.url}\n` : "") +
      `\n## Notes\n` +
      `Automated change generated by Cursor pipeline.\n`;

    result.prUrl = createOrGetPrUrl({
      branch: branchName,
      base,
      title,
      body,
      draft,
    });
  }

  if (shouldMr) {
    const title = `${req.workItem.issueKey}: ${req.workItem.summary}`.slice(0, 120);
    const body =
      `## Context\n` +
      `- Jira: ${req.workItem.issueKey}\n` +
      (req.workItem.url ? `- URL: ${req.workItem.url}\n` : "") +
      `\n## Notes\n` +
      `Automated change generated by Cursor pipeline.\n`;

    result.mrUrl = createOrGetMrUrl({
      branch: branchName,
      base,
      title,
      body,
      draft,
    });
  }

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

