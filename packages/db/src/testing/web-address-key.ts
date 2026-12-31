// Test fixtures only: one box for the whole process, so that every world made
// in a database opens the one key it keeps for web addresses.
import { randomUUID } from "node:crypto";
import { SecretKey } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { secretTransaction } from "../secrets/index.ts";
import { keepWebAddressKey } from "../sessions/index.ts";

export const newTestBox = () =>
  SecretKey.fromHex(randomUUID().replaceAll("-", "").repeat(2), "TEST_KEY");

export const testBox = newTestBox();

/** The key, as turning the assistant on makes it. */
export const fixtureWebAddressKey = (db: Database) =>
  secretTransaction(db, testBox, keepWebAddressKey);
