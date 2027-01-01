import type {
  ApprovalCardMessages,
  PermissionRequest,
} from "../components/session/approval-card.tsx";

export const REQUEST: PermissionRequest = {
  request_id: "req_1",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool: "Bash",
  input: { command: "echo alpha > hello.txt" },
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: "2026-10-21T01:10:00.000Z",
};

export const MESSAGES: ApprovalCardMessages = {
  title: (tool) => `${tool} asks`,
  input: "input",
  inputNames: {
    tool: "Tool",
    reason: "Why",
    rest: "Rest",
  },
  expires: (at) => `expires ${at}`,
  expired: "expired",
  allow: "Allow",
  deny: "Deny",
};
