import { randomBytes } from "node:crypto";
import type { KeyServiceReason } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import {
  derivedKey,
  type KeyContext,
  type KeysAtHand,
  openWithKey,
  SECRET_KEY_VERSION,
  type SealBinding,
  type SealedSecret,
  type SecretBox,
  SecretDecryptError,
  sealWithKey,
  type WrappedKey,
} from "./secret-cipher.ts";

export const DATA_KEY_BYTES = 32;

/** An opened key is used this long before the key service is asked again. */
export const OPENED_KEY_FRESH_MS = 5 * 60_000;
/** While the key service does not answer, this long after it last opened. */
export const OPENED_KEY_KEPT_MS = 60 * 60_000;
/** How long one key that did not answer is used without asking for it again. */
const ASK_AGAIN_MS = 30_000;
/** Runs of one piece of work: each has every key the runs before it lacked. */
const MAX_RUNS = 500;

/** What the work key is wrapped under. */
export const WORK_KEY_CONTEXT: KeyContext = { use: "work-key" };

export const newDataKey = (): Buffer => randomBytes(DATA_KEY_BYTES);

const REASON_TEXT: Record<KeyServiceReason, string> = {
  no_answer: "the key service did not answer",
  no_credentials: "this server has no sign-in to the key service",
  key_disabled: "the key is disabled or is to be deleted",
  key_missing: "the key service has no such key",
  no_permission: "the key service does not allow this server to use the key",
  refused: "the key service refused the request",
};

/** The key service did not open or wrap a key; its message names no key. */
export class KeyServiceError extends OutsideError {
  constructor(
    readonly reason: KeyServiceReason,
    options?: ErrorOptions,
  ) {
    super("key_service", REASON_TEXT[reason], options);
  }

  /** An answer that says no, as opposed to no answer. */
  get refused(): boolean {
    return this.reason !== "no_answer" && this.reason !== "no_credentials";
  }

  /** What a log line says beside the error's name. */
  get code(): string {
    return this.reason;
  }
}

/** The key service did not answer, so asking again may do. */
export const isKeyServiceAway = (error: unknown): boolean =>
  error instanceof KeyServiceError && !error.refused;

/**
 * The outside service that wraps and unwraps data keys. Both throw
 * KeyServiceError; `unwrap` throws SecretDecryptError for a text the key did
 * not wrap under that context. A value never goes to it.
 */
export interface KeyWrapper {
  /** The key's address, as the configuration names it. */
  readonly ref: string;
  /** The text is read by this wrapper alone. */
  wrap(dataKey: Buffer, context: KeyContext): Promise<string>;
  unwrap(wrapped: string, context: KeyContext): Promise<Buffer>;
}

export type KeyServiceTrouble = { reason: KeyServiceReason; since: Date };

export interface WrappedKeyBox extends SecretBox {
  /** What keeps the key service from being used now; null when nothing does. */
  trouble(): Promise<KeyServiceTrouble | null>;
}

const contextId = (context: KeyContext): string =>
  JSON.stringify(
    Object.entries(context).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

const openedId = (wrapped: WrappedKey, context: KeyContext): string =>
  `${contextId(context)}|${wrapped.text}`;

/** Ends a run whose keys are not all at hand; the work runs again with them. */
const notAtHand = () => new Error("a key the work needs is not at hand yet");

type NewKey = { dataKey: Buffer; wrapped: WrappedKey };

class Run implements KeysAtHand {
  readonly version = SECRET_KEY_VERSION;
  readonly #ref: string;
  readonly #opened = new Map<string, Buffer | Error>();
  readonly #made = new Map<string, (NewKey | Error)[]>();
  #used = new Map<string, number>();
  #toOpen = new Map<string, { wrapped: WrappedKey; context: KeyContext }>();
  #toMake = new Map<string, { context: KeyContext; count: number }>();

  constructor(ref: string) {
    this.#ref = ref;
  }

  get missed(): boolean {
    return this.#toOpen.size > 0 || this.#toMake.size > 0;
  }

  begin(): void {
    this.#used = new Map();
  }

  /** Asks for every key the last run lacked, with no transaction open. */
  async fetch(
    open: (wrapped: WrappedKey, context: KeyContext) => Promise<Buffer>,
    make: (context: KeyContext) => Promise<NewKey>,
  ): Promise<void> {
    const failed = (error: unknown) =>
      error instanceof Error ? error : new Error("a key could not be had");
    const toOpen = [...this.#toOpen];
    const toMake = [...this.#toMake];
    this.#toOpen = new Map();
    this.#toMake = new Map();
    await Promise.all([
      ...toOpen.map(async ([id, { wrapped, context }]) => {
        this.#opened.set(id, await open(wrapped, context).catch(failed));
      }),
      ...toMake.map(async ([id, { context, count }]) => {
        const made = this.#made.get(id) ?? [];
        const more = await Promise.all(
          Array.from({ length: count - made.length }, () =>
            make(context).catch(failed),
          ),
        );
        this.#made.set(id, [...made, ...more]);
      }),
    ]);
  }

  #wantOpen(wrapped: WrappedKey, context: KeyContext): void {
    const id = openedId(wrapped, context);
    if (!this.#opened.has(id)) this.#toOpen.set(id, { wrapped, context });
  }

  #wantMade(context: KeyContext, count: number): void {
    const id = contextId(context);
    if ((this.#made.get(id)?.length ?? 0) < count) {
      this.#toMake.set(id, { context, count });
    }
  }

  need(keys: {
    open?: readonly { binding: SealBinding; sealed: SealedSecret }[];
    seal?: readonly KeyContext[];
  }): void {
    for (const { binding, sealed } of keys.open ?? []) {
      if (sealed.wrapped?.key === this.#ref) {
        this.#wantOpen(sealed.wrapped, binding.context);
      }
    }
    const more = new Map<string, number>();
    for (const context of keys.seal ?? []) {
      const id = contextId(context);
      const count = (more.get(id) ?? this.#used.get(id) ?? 0) + 1;
      const made = this.#made.get(id)?.[count - 1];
      if (made instanceof Error) throw made;
      more.set(id, count);
      this.#wantMade(context, count);
    }
    this.done();
  }

  done(): void {
    if (this.missed) throw notAtHand();
  }

  seal(binding: SealBinding, value: string): SealedSecret {
    const id = contextId(binding.context);
    const used = this.#used.get(id) ?? 0;
    const made = this.#made.get(id)?.[used];
    if (made === undefined) {
      this.#wantMade(binding.context, used + 1);
      throw notAtHand();
    }
    if (made instanceof Error) throw made;
    this.#used.set(id, used + 1);
    return {
      ...sealWithKey(made.dataKey, binding.aad, value),
      wrapped: made.wrapped,
    };
  }

  open(binding: SealBinding, sealed: SealedSecret): string {
    const { wrapped } = sealed;
    // The address in the row is only compared, never asked: one written by
    // whoever can write the database must not choose where a key is opened.
    if (wrapped?.key !== this.#ref) throw new SecretDecryptError();
    const opened = this.#opened.get(openedId(wrapped, binding.context));
    if (opened === undefined) {
      this.#wantOpen(wrapped, binding.context);
      throw notAtHand();
    }
    if (opened instanceof Error) throw opened;
    return openWithKey(opened, binding.aad, sealed);
  }
}

/**
 * Seals each value under a data key of its own, which `wrapper` alone can
 * open. `workKey` is the one key, wrapped the same way, that every other use
 * is derived from.
 */
export function wrappedKeyBox(
  wrapper: KeyWrapper,
  workKey: string,
  options: { now?: () => number } = {},
): WrappedKeyBox {
  const now = options.now ?? Date.now;
  type Opened = { key: Buffer; openedAt: number; askAgainAt: number };
  const cache = new Map<string, Opened>();
  const asking = new Map<string, Promise<Buffer>>();
  const troubles: { open?: KeyServiceTrouble; wrap?: KeyServiceTrouble } = {};

  const noted = async <T>(
    kind: "open" | "wrap",
    ask: () => Promise<T>,
  ): Promise<T> => {
    try {
      const answer = await ask();
      delete troubles[kind];
      return answer;
    } catch (error) {
      if (error instanceof KeyServiceError) {
        troubles[kind] = {
          reason: error.reason,
          since: troubles[kind]?.since ?? new Date(now()),
        };
      } else if (error instanceof SecretDecryptError) {
        delete troubles[kind];
      }
      throw error;
    }
  };

  const forgetOld = () => {
    for (const [id, held] of cache) {
      if (now() - held.openedAt >= OPENED_KEY_KEPT_MS) cache.delete(id);
    }
  };

  async function ask(
    id: string,
    wrapped: WrappedKey,
    context: KeyContext,
  ): Promise<Buffer> {
    try {
      const key = await noted("open", () =>
        wrapper.unwrap(wrapped.text, context),
      );
      if (key.length !== DATA_KEY_BYTES) throw new SecretDecryptError();
      const openedAt = now();
      cache.set(id, {
        key,
        openedAt,
        askAgainAt: openedAt + OPENED_KEY_FRESH_MS,
      });
      return key;
    } catch (error) {
      if (!(error instanceof KeyServiceError)) {
        cache.delete(id);
        throw error;
      }
      if (error.refused) {
        cache.clear();
        throw error;
      }
      const held = cache.get(id);
      if (held === undefined || now() - held.openedAt >= OPENED_KEY_KEPT_MS) {
        cache.delete(id);
        throw error;
      }
      held.askAgainAt = now() + ASK_AGAIN_MS;
      return held.key;
    }
  }

  function opened(wrapped: WrappedKey, context: KeyContext): Promise<Buffer> {
    forgetOld();
    const id = openedId(wrapped, context);
    const held = cache.get(id);
    if (held !== undefined && now() < held.askAgainAt) {
      return Promise.resolve(held.key);
    }
    const under = asking.get(id);
    if (under !== undefined) return under;
    const asked = ask(id, wrapped, context).finally(() => asking.delete(id));
    asking.set(id, asked);
    return asked;
  }

  const make = async (context: KeyContext): Promise<NewKey> => {
    const dataKey = newDataKey();
    const text = await noted("wrap", () => wrapper.wrap(dataKey, context));
    return { dataKey, wrapped: { key: wrapper.ref, text } };
  };

  const theWorkKey: WrappedKey = { key: wrapper.ref, text: workKey };
  const openedWorkKey = () => opened(theWorkKey, WORK_KEY_CONTEXT);

  return {
    async withKeysAtHand(work) {
      const run = new Run(wrapper.ref);
      for (let runs = 0; runs < MAX_RUNS; runs += 1) {
        run.begin();
        try {
          const result = await work(run);
          run.done();
          return result;
        } catch (error) {
          // Whatever the work made of a missing key, it has not run whole.
          if (!run.missed) throw error;
        }
        await run.fetch(opened, make);
      }
      throw new Error("the values to seal or open kept changing");
    },

    async useKey(use) {
      return derivedKey(await openedWorkKey(), use);
    },

    async trouble() {
      try {
        // What failed before is tried again, not read back from memory: a key
        // service that is back is known to be.
        if (troubles.open === undefined) await openedWorkKey();
        else {
          const id = openedId(theWorkKey, WORK_KEY_CONTEXT);
          await ask(id, theWorkKey, WORK_KEY_CONTEXT);
        }
        if (troubles.wrap !== undefined) await make(WORK_KEY_CONTEXT);
      } catch (error) {
        if (!(error instanceof KeyServiceError)) throw error;
      }
      return troubles.open ?? troubles.wrap ?? null;
    },
  };
}
