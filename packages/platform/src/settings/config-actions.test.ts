import { expect, test } from "bun:test";
import { INSTALLATION_CONFIG_KEYS } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import { installationConfigActions } from "./config-actions.ts";

test("a save of every setting asks for the settings action and the cleanup action", () => {
  expect([...installationConfigActions(INSTALLATION_CONFIG_KEYS)]).toEqual([
    "installation.settings.manage",
    "session_cleanup.manage",
  ]);
  expect(() =>
    installationConfigActions(["max_turn_seconds", "unregistered"]),
  ).toThrow(SessionServiceError);
});
