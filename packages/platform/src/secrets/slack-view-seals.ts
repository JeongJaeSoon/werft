import { createHmac, timingSafeEqual } from "node:crypto";
import type { SecretBox } from "./secret-cipher.ts";

/** The window of Slack's a note belongs to. */
export type SlackViewAt = { viewId: string; callbackId: string };

/**
 * Signs what Werft notes on a window in Slack (`private_metadata`), which
 * comes back with what a person does there. Whoever holds an app's bot token
 * can write one; only a note signed here, for that very window, is read.
 */
export function slackViewSeals(box: SecretBox) {
  async function signature(at: SlackViewAt, note: string): Promise<Buffer> {
    return createHmac("sha256", await box.useKey("slack-view-note"))
      .update(JSON.stringify([at.viewId, at.callbackId, note]))
      .digest();
  }
  return {
    async seal(at: SlackViewAt, note: string): Promise<string> {
      return `${(await signature(at, note)).toString("base64url")}.${note}`;
    },
    /** The note; null for one Werft did not sign for this window. */
    async open(at: SlackViewAt, sealed: string): Promise<string | null> {
      const dot = sealed.indexOf(".");
      if (dot < 0) return null;
      const note = sealed.slice(dot + 1);
      const given = Buffer.from(sealed.slice(0, dot), "base64url");
      const made = await signature(at, note);
      return given.length === made.length && timingSafeEqual(given, made)
        ? note
        : null;
    },
  };
}
export type SlackViewSeals = ReturnType<typeof slackViewSeals>;
