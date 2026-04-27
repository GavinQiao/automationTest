const payload = {
  webhookEvent: "jira:issue_updated",
  issue: {
    key: "DEMO-123",
    self: "https://your-domain.atlassian.net/rest/api/3/issue/DEMO-123",
    fields: {
      summary: "Add a hello endpoint",
      description: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Create /hello returning {hello:true}" }],
          },
        ],
      },
      status: { name: "Ready for Dev" },
    },
  },
};

process.stdout.write(JSON.stringify(payload, null, 2));

