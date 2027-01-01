import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SecretKey } from "./secret-cipher.ts";
import { slackViewSeals } from "./slack-view-seals.ts";

const seals = () =>
  slackViewSeals(
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );

test("[보안] a window's note is read as it was signed, in that window alone", async () => {
  const { seal, open } = seals();
  const at = { viewId: "V1", callbackId: "question.answer" };
  const note = JSON.stringify({ s: "one", m: "1700.0001" });
  const sealed = await seal(at, note);
  expect(await open(at, sealed)).toBe(note);
  expect(await open({ ...at, viewId: "V2" }, sealed)).toBeNull();
  expect(await open({ ...at, callbackId: "home.unlink" }, sealed)).toBeNull();
  expect(await open(at, sealed.replace("one", "two"))).toBeNull();
  for (const unsigned of [note, `.${note}`, "", "running"]) {
    expect(await open(at, unsigned)).toBeNull();
  }
  // Of another installation.
  expect(await seals().open(at, sealed)).toBeNull();
});
