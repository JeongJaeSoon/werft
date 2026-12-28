import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CheckedForWorkspace, SecretFilterError } from "@werft-ai/system";
import { whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import {
  cleanBody,
  cleanTitle,
} from "./action/change-request/pull-request-text.ts";
import { progressPart } from "./extensions/builtin/parts/progress.ts";
import { handoffConfirmation } from "./handoffs/handoff-confirmation.ts";
import { maskSecrets, maskSecretsIn } from "./text-checks.ts";

// Longer than is ever checked, so the check fails rather than finding nothing.
const text = "a ".repeat(17 * 1024 * 1024);
const failed = expect.objectContaining({ code: "INPUT_TOO_LARGE" });

test("a text for GitHub that could not be checked for secrets is not made", () => {
  const same = (line: string) => line;
  expect(() => cleanBody(text, 100, same)).toThrow(failed);
  expect(() => cleanTitle(text, same)).toThrow(failed);
});

test("an answer of the built-in server that could not be checked is not given", () => {
  expect(() => maskSecrets(text)).toThrow(failed);
  expect(() => maskSecretsIn({ found: [text] })).toThrow(failed);
});

test("a progress note that could not be checked is not written", async () => {
  const written: unknown[] = [];
  const noting = (checked?: CheckedForWorkspace) => async () =>
    progressPart(
      {
        write: async (_call, note) => {
          written.push(note);
          return true;
        },
      },
      checked,
    ).tools?.[0]?.call({ now: "Reading" }, {} as never);
  const unchecked = noting(async () => {
    throw new SecretFilterError("CRASH", "made to fail by a test");
  });
  await expect(unchecked()).rejects.toThrow(SecretFilterError);
  expect(written).toEqual([]);
  // One there was only no time for here is checked elsewhere.
  await whileChecksFail(noting());
  expect(written).toMatchObject([{ now: "Reading" }]);
});

test("a text to another agent that could not be checked is neither sent nor asked about", async () => {
  const userId = randomUUID();
  const hold = handoffConfirmation({
    awaiting: async () => [userId],
    spend: async () => {
      throw new Error("nobody was asked");
    },
  } as never);
  const writing = {
    does: "handOff",
    to: randomUUID(),
    turn: { asker: { userId, auth: null } },
    written: { request: text },
  } as never;
  const call = { sessionId: randomUUID() } as never;
  await expect(hold.unasked(call, writing)).rejects.toThrow(failed);

  // One there was only no time for here is judged as at any other time.
  const plain = {
    ...(writing as object),
    written: { request: "Read the notes.\n".repeat(400) },
  } as never;
  const judged = await hold.unasked(call, plain);
  expect(judged).not.toBeNull();
  expect(await whileChecksFail(() => hold.unasked(call, plain))).toEqual(
    judged,
  );
});
