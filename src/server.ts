import express from "express";
import { parseJiraWebhook } from "./jira";
import { readAuditTail, runAutomation } from "./automation";
import { computeBodyHash, markIfNew } from "./idempotency";
import type { AutomationRequest } from "./types";

const app = express();
app.use(
  express.json({
    limit: "2mb",
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

function envBool(name: string, defaultValue: boolean) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  return ["1", "true", "yes", "y", "on"].includes(v.toLowerCase());
}

function requireWebhookToken(req: express.Request) {
  const expected = process.env.AUTOMATION_WEBHOOK_TOKEN?.trim();
  if (!expected) return;
  const provided = String(req.header("x-automation-token") ?? "");
  if (provided !== expected) {
    const err = new Error("Unauthorized webhook: missing/invalid x-automation-token");
    (err as unknown as { status?: number }).status = 401;
    throw err;
  }
}

function getIdempotencyKey(req: express.Request): string {
  const headerKey =
    req.header("x-atlassian-webhook-identifier") ??
    req.header("x-request-id") ??
    req.header("x-correlation-id");
  if (headerKey) return `hdr:${headerKey}`;

  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
  if (rawBody && rawBody.length > 0) return `sha256:${computeBodyHash(rawBody)}`;

  // last resort: stringify parsed body (less stable)
  return `json:${computeBodyHash(Buffer.from(JSON.stringify(req.body ?? {}), "utf8"))}`;
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Jira -> internal work item -> automation apply
app.post("/webhooks/jira", (req, res) => {
  try {
    requireWebhookToken(req);
    const idemKey = getIdempotencyKey(req);
    const isNew = markIfNew(idemKey);
    if (!isNew) {
      res.status(202).json({ ok: true, deduped: true, idempotencyKey: idemKey });
      return;
    }

    const workItem = parseJiraWebhook(req.body);
    const dryRun = envBool("AUTOMATION_DRY_RUN", true);

    const result = runAutomation({ workItem, dryRun } satisfies AutomationRequest);
    res.json({ ok: true, deduped: false, idempotencyKey: idemKey, workItem, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = (err as unknown as { status?: number }).status ?? 400;
    res.status(status).json({ ok: false, error: message });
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

