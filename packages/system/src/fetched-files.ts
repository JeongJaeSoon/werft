/**
 * The list of files that installs download from beside the package registries:
 * each address asked for, and what came of it. Werft's CI makes it, and a line
 * is `listed` once the same bytes came again a week later.
 *
 * Imports nothing of this package: the egress proxy's image copies the file in.
 */
import { gunzipSync } from "node:zlib";

export const FETCHED_FILES_FILE = "fetched-files-v1.gz";
export const MAX_FETCHED_FILES_BYTES = 16 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const FORMAT = 1;
const SHA256 = /^[0-9a-f]{64}$/;

/** `withdrawn` is a file known not to be had. A line of any other state says nothing. */
export type FetchedFile =
  | { state: "listed"; sha256: string }
  | { state: "withdrawn" };

export type FetchedFileList = {
  generated_at: string;
  files: ReadonlyMap<string, FetchedFile>;
};

/** The list in a compressed file's bytes; null for anything else. */
export function unpackFetchedFiles(packed: Uint8Array): FetchedFileList | null {
  if (packed.byteLength > MAX_FETCHED_FILES_BYTES) return null;
  try {
    const { format, generated_at, files } = JSON.parse(
      gunzipSync(packed, { maxOutputLength: MAX_UNPACKED_BYTES }).toString(),
    );
    if (format !== FORMAT || !Number.isFinite(Date.parse(generated_at))) {
      return null;
    }
    const read = new Map<string, FetchedFile>();
    for (const [url, { state, sha256 }] of Object.entries<
      Record<string, unknown>
    >(files)) {
      if (state === "withdrawn") read.set(url, { state });
      else if (state === "listed") {
        if (typeof sha256 !== "string" || !SHA256.test(sha256)) return null;
        read.set(url, { state, sha256 });
      }
    }
    return { generated_at, files: read };
  } catch {
    return null;
  }
}

/** What the list says of an address, by the words its lines are written in. */
export const fetchedFileAt = (
  list: FetchedFileList | null,
  { protocol, hostname, port, pathname, search }: URL,
): FetchedFile | undefined =>
  protocol === "https:" && port === ""
    ? list?.files.get(`https://${hostname}${pathname}${search}`)
    : undefined;

/** An address as people are shown it: what follows its `?` may be a secret. */
export const shownAddress = ({ host, pathname }: URL): string =>
  `${host}${pathname}`;
