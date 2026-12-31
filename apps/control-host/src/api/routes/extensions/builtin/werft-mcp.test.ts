import { expect, test } from "bun:test";
import {
  addressAskPart,
  createWerftMcpServer,
  findWorkPart,
  handoffPart,
  sessionStatusPart,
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

// What a session's words may hold is judged in packages/db/src/monitoring/
// words-open.ts: a tool that tells it of other work is to be judged there
// before it is added here.
test("a session has only these tools of Werft's own", () => {
  const all = werftMcpParts({ version: "test" }, {
    waits: "on",
    threadFiles: {},
    fileSender: {},
  } as never).concat(
    handoffPart({} as never),
    findWorkPart({} as never),
    sessionStatusPart({} as never),
    addressAskPart({} as never),
  );
  expect(werftMcpToolNames(all).sort()).toEqual([
    "answer_handoff",
    "answer_handoff_confirmed",
    "ask_handoff_question",
    "decline_handoff",
    "document_place",
    "draft_routine",
    "find_work",
    "get_status",
    "hand_off_work",
    "hand_off_work_confirmed",
    "list_handoff_agents",
    "list_routines",
    "move_to_code_channel",
    "needs_connection",
    "needs_own_account",
    "offer_address_request",
    "open_thread_file",
    "pause_routine",
    "people_in_thread",
    "propose_task",
    "read_handoffs",
    "read_skill",
    "read_web_page",
    "read_web_page_confirmed",
    "report_repository_commands",
    "reschedule_routine",
    "search_docs",
    "send_files",
    "set_follow_up",
    "thread_files",
    "update_progress",
    "wait_for",
  ]);
});
