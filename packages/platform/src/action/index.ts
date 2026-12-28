// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { readablePullRequestText } from "./change-request/pull-request-read.ts";
export { ciJobOf, ciLogTail } from "./github/ci-log.ts";
export { signBuiltinMcpGrant } from "./github/github-mcp-server.ts";
export { judgeGiver, judgeGiverSafely } from "./tools/approval.ts";
export { hiddenFields, maskedFieldsError } from "./tools/approval-fields.ts";
export { switchedOff } from "./tools/dispatch.ts";
export {
  gitHubRefusalError,
  switchOffError,
  toolErrorOf,
} from "./tools/tool-error.ts";
