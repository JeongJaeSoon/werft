import { readFileSync } from "node:fs";
import {
  beginKeyMove,
  type Database,
  endKeyMove,
  firstInstallationRowNeitherOpens,
  keepFirstServiceKey,
  type MasterKeyRewrap,
  readKeyCustody,
  rewrapInstallationMasterKey,
  type ServiceKey,
} from "@werft-ai/db";
import {
  CodedError,
  type KeyServiceTrouble,
  type KeyWrapper,
  newDataKey,
  type SecretBox,
  SecretDecryptError,
  SecretKey,
  WORK_KEY_CONTEXT,
  wrappedKeyBox,
} from "@werft-ai/platform";

// The one place that knows how this installation keeps its secret values:
// under the key in its configuration, or each under a key of its own that an
// outside key service wraps. Everything else is handed the box made here.

export const SECRET_KEY_SETTING = "PLATFORM_SECRET_KEY";
/** A path to a file holding the key, such as a mounted compose secret. */
export const SECRET_KEY_FILE_SETTING = "PLATFORM_SECRET_KEY_FILE";

export type MasterKeyReason =
  | "master_key_missing"
  | "master_key_invalid"
  | "master_key_mismatch"
  | "master_key_moving"
  | "master_key_not_in_use";

/** Why no master key was loaded; the message never carries a key or a path's content. */
export class MasterKeyError extends CodedError {
  constructor(
    readonly reason: MasterKeyReason,
    message: string,
  ) {
    super("MASTER_KEY_REFUSED", message);
  }
}

/** The key as it is configured: the key itself, or a key service's address. */
export type ConfiguredKey =
  | { kind: "key"; key: SecretKey }
  | { kind: "service"; ref: string };

const AWS_KMS_KEY =
  /^arn:(aws|aws-us-gov|aws-cn):kms:[a-z]{2}(-[a-z]+)+-\d:\d{12}:key\/(mrk-[0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** `source` names where the text came from; the text is never in an error. */
export function configuredKey(text: string, source: string): ConfiguredKey {
  if (AWS_KMS_KEY.test(text)) return { kind: "service", ref: text };
  if (text.startsWith("arn:")) {
    throw new MasterKeyError(
      "master_key_invalid",
      `${source} must be the address of one key, arn:aws:kms:<region>:<account>:key/<key id>; an alias is not taken`,
    );
  }
  try {
    return { kind: "key", key: SecretKey.fromHex(text, source) };
  } catch (error) {
    throw new MasterKeyError(
      "master_key_invalid",
      error instanceof Error ? error.message : `${source} is not a key`,
    );
  }
}

// Keys are compared as bytes: the same key in upper and lower case hex agrees.
export const sameKey = (a: ConfiguredKey, b: ConfiguredKey): boolean =>
  a.kind === "key"
    ? b.kind === "key" && a.key.bytes().equals(b.key.bytes())
    : b.kind === "service" && a.ref === b.ref;

/**
 * The one master key loader of the API, its roles and the operator commands:
 * the value in PLATFORM_SECRET_KEY, or the file PLATFORM_SECRET_KEY_FILE
 * names (one trailing newline allowed). Both set must agree.
 */
export function loadSecretKey(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): ConfiguredKey {
  const value = env[SECRET_KEY_SETTING] || undefined;
  const path = env[SECRET_KEY_FILE_SETTING] || undefined;
  let fromFile: string | undefined;
  if (path !== undefined) {
    try {
      fromFile = readFile(path).replace(/\r?\n$/, "");
    } catch {
      throw new MasterKeyError(
        "master_key_missing",
        `${SECRET_KEY_FILE_SETTING} names a file this process cannot read`,
      );
    }
    if (fromFile === "") {
      throw new MasterKeyError(
        "master_key_missing",
        `the file ${SECRET_KEY_FILE_SETTING} names is empty`,
      );
    }
  }
  const fileKey =
    fromFile === undefined
      ? null
      : configuredKey(fromFile, SECRET_KEY_FILE_SETTING);
  const envKey =
    value === undefined ? null : configuredKey(value, SECRET_KEY_SETTING);
  if (fileKey !== null && envKey !== null && !sameKey(fileKey, envKey)) {
    throw new MasterKeyError(
      "master_key_mismatch",
      `${SECRET_KEY_SETTING} and the file ${SECRET_KEY_FILE_SETTING} names hold different keys; set one of them`,
    );
  }
  const key = fileKey ?? envKey;
  if (key === null) {
    throw new MasterKeyError(
      "master_key_missing",
      `${SECRET_KEY_SETTING} is required: 64 hex characters, from \`openssl rand -hex 32\` (or a file named by ${SECRET_KEY_FILE_SETTING}). Keep it with the database backup; stored credentials open only with it`,
    );
  }
  return key;
}

export type KeyWrapperOf = (ref: string) => Promise<KeyWrapper>;

// Loaded only where an installation uses it.
const awsWrapperOf: KeyWrapperOf = async (ref) =>
  (await import("./aws-key-wrapper.ts")).awsKeyWrapper(ref);

const newServiceKey = async (wrapper: KeyWrapper): Promise<ServiceKey> => ({
  keyRef: wrapper.ref,
  workKey: await wrapper.wrap(newDataKey(), WORK_KEY_CONTEXT),
});

export type InstallationBox = {
  box: SecretBox;
  /** What keeps the key service from being used now; null when nothing does. */
  trouble(): Promise<KeyServiceTrouble | null>;
};

/**
 * The installation's box, or why it does not start: the configured key is not
 * the one its stored values are under. Throws KeyServiceError when the key
 * service does not open its work key.
 */
export async function openSecretBox(
  db: Database,
  key: ConfiguredKey,
  wrapperOf: KeyWrapperOf = awsWrapperOf,
): Promise<InstallationBox> {
  let { custody, anythingSealed } = await readKeyCustody(db);
  if (custody.next !== null) {
    throw new MasterKeyError(
      "master_key_moving",
      `stored values are being moved to another key and are not all under one yet. Keep the api and slack roles stopped. If master-key-rewrap is still running, let it finish; if it stopped, run it again as it was, or with the two keys swapped to go back. Then set ${SECRET_KEY_SETTING} to the new key, or to the old one if you went back`,
    );
  }
  const notInUse = (under: string) =>
    new MasterKeyError(
      "master_key_not_in_use",
      `${SECRET_KEY_SETTING} holds another key than the one stored values are under, which is ${under}. Set that one again, or stop the api and slack roles and move the values with master-key-rewrap first`,
    );
  if (key.kind === "key") {
    if (custody.now !== null) throw notInUse("an AWS KMS key");
    return { box: key.key, trouble: async () => null };
  }
  const wrapper = await wrapperOf(key.ref);
  if (custody.now === null) {
    if (anythingSealed) throw notInUse("a key of 64 hex characters");
    await keepFirstServiceKey(db, await newServiceKey(wrapper));
    ({ custody } = await readKeyCustody(db));
  }
  if (custody.now?.keyRef !== key.ref) {
    throw notInUse("another AWS KMS key");
  }
  const box = wrappedKeyBox(wrapper, custody.now.workKey);
  // Asked before anything is served: an installation that cannot open its
  // values does not start.
  await box.useKey("start");
  return { box, trouble: () => box.trouble() };
}

/**
 * Moves every stored value from one key to another; see master-key-rewrap.
 * Once a key service's key is on either side the move is marked in the
 * database, so no server starts on half of it: the same two keys go on with
 * it, and the two swapped take it back. Run again on a finished move, it moves
 * what is still under the old key.
 */
export async function moveToKey(
  db: Database,
  from: ConfiguredKey,
  to: ConfiguredKey,
  wrapperOf: KeyWrapperOf = awsWrapperOf,
): Promise<MasterKeyRewrap> {
  const refOf = (key: ConfiguredKey) => (key.kind === "key" ? null : key.ref);
  const isUnder = (held: ServiceKey | null, key: ConfiguredKey) =>
    (held?.keyRef ?? null) === refOf(key);
  const boxOf = async (
    key: ConfiguredKey,
    ...held: (ServiceKey | null)[]
  ): Promise<SecretBox> => {
    if (key.kind === "key") return key.key;
    const wrapper = await wrapperOf(key.ref);
    const own = held.find((one) => one?.keyRef === key.ref);
    if (own != null) return wrappedKeyBox(wrapper, own.workKey);
    // Its work key is not known here: it opens what has a key of its own.
    return {
      ...wrappedKeyBox(wrapper, ""),
      useKey: async () => {
        throw new SecretDecryptError();
      },
    };
  };

  const { custody } = await readKeyCustody(db);
  const { now, next, left } = custody;
  if (next === null && from.kind === "key" && to.kind === "key") {
    if (now === null) return rewrapInstallationMasterKey(db, from.key, to.key);
  } else if (next === null && (isUnder(now, from) || isUnder(now, to))) {
    const moved = isUnder(now, to);
    const oldBox = await boxOf(from, now, left);
    const target =
      moved || to.kind === "key"
        ? now
        : left?.keyRef === to.ref
          ? left
          : await newServiceKey(await wrapperOf(to.ref));
    const newBox = await boxOf(to, target);
    // Before anything changes, and before the mark, which keeps the servers
    // from starting: keys that are not the installation's change nothing.
    const unopened = await firstInstallationRowNeitherOpens(db, oldBox, newBox);
    if (unopened !== null) return stoppedBefore(unopened);
    // Moved already: what a server left running sealed since is moved too.
    if (moved) return rewrapInstallationMasterKey(db, oldBox, newBox);
    await newBox.useKey("move");
    await beginKeyMove(db, now, to.kind === "key" ? null : target);
    return moveToKey(db, from, to, wrapperOf);
  }

  const forth = next !== null && isUnder(now, from) && isUnder(next.key, to);
  const back = next !== null && isUnder(now, to) && isUnder(next.key, from);
  if (next === null || !(forth || back)) {
    throw new MasterKeyError(
      "master_key_not_in_use",
      next === null
        ? "stored values are under neither of the two keys; nothing was changed"
        : "stored values are being moved between two other keys; run it with those two, in either order",
    );
  }
  const target = forth ? next.key : now;
  const result = await rewrapInstallationMasterKey(
    db,
    await boxOf(from, forth ? now : next.key),
    await boxOf(to, target),
  );
  if (result.stopped === null) {
    await endKeyMove(db, target, forth ? now : next.key);
  }
  return result;
}

const stoppedBefore = (
  row: Pick<NonNullable<MasterKeyRewrap["stopped"]>, "table" | "id">,
): MasterKeyRewrap => {
  const none = () => ({ rewrapped: 0, alreadyNew: 0, skipped: 0 });
  return {
    tables: {
      egress_cas: none(),
      secret_values: none(),
      mcp_token_revocations: none(),
      conversation_turn_queue: none(),
    },
    skippedTurnIds: [],
    stopped: { ...row, reason: "opens_with_neither_key" },
  };
};
