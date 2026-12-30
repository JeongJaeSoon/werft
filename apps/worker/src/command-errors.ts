import type { ToldError, ToldErrorsResponse } from "@werft-ai/contracts";
import { agentErrorJson } from "@werft-ai/contracts/agent-error";
import type { EndedCommand } from "@werft-ai/runtime-core";

/** The result of a command waits no longer than this for a word under it. */
const WAIT_MS = 1_000;
/** A command's start is counted back from an API that hears of its end late. */
const SLACK_MS = 2_000;
/** The newest say it; an install that names more is not read to the end. */
const TOLD_MAX = 10;

export const STOPPED_LINE = "[Werft] Stopped by Werft while this command ran:";

// PyPI writes one name with either mark, and a file as its package, version
// and platform joined by the same one.
const plain = (text: string) =>
  text
    .toLowerCase()
    .replaceAll("_", "-")
    .replace(/-(?=\d+\.\d|(?:py|cp)\d)/g, " ");

/** `name` as a word of `text`: no part of a longer host, path or package. */
function names(text: string, name: string): boolean {
  const wanted = plain(name);
  for (
    let at = text.indexOf(wanted);
    at >= 0;
    at = text.indexOf(wanted, at + 1)
  ) {
    const before = text[at - 1] ?? "";
    const after = text.slice(at + wanted.length);
    if (/[\w.-]/.test(before)) continue;
    if (/^(?![\w-])(?!\.(?!(?:git|tgz|tar|zip)\b)\w)/.test(after)) return true;
  }
  return false;
}

/**
 * Whether what was stopped is what the command was about: both came from one
 * session at one time, and another command or tool may have been the one.
 */
function isOf({ error, names: called }: ToldError, said: string): boolean {
  if (said.includes(plain(error.message))) return true;
  return called.length > 0 && called.every((name) => names(said, name));
}

/** Shown whole already, as curl prints the body it was given. */
const isShown = ({ error }: ToldError, output: string): boolean =>
  output.includes(error.message) &&
  output.replaceAll("\\", "").includes(`"code":"${error.code}"`);

/**
 * What goes under a command's result: many a client says no more than that it
 * was refused, and the reason is Werft's to give. Undefined where nothing was
 * stopped, or where that could not be read.
 */
export async function commandErrors(
  read: (sinceMs: number) => Promise<ToldErrorsResponse | undefined>,
  { command, output, tookMs }: EndedCommand,
  waitMs = WAIT_MS,
): Promise<string | undefined> {
  const told = await Promise.race([
    read(Math.min(Math.ceil(tookMs) + SLACK_MS, 86_400_000)),
    Bun.sleep(waitMs),
  ]).catch(() => undefined);
  const said = plain(`${command}\n${output}`);
  const lines = new Set(
    (told?.errors ?? [])
      .filter((one) => isOf(one, said) && !isShown(one, output))
      .map(({ error }) => agentErrorJson(error)),
  );
  return lines.size === 0
    ? undefined
    : [STOPPED_LINE, ...[...lines].slice(-TOLD_MAX)].join("\n");
}
