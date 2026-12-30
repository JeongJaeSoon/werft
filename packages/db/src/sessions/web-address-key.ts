import { createHmac, randomBytes } from "node:crypto";
import type { KeysAtHand, SecretBox, SecretSlot } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { webAddresses, writtenWebAddresses } from "../schema.ts";
import {
  createSecretInTx,
  openSecretStamped,
  secretTransaction,
} from "../secrets/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { secretOwnerWorkspace } from "./installation-settings.ts";

/** What opens the key; a process with none keeps and compares no address. */
export type WebAddressBox = SecretBox | null | undefined;

const slotIn = (workspaceId: string): SecretSlot => ({
  workspaceId,
  owner: { kind: "web_addresses", id: "key" },
  purpose: "web_address_key",
});

/**
 * Makes the installation's one key for web addresses, unless it is there. It
 * is stored, not derived from the master key: a digest cannot be made again
 * from the address it stands for, so its key has to outlive a new master key.
 * For the same reason none is made beside digests an earlier key made.
 */
export async function keepWebAddressKey(
  tx: Database,
  keys: KeysAtHand,
): Promise<void> {
  const workspaceId = await secretOwnerWorkspace(tx);
  if (workspaceId === null) throw new Error("no workspace to keep a key under");
  const made = await createSecretInTx(tx, keys, slotIn(workspaceId), () =>
    randomBytes(32).toString("base64url"),
  );
  if (!made) return;
  const [left] = rowsOf<{ digests: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM ${webAddresses})
        OR EXISTS (SELECT 1 FROM ${writtenWebAddresses}) AS digests`),
  );
  if (left?.digests) {
    throw new Error("web addresses are kept with a key that is gone");
  }
}

/** A transaction that can make the key; without `box` it throws. */
export const keepingWebAddressKey =
  (db: Database, box: WebAddressBox) =>
  async <T>(
    work: (tx: Database, keepKey: () => Promise<void>) => Promise<T>,
  ): Promise<T> => {
    if (box == null) throw new Error("no box to keep a key in");
    return secretTransaction(db, box, (tx, keys) =>
      work(tx, () => keepWebAddressKey(tx, keys)),
    );
  };

/** Makes digests with the key; whoever reads the rows alone can check no guess. */
export type WebAddressDigester = {
  /** An address is compared over all of a person's sessions with it. */
  ofPerson(place: { personId: string }, digest: string): Buffer;
  /** What went into a tool is compared within its session alone. */
  ofSession(sessionId: string, digest: string): Buffer;
  /**
   * One for each beginning of `text`, the shortest first and the last its
   * whole; `after` goes on from the beginning a digest is of.
   */
  beginnings(
    place: { personId: string },
    text: string,
    after?: Buffer,
  ): Buffer[];
};

/** The beginning of a text a longer one is found by. */
export const beginningOf = (digest: Buffer): bigint => digest.readBigInt64BE();

/**
 * Throws without the key, or with one that does not open: an address nobody
 * can compare must not pass for one the session met.
 */
export async function webAddressDigester(
  db: Database,
  box: WebAddressBox,
): Promise<WebAddressDigester> {
  const workspaceId = await secretOwnerWorkspace(db);
  const stored =
    box == null || workspaceId === null
      ? null
      : await box.withKeysAtHand((keys) =>
          openSecretStamped(db, keys, slotIn(workspaceId)),
        );
  const key = stored?.value;
  if (key == null) throw new Error("the key for web addresses did not open");
  const keyed = (salt: string, digest: string) =>
    createHmac("sha256", key).update(`${salt}\n${digest}`).digest();
  return {
    ofPerson: ({ personId }, digest) => keyed(personId, digest),
    ofSession: keyed,
    beginnings({ personId }, text, after = keyed(personId, "beginning")) {
      let last = after;
      return Array.from({ length: text.length }, (_, at) => {
        last = createHmac("sha256", key)
          .update(last)
          .update(text.charAt(at))
          .digest();
        return last;
      });
    },
  };
}
