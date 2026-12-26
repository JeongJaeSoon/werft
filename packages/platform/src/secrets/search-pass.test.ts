import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { searchPasses } from "./search-pass.ts";
import { SecretKey } from "./secret-cipher.ts";

const passes = () =>
  searchPasses(SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"));

test("[보안] a sealed pass opens for its own agent alone, and none that does not open is one", async () => {
  const { seal, open } = passes();
  const agentId = randomUUID();
  const pass = `mock-action-${randomUUID()}`;
  const sealed = await seal(agentId, pass);
  expect(Buffer.from(sealed, "base64").toString("latin1")).not.toContain(pass);
  expect(await open(agentId, sealed)).toBe(pass);
  expect(await open(randomUUID(), sealed)).toBeNull();
  expect(await passes().open(agentId, sealed)).toBeNull();
  expect(await open(agentId, "")).toBeNull();
});
