const fs = require("node:fs");
const path = require("node:path");

function usage() {
  console.error("Usage: node tools/automation-apply.cjs <payload.json> [--dry-run]");
  process.exit(2);
}

const payloadPath = process.argv[2];
if (!payloadPath) usage();

const dryRun = process.argv.includes("--dry-run");

const body = JSON.parse(fs.readFileSync(payloadPath, "utf8"));

// Keep this file CommonJS so it can run regardless of TS build.
// We invoke the service logic indirectly by calling the HTTP endpoint if desired,
// but for the demo we write a generated file + git commit directly here.

const issueKey = body?.issue?.key;
const summary = body?.issue?.fields?.summary ?? "";
if (!issueKey) {
  console.error("Unsupported payload: missing body.issue.key");
  process.exit(1);
}

const outDir = path.join(process.cwd(), "generated");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${issueKey}.md`);
fs.writeFileSync(outFile, `# ${issueKey}: ${summary}\n`, "utf8");

console.log(`Wrote ${outFile}`);
console.log(`dryRun=${dryRun}`);

