import {
  agrees,
  type EnvironmentFile,
  exchange,
  kept,
  whole,
} from "./environment-exchange.ts";
import type { UnlistedOpen } from "./unlisted.ts";

const AT_ONCE = 8;

/**
 * `shut` is an address that may not be read now, `late` one not done with in
 * time, and `unanswered` one that gave no answer.
 */
export type FileAnswer = "same" | "differs" | "shut" | "late" | "unanswered";

/**
 * Downloads each file again, and says whether it still is what it was. What a
 * redirect leads to is asked for where it leads now: a signed address is
 * another one each time, and its file the same.
 */
export async function compareFiles(of: {
  files: readonly EnvironmentFile[];
  /** Whether an address may be read, and where it then is. */
  reach(
    url: URL,
    method: string,
  ): Promise<UnlistedOpen | "shut" | "unanswered">;
  signal: AbortSignal;
  /** Ends at the first that is anything but the same. */
  untilOneIsNot?: true;
  sending?: Parameters<typeof exchange>[3];
}): Promise<Map<EnvironmentFile, FileAnswer>> {
  const { files } = of;
  const answers = new Map<EnvironmentFile, FileAnswer>();
  const over = new AbortController();
  const signal = AbortSignal.any([of.signal, over.signal]);

  async function again(
    file: EnvironmentFile,
    url: URL,
  ): Promise<{ answer: FileAnswer; next: URL | null }> {
    const none = (answer: FileAnswer) => ({ answer, next: null });
    try {
      const via = await of.reach(url, file.method);
      if (typeof via === "string") return none(via);
      const sent = await exchange({ ...file, url }, via, signal, of.sending);
      if (sent === null) return none("unanswered");
      const { sha256 } = await whole(sent.response.body);
      return agrees(file, { ...file, ...kept(file.method, sent, sha256) })
        ? { answer: "same", next: sent.next }
        : none("differs");
    } catch {
      return none(of.signal.aborted ? "late" : "unanswered");
    }
  }

  const ledTo = (one: EnvironmentFile) =>
    one.location === null
      ? undefined
      : files.find(
          ({ url, method }) => url === one.location && method === one.method,
        );
  async function follow(first: EnvironmentFile): Promise<void> {
    let url = new URL(first.url);
    const seen = new Set<EnvironmentFile>();
    let file: EnvironmentFile | undefined = first;
    while (file !== undefined && !seen.has(file) && !signal.aborted) {
      seen.add(file);
      const { answer, next } = await again(file, url);
      if (over.signal.aborted) return;
      const before = answers.get(file);
      if (before === undefined || before === "same") answers.set(file, answer);
      if (answer !== "same") {
        if (of.untilOneIsNot) over.abort();
        return;
      }
      if (next === null) return;
      url = next;
      file = ledTo(file);
    }
  }

  const followed = new Set(files.flatMap((file) => ledTo(file) ?? []));
  const starts = files.filter((file) => !followed.has(file));
  // Then what no redirect led to after all, or only one in a ring.
  for (const some of [starts, [...followed]]) {
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (;;) {
          const file = some.shift();
          if (file === undefined || signal.aborted) return;
          if (!answers.has(file)) await follow(file);
        }
      }),
    );
  }
  if (of.signal.aborted) {
    for (const file of files) if (!answers.has(file)) answers.set(file, "late");
  }
  return answers;
}
