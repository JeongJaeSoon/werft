import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SecretKey } from "./secret-cipher.ts";
import { viewNoteSeals } from "./view-note-seals.ts";

const seals = () =>
  viewNoteSeals(SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"));

test("[보안] a window's note is its own as it was signed, in that window alone", async () => {
  const { seal, holds } = seals();
  const at = { viewId: "V1", callbackId: "question.answer" };
  const note = JSON.stringify({ s: "one", m: "1700.0001" });
  const sealed = await seal(at, note);
  expect(await holds(at, note, sealed)).toBe(true);
  expect(await holds({ ...at, viewId: "V2" }, note, sealed)).toBe(false);
  expect(await holds({ ...at, callbackId: "home.unlink" }, note, sealed)).toBe(
    false,
  );
  expect(await holds(at, note.replace("one", "two"), sealed)).toBe(false);
  const [once, signed] = sealed.split(".");
  for (const none of ["", ".", `${once}.`, `.${signed}`, `x.${signed}`]) {
    expect(await holds(at, note, none)).toBe(false);
  }
  // Slack takes no two windows of a team under one `external_id`.
  expect(await seal(at, note)).not.toBe(sealed);
  expect(sealed.length).toBeLessThanOrEqual(255);
  // Of another installation.
  expect(await seals().holds(at, note, sealed)).toBe(false);
});
