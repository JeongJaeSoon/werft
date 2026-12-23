// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { readablePullRequestText } from "./change-request/pull-request-read.ts";
export { signBuiltinMcpGrant } from "./github/github-mcp-server.ts";
export { ciStatusFinal } from "./github/github-work-service.ts";
export { allowStillStands, giverMayApprove } from "./tools/approval.ts";
