import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { SecretBox } from "./secret-cipher.ts";

/** The window in a chat app a note belongs to. */
export type NotedView = { viewId: string; callbackId: string };

/**
 * Signs what Werft notes on a window in a chat app, which comes back with what
 * a person does there. Whoever holds the app's bot token can write one; only a
 * note signed here, for that very window, is read. The seal goes beside the
 * note, which stays as it was written.
 */
export function viewNoteSeals(box: SecretBox) {
  async function signature(
    at: NotedView,
    note: string,
    once: string,
  ): Promise<Buffer> {
    return createHmac("sha256", await box.useKey("view-note"))
      .update(JSON.stringify([at.viewId, at.callbackId, note, once]))
      .digest();
  }
  return {
    /** Another one each time, of the same note in the same window too. */
    async seal(at: NotedView, note: string): Promise<string> {
      const once = randomUUID();
      return `${once}.${(await signature(at, note, once)).toString("base64url")}`;
    },
    /** Whether `seal` is one made here of the note, for this window. */
    async holds(at: NotedView, note: string, seal: string): Promise<boolean> {
      const [once = "", signed = ""] = seal.split(".");
      const given = Buffer.from(signed, "base64url");
      const made = await signature(at, note, once);
      return given.length === made.length && timingSafeEqual(given, made);
    },
  };
}
export type ViewNoteSeals = ReturnType<typeof viewNoteSeals>;
