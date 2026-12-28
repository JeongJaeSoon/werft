import { randomBytes } from "node:crypto";
import type { KeyServiceReason } from "@werft-ai/contracts";
import {
  type KeyContext,
  openWithKey,
  sealWithKey,
} from "../secrets/secret-cipher.ts";
import {
  KeyServiceError,
  type KeyWrapper,
} from "../secrets/wrapped-key-box.ts";

export type FakeKeyWrapper = KeyWrapper & {
  /** What was asked, in order; `bytes` is what a wrap was handed. */
  readonly calls: {
    kind: "wrap" | "unwrap";
    context: KeyContext;
    bytes: Buffer | null;
  }[];
  /** Set: every call is answered with this. */
  failing: KeyServiceReason | null;
  /** Awaited inside every call, before it is answered. */
  onCall: (() => Promise<void>) | null;
};

/** A key address of its own each time, in the shape of an AWS KMS key's. */
export const fakeKeyRef = (): string =>
  `arn:aws:kms:ap-northeast-1:${String(100_000_000_000 + Math.floor(Math.random() * 1e9))}:key/${crypto.randomUUID()}`;

/** A key service in memory: opens only what it wrapped, under the same context. */
export function fakeKeyWrapper(ref: string = fakeKeyRef()): FakeKeyWrapper {
  const key = randomBytes(32);
  const aadOf = (context: KeyContext) =>
    Buffer.from(JSON.stringify(Object.entries(context).sort()));
  const fake: FakeKeyWrapper = {
    ref,
    calls: [],
    failing: null,
    onCall: null,
    async wrap(dataKey, context) {
      await called("wrap", context, Buffer.from(dataKey));
      const sealed = sealWithKey(key, aadOf(context), dataKey.toString("hex"));
      return Buffer.concat([sealed.nonce, sealed.ciphertext]).toString(
        "base64",
      );
    },
    async unwrap(wrapped, context) {
      await called("unwrap", context, null);
      const bytes = Buffer.from(wrapped, "base64");
      return Buffer.from(
        openWithKey(key, aadOf(context), {
          nonce: bytes.subarray(0, 12),
          ciphertext: bytes.subarray(12),
        }),
        "hex",
      );
    },
  };
  async function called(
    kind: "wrap" | "unwrap",
    context: KeyContext,
    bytes: Buffer | null,
  ) {
    fake.calls.push({ kind, context, bytes });
    await fake.onCall?.();
    if (fake.failing !== null) throw new KeyServiceError(fake.failing);
  }
  return fake;
}
