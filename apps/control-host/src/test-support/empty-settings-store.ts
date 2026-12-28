import { mock } from "bun:test";
import * as db from "@werft-ai/db";

// Preloaded into a spawned settings seed: the installation is empty, so the
// command goes on to read its document without a database.
const store = { decideSeed: async () => ({ outcome: "empty" }) };

mock.module("@werft-ai/db", () => ({
  ...db,
  createPostgresSettingsDocumentStore: () => store,
}));
