import { expect, test } from "bun:test";
import {
  createWerftMcpServer,
  WERFT_WAIT_TOOL,
  werftMcpToolNames,
} from "@werft-ai/platform";
import { werftMcpParts } from "./werft-mcp.ts";

// Listing the parts reads nothing: the stores are asked only on a call.
const partsWith = (waits: "off" | "on") =>
  werftMcpParts({ version: "test" }, { waits } as never);

test("while waits are off no session has the tool that arms one, by the list or by its name", async () => {
  expect(werftMcpToolNames(partsWith("on"))).toContain(WERFT_WAIT_TOOL);
  const off = partsWith("off");
  expect(werftMcpToolNames(off)).not.toContain(WERFT_WAIT_TOOL);
  const answer = await createWerftMcpServer({ parts: off, version: "test" })(
    { sessionId: "session-1", attemptId: "att-1" },
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: WERFT_WAIT_TOOL,
        arguments: { for: "pr_checks", pull_request_number: 1, note: "n" },
      },
    },
    "req-1",
  );
  expect(answer?.error?.message).toBe("Unknown tool");
});
