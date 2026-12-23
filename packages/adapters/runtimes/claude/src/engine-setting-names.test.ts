import { expect, test } from "bun:test";
import { ENGINE_NAMES_CHECKED_AT } from "@werft-ai/contracts";
import manifest from "../package.json";

// A bumped engine may read new names: look before moving the pin.
test("the engine setting names were read from the pinned engine", () => {
  expect(manifest.dependencies["@anthropic-ai/claude-agent-sdk"]).toBe(
    ENGINE_NAMES_CHECKED_AT,
  );
});
