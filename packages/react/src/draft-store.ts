import type { ApiClient } from "@werft-ai/client";
import { type QueryScope, scopedKey } from "@werft-ai/core";

// Words typed and not sent, kept in the tab by who typed them and where: they
// outlive its reload, and go with the tab, with a sign-out, and once somebody
// else signs in there.

const PREFIX = "werft.draft/";

const ownerKey = ({ actor, workspace }: QueryScope) =>
  `${PREFIX}${workspace}/${actor}/`;

/** Where the words `client`'s person types at `place` are kept. */
export const draftKey = (client: ApiClient, place: string): string =>
  ownerKey(scopedKey(client)[0]) + place;

/** Forgets every kept draft but those of who is signed in as `but`. */
export function forgetDrafts(but?: QueryScope): void {
  const own = but === undefined ? null : ownerKey(but);
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith(PREFIX) && (own === null || !key.startsWith(own)))
        sessionStorage.removeItem(key);
  } catch {
    // With storage off none was kept.
  }
}

export function keptDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function keepDraft(key: string, text: string): void {
  try {
    if (text === "") sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, text);
  } catch {
    // It is known only while this page stays open.
  }
}
