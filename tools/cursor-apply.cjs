/**
 * Cursor apply adapter (placeholder).
 *
 * This file is intentionally simple and local:
 * - You will eventually replace CURSOR_APPLY_COMMAND with your real Cursor Cloud trigger.
 * - The real trigger should return a JSON payload describing the changed files.
 *
 * Contract:
 *   <command> tools/cursor-apply.cjs --input-json "<json>"
 * stdout:
 *   {"changedFiles":["..."],"summaryForAudit":"..."}
 */

const fs = require("node:fs");
const path = require("node:path");

function getArg(name) {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  return process.argv[i + 1];
}

const inputJson = getArg("--input-json");
if (!inputJson) {
  console.error("missing --input-json");
  process.exit(2);
}

/** @type {{branchName:string, workItem:{issueKey:string, summary:string, description?:string}}} */
const input = JSON.parse(inputJson);

// Placeholder "Cursor apply":
// write a deterministic file so repeated triggers are idempotent.
const outDir = path.join(process.cwd(), "generated");
fs.mkdirSync(outDir, { recursive: true });

const filePath = path.join(outDir, `${input.workItem.issueKey}.md`);
const content =
  `# ${input.workItem.issueKey}: ${input.workItem.summary}\n\n` +
  `- Branch: ${input.branchName}\n` +
  (input.workItem.description ? `\n## Description\n\n${input.workItem.description}\n` : "");

fs.writeFileSync(filePath, content, "utf8");

process.stdout.write(
  JSON.stringify({
    changedFiles: [filePath],
    summaryForAudit: "cursor-apply placeholder wrote generated/<ISSUE>.md",
  })
);

