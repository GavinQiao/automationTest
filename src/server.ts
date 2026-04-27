import express from "express";
import { parseJiraWebhook } from "./jira";
import { readAuditTail, runAutomation } from "./automation";
import type { AutomationRequest } from "./types";

const app = express();
app.use(express.json({ limit: "2mb" }));

function envBool(name: string, defaultValue: boolean) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  return ["1", "true", "yes", "y", "on"].includes(v.toLowerCase());
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Jira -> internal work item -> automation apply
app.post("/webhooks/jira", (req, res) => {
  try {
    const workItem = parseJiraWebhook(req.body);
    const dryRun = envBool("AUTOMATION_DRY_RUN", true);

    const result = runAutomation({ workItem, dryRun } satisfies AutomationRequest);
    res.json({ ok: true, workItem, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ ok: false, error: message });
  }
});

app.get("/automation/audit", (req, res) => {
  const lines = Number(req.query.lines ?? "50");
  res.type("text/plain").send(readAuditTail(Number.isFinite(lines) ? lines : 50));
});

const port = Number(process.env.PORT ?? "8787");
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`listening on http://localhost:${port}`);
});

