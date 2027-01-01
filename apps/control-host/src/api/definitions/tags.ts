export const OPENAPI_TAGS = [
  {
    name: "Health",
    description: "Check process health, readiness and API metadata.",
  },
  {
    name: "Auth",
    description:
      "Discover the API, sign in (including by redeeming an invite) and manage authenticated browser sessions.",
  },
  {
    name: "Sessions",
    description: "Create sessions and inspect their state and usage.",
  },
  {
    name: "Messages & turns",
    description: "Send session input and inspect turn history and results.",
  },
  {
    name: "Events",
    description: "Stream durable session events.",
  },
  {
    name: "Pending requests",
    description: "List and answer pending permission and question requests.",
  },
  {
    name: "Notices",
    description: "Read what Werft told the signed-in person.",
  },
  {
    name: "Pushes & pull requests",
    description:
      "Read what a session pushed to GitHub, and open, change and comment on the pull requests of its branches.",
  },
  {
    name: "GitHub work",
    description:
      "Start, read and rerun GitHub Actions runs in a session's repository, as the agent's settings and the workspace ceiling allow.",
  },
  {
    name: "Session control",
    description:
      "Stop, pause, resume, close or interrupt a session's execution.",
  },
  {
    name: "Recovery",
    description:
      "Resolve sessions that require a recovery decision. Whoever may control a session (`controllable` on its detail) also gives up its unknown turn (`abandon`) or its lost context (`start_fresh`); the other decisions are an operator's and take `sessions:recover`, from a cookie session or an API key.",
  },
  {
    name: "Owner",
    description:
      "See and stop every session of the workspace, read a session outside its share with an audited reason, decide recovery for any session, and end the frozen sessions of disabled members without reading them. Owners, signed in. Every operation here refuses an API key except the recovery decision, which also takes a key holding `sessions:recover`, but only for sessions the key can already see.",
  },
  {
    name: "Members",
    description:
      "Invite people, change member roles and issue password reset links. Owners, from a browser session.",
  },
  {
    name: "Teams",
    description:
      "Group people into teams that manage agents. A team's managers manage the agents it is the managing team of or was added to; its other members use them, read their records, answer what they ask and stop them. Owners create and delete teams; who is in a team and its name are changed by owners and by that team's managers. From a browser session. A person added joins at once, without accepting.",
  },
  {
    name: "Workspace settings",
    description:
      "Settings of one workspace: how long authorization decisions are kept, its Slack apps, app configuration token and guest access, its GitHub Apps, repositories and Packages, and its own remote MCP servers. Signed-in people only; who may read or change each one is in its description.",
  },
  {
    name: "Audit log",
    description:
      "The workspace's access decisions and command receipts, newest first, as pages or as one NDJSON export. Owners only, signed in; reading it is itself recorded.",
  },
  {
    name: "Achievements",
    description:
      "The workspace's achievement categories, types and rules, and the judge that decides the rules it asks. Every member reads them; owners change them, signed in.",
  },
  {
    name: "Installation settings",
    description:
      "Provider connections, repository credentials and the remote MCP server catalog of the whole installation, the settings document that exports and imports them, where Slack's events enter, and the execution settings every workspace runs under. A workspace owner, signed in. API keys are refused.",
  },
  {
    name: "Slack callbacks",
    description:
      "The request URLs Slack calls for each agent's app, for events and for interactivity. Slack signs every request; people and API keys do not call them.",
  },
  {
    name: "GitHub callbacks",
    description:
      "The webhook URL GitHub calls for the workspaces' GitHub Apps, so Git skills learn of a push. GitHub signs every delivery; people and API keys do not call it.",
  },
  {
    name: "Agents",
    description:
      "Write agent cards, save settings on a provider connection and activate them. Owners, and each agent's own managers.",
  },
  {
    name: "Linked accounts",
    description:
      "Link and unlink the caller's own Slack account through Sign in with Slack.",
  },
  {
    name: "API keys",
    description:
      "Issue and revoke keys, never above what the issuer holds. Signed-in people only.",
  },
  {
    name: "Limits & receipts",
    description:
      "Inspect installation limits and asynchronous command receipts.",
  },
] as const;

export type ApiTagName = (typeof OPENAPI_TAGS)[number]["name"];

// Scalar renders these as the sections of the reference sidebar.
export const OPENAPI_TAG_GROUPS = [
  { name: "Getting started", tags: ["Auth", "API keys"] },
  { name: "Agents", tags: ["Agents", "Slack callbacks"] },
  {
    name: "Sessions",
    tags: [
      "Sessions",
      "Messages & turns",
      "Events",
      "Pending requests",
      "Notices",
      "Session control",
      "Pushes & pull requests",
      "GitHub work",
    ],
  },
  {
    name: "Workspace management",
    tags: [
      "Members",
      "Teams",
      "Linked accounts",
      "Workspace settings",
      "GitHub callbacks",
      "Audit log",
      "Achievements",
    ],
  },
  { name: "Administration", tags: ["Owner", "Recovery"] },
  {
    name: "Operations",
    tags: ["Installation settings", "Health", "Limits & receipts"],
  },
] as const satisfies readonly { name: string; tags: readonly ApiTagName[] }[];
