import { expect, test } from "bun:test";
import { parseImageRuntime } from "@werft-ai/runtime-core";

import { CLAUDE_DESCRIPTOR } from "./descriptor.ts";
import { CLAUDE_RESTORABLE_RUNTIMES } from "./restorable-runtimes.ts";
import { CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_VERSION } from "./versions.ts";

// Moving the engine pin fails this until the list is decided for the new
// build: see the comment on CLAUDE_RESTORABLE_RUNTIMES.
test("the earlier builds to resume are decided for the pinned engine build", () => {
  expect(
    parseImageRuntime(JSON.stringify(CLAUDE_RESTORABLE_RUNTIMES)),
  ).toMatchObject({
    engine: CLAUDE_DESCRIPTOR.checkpointEngine,
    sdkVersion: CLAUDE_AGENT_SDK_VERSION,
    cliVersion: CLAUDE_CODE_VERSION,
  });
});
