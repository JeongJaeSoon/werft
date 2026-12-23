// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { signBuiltinMcpGrant } from "./github/github-mcp-server.ts";
export { allowStillStands, giverMayApprove } from "./tools/approval.ts";
