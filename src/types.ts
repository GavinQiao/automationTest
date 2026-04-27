export type WorkItem = {
  source: "jira";
  issueKey: string;
  summary: string;
  description?: string;
  url?: string;
  status?: string;
};

export type AutomationRequest = {
  workItem: WorkItem;
  dryRun: boolean;
};

