import { expect, test } from "bun:test";
import { type AuditTextOrigin, hiddenFromAudit } from "./audit-text.ts";

test("audit text visibility: switch by origin", () => {
  const table: [AuditTextOrigin, boolean, boolean][] = [
    ["slack_message", false, true],
    ["slack_instruction", false, true],
    ["web_text", false, false],
    ["agent_answer", false, false],
    ["session_record", false, false],
  ];
  for (const [origin, shown, hidden] of table) {
    expect([origin, hiddenFromAudit(false, origin)]).toEqual([origin, shown]);
    expect([origin, hiddenFromAudit(true, origin)]).toEqual([origin, hidden]);
  }
});
