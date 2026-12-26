import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import {
  isSettingsOwnerKind,
  type SecretOwnerRef,
} from "./ports/secret-store.ts";

/** What a sealed value is bound to: it opens under the same binding alone. */
export type SealBinding = {
  /** The use the value is sealed for; null for a stored secret. */
  use: string | null;
  aad: Buffer;
  /** What the value's own key is wrapped under, where it has one. */
  context: KeyContext;
};

/**
 * What an outside key service is told of a key it wraps. It is kept in that
 * service's own log, so it names ids and purposes and never a name a person
 * chose.
 */
export type KeyContext = Readonly<Record<string, string>>;

/** A value's own key as an outside key service gave it back. */
export type WrappedKey = {
  /** The address of the key it was wrapped by. */
  key: string;
  text: string;
};

type SealedBytes = { nonce: Buffer; ciphertext: Buffer };

/** `wrapped` is null for a value the master key sealed itself. */
export type SealedSecret = SealedBytes & { wrapped: WrappedKey | null };

/**
 * Seals and opens at once, so it can be called while a transaction holds
 * locks. One is only had through `SecretBox.withKeysAtHand`.
 */
export interface KeysAtHand {
  /** The version of the key rows are sealed under, which their AAD names. */
  readonly version: number;
  seal(binding: SealBinding, value: string): SealedSecret;
  /** Throws SecretDecryptError for a value this installation cannot open. */
  open(binding: SealBinding, sealed: SealedSecret): string;
  /**
   * Called before what cannot be undone, with every value the work has yet to
   * open or seal: past it, none of them makes the work run again.
   */
  need(values: {
    open?: readonly { binding: SealBinding; sealed: SealedSecret }[];
    seal?: readonly KeyContext[];
  }): void;
  /** Called before a commit: throws when the work went on without a key. */
  done(): void;
}

/**
 * The installation's way of keeping secret values. What seals or opens one
 * takes this; only the start of a process knows which way it is.
 */
export interface SecretBox {
  /** `work` may run more than once: see `KeysAtHand.need`. */
  withKeysAtHand<T>(work: (keys: KeysAtHand) => Promise<T>): Promise<T>;
  /**
   * A 32-byte key for one use other than stored secrets (a grant's or a
   * cookie's signature, a queued turn), the same in every process.
   */
  useKey(use: string): Promise<Buffer>;
}

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_HEX = /^[0-9a-fA-F]{64}$/;

export const SECRET_KEY_VERSION = 1;

export class SecretKeyError extends Error {
  override name = "SecretKeyError";
}

/** Raised for any ciphertext that does not open; it says nothing else. */
export class SecretDecryptError extends Error {
  override name = "SecretDecryptError";
  constructor() {
    super("Stored secret could not be decrypted");
  }
}

/**
 * The master key, sealing everything itself. Its bytes are not an enumerable
 * property, so a logger or JSON.stringify that reaches it prints nothing of
 * the key.
 */
export class SecretKey implements SecretBox, KeysAtHand {
  readonly #bytes: Buffer;
  readonly version: number;

  private constructor(bytes: Buffer, version: number) {
    this.#bytes = bytes;
    this.version = version;
  }

  /** `source` names where the value came from; the value is never in an error. */
  static fromHex(value: string, source: string): SecretKey {
    if (!KEY_HEX.test(value)) {
      throw new SecretKeyError(
        `${source} must be 64 hexadecimal characters (32 bytes); generate one with \`openssl rand -hex 32\``,
      );
    }
    return new SecretKey(Buffer.from(value, "hex"), SECRET_KEY_VERSION);
  }

  /** @internal for the key's own derivations */
  bytes(): Buffer {
    return this.#bytes;
  }

  #keyOf(use: string | null): Buffer {
    return use === null ? this.#bytes : derivedKey(this.#bytes, use);
  }

  /** Always at hand: `work` runs once. */
  withKeysAtHand<T>(work: (keys: KeysAtHand) => Promise<T>): Promise<T> {
    return work(this);
  }

  async useKey(use: string): Promise<Buffer> {
    return derivedKey(this.#bytes, use);
  }

  need(): void {}

  done(): void {}

  seal(binding: SealBinding, value: string): SealedSecret {
    return {
      ...sealWithKey(this.#keyOf(binding.use), binding.aad, value),
      wrapped: null,
    };
  }

  open(binding: SealBinding, sealed: SealedSecret): string {
    if (sealed.wrapped !== null) throw new SecretDecryptError();
    return openWithKey(this.#keyOf(binding.use), binding.aad, sealed);
  }

  toJSON(): string {
    return "[secret key]";
  }
}

export type SecretAadFields = {
  id: string;
  workspaceId: string;
  ownerRef: SecretOwnerRef;
  purpose: string;
  secretVersion: number;
  keyVersion: number;
};

/** `id|workspace_id|owner_ref|purpose|secret_version|key_version` */
export function secretAad(fields: SecretAadFields): Buffer {
  const parts = [
    fields.id,
    fields.workspaceId,
    fields.ownerRef,
    fields.purpose,
    String(fields.secretVersion),
    String(fields.keyVersion),
  ];
  if (parts.some((part) => part.length === 0 || part.includes("|"))) {
    throw new Error("Secret AAD fields must be non-empty and contain no '|'");
  }
  return Buffer.from(parts.join("|"), "utf8");
}

/**
 * The workspace, purpose and owner of a stored secret, for the key service.
 * The id of an installation setting is one an admin typed, so it goes as a
 * digest.
 */
export function secretContext(
  fields: Pick<SecretAadFields, "workspaceId" | "ownerRef" | "purpose">,
): KeyContext {
  const [kind = ""] = fields.ownerRef.split(":", 1);
  return {
    workspace: fields.workspaceId,
    purpose: fields.purpose,
    owner: isSettingsOwnerKind(kind)
      ? `${kind}:sha256:${createHash("sha256").update(fields.ownerRef).digest("hex")}`
      : fields.ownerRef,
  };
}

export const secretBinding = (fields: SecretAadFields): SealBinding => ({
  use: null,
  aad: secretAad(fields),
  context: secretContext(fields),
});

export function sealSecret(
  keys: KeysAtHand,
  fields: SecretAadFields,
  value: string,
): SealedSecret {
  if (fields.keyVersion !== keys.version) {
    throw new Error("Secret key version does not match the AAD");
  }
  return keys.seal(secretBinding(fields), value);
}

export function openSecret(
  keys: KeysAtHand,
  fields: SecretAadFields,
  sealed: SealedSecret,
): string {
  if (fields.keyVersion !== keys.version) throw new SecretDecryptError();
  return keys.open(secretBinding(fields), sealed);
}

/** Seals under a 32-byte key of one use (`SecretBox.useKey`), bound to `aad`. */
export function sealWithKey(
  key: Buffer,
  aad: Buffer,
  value: string,
): SealedBytes {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { nonce, ciphertext };
}

export function openWithKey(
  key: Buffer,
  aad: Buffer,
  sealed: SealedBytes,
): string {
  if (
    sealed.nonce.length !== NONCE_BYTES ||
    sealed.ciphertext.length < TAG_BYTES
  ) {
    throw new SecretDecryptError();
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, sealed.nonce, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.ciphertext.subarray(-TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.ciphertext.subarray(0, -TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new SecretDecryptError();
  }
}

/**
 * A 32-byte key for one use other than stored secrets (HKDF-SHA256, `use`
 * as the info), so what that use seals cannot be opened as a stored secret
 * or by another use, and the master key itself seals only stored secrets.
 */
export function derivedKey(key: Buffer, use: string): Buffer {
  return Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), use, 32));
}

export const derivedSecretKey = (key: SecretKey, use: string): Buffer =>
  derivedKey(key.bytes(), use);

/** What a reader may see of a value: its last four characters. */
export function lastFour(value: string): string {
  return value.slice(-4);
}
