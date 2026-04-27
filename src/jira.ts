import { z } from "zod";
import type { WorkItem } from "./types";

// Minimal Jira webhook payload parsing: supports common "issue" payload shape.
const JiraIssueSchema = z.object({
  key: z.string().min(1),
  self: z.string().url().optional(),
  fields: z
    .object({
      summary: z.string().default(""),
      description: z.unknown().optional(),
      status: z.object({ name: z.string().optional() }).optional(),
    })
    .passthrough(),
});

const JiraWebhookSchema = z
  .object({
    webhookEvent: z.string().optional(),
    issue: JiraIssueSchema.optional(),
  })
  .passthrough();

function coerceDescription(input: unknown): string | undefined {
  if (typeof input === "string") return input;
  // Jira Cloud can send Atlassian Document Format (ADF) objects; keep JSON string for demo.
  if (input && typeof input === "object") return JSON.stringify(input);
  return undefined;
}

export function parseJiraWebhook(body: unknown): WorkItem {
  const parsed = JiraWebhookSchema.parse(body);
  const issue = parsed.issue;
  if (!issue) {
    throw new Error("Unsupported Jira webhook payload: missing issue");
  }

  return {
    source: "jira",
    issueKey: issue.key,
    summary: issue.fields.summary ?? "",
    description: coerceDescription(issue.fields.description),
    url: issue.self,
    status: issue.fields.status?.name,
  };
}

