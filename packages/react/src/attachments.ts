import { type ApiClient, ApiError, uploadFile } from "@werft-ai/client";
import { MESSAGE_FILES_MAX, TURN_FILE_MAX_BYTES } from "@werft-ai/contracts";
import { useState, useSyncExternalStore } from "react";
import { useWerft } from "./provider.tsx";

/**
 * Why a file is not attached. `failed` may be tried again; `unavailable`: this
 * install keeps no files.
 */
export type AttachFailure = "too_large" | "failed" | "unavailable";

export interface AttachedFile {
  readonly key: number;
  readonly name: string;
  readonly bytes: number;
  /** A small picture of it as a data URL; null until drawn, or for none. */
  readonly image: string | null;
  readonly state:
    | { readonly kind: "uploading"; readonly part: number }
    | { readonly kind: "ready"; readonly id: string }
    | { readonly kind: "failed"; readonly reason: AttachFailure };
}

export interface AttachedFiles {
  readonly files: readonly AttachedFile[];
  /** More were picked than a message takes; the first ones are kept. */
  readonly tooMany: boolean;
}

/** Why a message with these files cannot go yet. */
export type AttachGate = "uploading" | "failed";

export const gateOf = ({ files }: AttachedFiles): AttachGate | null =>
  files.some(({ state }) => state.kind === "failed")
    ? "failed"
    : files.some(({ state }) => state.kind === "uploading")
      ? "uploading"
      : null;

/** The ids a message sends, in the order shown. */
export const readyIds = ({ files }: AttachedFiles): string[] =>
  files.flatMap(({ state }) => (state.kind === "ready" ? [state.id] : []));

/** A page keeps six connections to a server, and reads the rest over them. */
const AT_ONCE = 3;
const NONE: AttachedFiles = { files: [], tooMany: false };

/**
 * The files being attached to one message: each goes up as it is picked, on
 * its own, so one that fails leaves the others and the text as they were.
 */
export class Attachments {
  #client: ApiClient;
  #now: AttachedFiles = NONE;
  #sources = new Map<number, { file: File; stop: AbortController | null }>();
  #waiting: number[] = [];
  #going = 0;
  #next = 1;
  #listeners = new Set<() => void>();

  constructor(client: ApiClient) {
    this.#client = client;
  }

  readonly snapshot = () => this.#now;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  add(picked: readonly { file: File; name: string }[]) {
    const room = Math.max(0, MESSAGE_FILES_MAX - this.#now.files.length);
    const added = picked.slice(0, room).map(({ file, name }): AttachedFile => {
      const key = this.#next++;
      this.#sources.set(key, { file, stop: null });
      const tooLarge = file.size > TURN_FILE_MAX_BYTES;
      if (!tooLarge) this.#waiting.push(key);
      void thumbnailOf(file).then((image) => {
        if (image !== null) this.#change(key, { image });
      });
      return {
        key,
        name,
        bytes: file.size,
        image: null,
        state: tooLarge
          ? { kind: "failed", reason: "too_large" }
          : { kind: "uploading", part: 0 },
      };
    });
    this.#set({
      files: [...this.#now.files, ...added],
      tooMany: picked.length > room,
    });
    this.#go();
  }

  remove(key: number) {
    this.#sources.get(key)?.stop?.abort();
    this.#sources.delete(key);
    this.#waiting = this.#waiting.filter((each) => each !== key);
    this.#set({
      files: this.#now.files.filter((file) => file.key !== key),
      tooMany: false,
    });
  }

  retry(key: number) {
    if (!this.#sources.has(key)) return;
    this.#change(key, { state: { kind: "uploading", part: 0 } });
    this.#waiting.push(key);
    this.#go();
  }

  /** A message took these; what was attached meanwhile stays. */
  sent(ids: readonly string[]) {
    const files = this.#now.files.filter(({ key, state }) => {
      const gone = state.kind === "ready" && ids.includes(state.id);
      if (gone) this.#sources.delete(key);
      return !gone;
    });
    this.#set({ files, tooMany: false });
  }

  /** The server no longer has these to give: each is to go up again. */
  lost(ids: readonly string[]) {
    for (const { key, state } of this.#now.files)
      if (state.kind === "ready" && ids.includes(state.id))
        this.#change(key, { state: { kind: "failed", reason: "failed" } });
  }

  #go() {
    while (this.#going < AT_ONCE) {
      const key = this.#waiting.shift();
      if (key === undefined) return;
      this.#going += 1;
      void this.#upload(key).finally(() => {
        this.#going -= 1;
        this.#go();
      });
    }
  }

  async #upload(key: number) {
    const source = this.#sources.get(key);
    const name = this.#now.files.find((file) => file.key === key)?.name;
    if (source === undefined || name === undefined) return;
    const stop = new AbortController();
    source.stop = stop;
    try {
      const { id } = await uploadFile(this.#client, source.file, name, {
        signal: stop.signal,
        onProgress: (part) =>
          this.#change(key, { state: { kind: "uploading", part } }),
      });
      this.#change(key, { state: { kind: "ready", id } });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      this.#change(key, {
        state: {
          kind: "failed",
          reason:
            status === 413
              ? "too_large"
              : status === 404
                ? "unavailable"
                : "failed",
        },
      });
    }
  }

  #change(key: number, to: Partial<AttachedFile>) {
    if (!this.#now.files.some((file) => file.key === key)) return;
    this.#set({
      ...this.#now,
      files: this.#now.files.map((file) =>
        file.key === key ? { ...file, ...to } : file,
      ),
    });
  }

  #set(next: AttachedFiles) {
    this.#now = next;
    for (const listener of this.#listeners) listener();
  }
}

const THUMBNAIL_PX = 80;

/**
 * The middle of a picture, small, as a data URL: the page's policy lets no
 * `blob:` picture in. Null for what the browser cannot draw.
 */
async function thumbnailOf(file: File): Promise<string | null> {
  if (
    !file.type.startsWith("image/") ||
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas !== "function"
  )
    return null;
  try {
    const picture = await createImageBitmap(file);
    const side = Math.min(picture.width, picture.height);
    const canvas = new OffscreenCanvas(THUMBNAIL_PX, THUMBNAIL_PX);
    canvas
      .getContext("2d")
      ?.drawImage(
        picture,
        (picture.width - side) / 2,
        (picture.height - side) / 2,
        side,
        side,
        0,
        0,
        THUMBNAIL_PX,
        THUMBNAIL_PX,
      );
    picture.close();
    const small = await canvas.convertToBlob();
    const bytes = new Uint8Array(await small.arrayBuffer());
    return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
  } catch {
    return null;
  }
}

// By client, which is one signed-in person's.
const kept = new WeakMap<ApiClient, Map<string, Attachments>>();

function keptAt(client: ApiClient, place: string): Attachments {
  const places = kept.get(client) ?? new Map<string, Attachments>();
  kept.set(client, places);
  const found = places.get(place) ?? new Attachments(client);
  places.set(place, found);
  return found;
}

/**
 * The files being attached at `place`, kept while the page is open as a draft's
 * text is; with no place they go with the component.
 */
export function useAttachments(place?: string): Attachments {
  const { client } = useWerft();
  const [own] = useState(() => new Attachments(client));
  return place === undefined ? own : keptAt(client, place);
}

export const useAttached = (attachments: Attachments): AttachedFiles =>
  useSyncExternalStore(attachments.subscribe, attachments.snapshot);
