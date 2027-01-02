import type { ToldError, ToldErrorsResponse } from "@werft-ai/contracts";
import { agentErrorJson } from "@werft-ai/contracts/agent-error";
import type { EndedCommand } from "@werft-ai/runtime-core";
import {
  type Requirement,
  unsatisfiedRequirements,
} from "./unsatisfied-requirements.ts";

/** The result of a command waits no longer than this for a word under it. */
const WAIT_MS = 1_000;
/** A command's start is counted back from an API that hears of its end late. */
const SLACK_MS = 2_000;
/** An install that names more is not read to the end. */
const TOLD_MAX = 10;

export const STOPPED_LINE = "[Werft] While this command ran:";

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

/** When it can be had; last of all for one that has no such time. */
const hadFrom = ({ error }: ToldError): number =>
  (typeof error.retry_after === "string" && Date.parse(error.retry_after)) ||
  Number.MAX_VALUE;

/** Of the versions left out that would do, the one that can be had first. */
function soonestFor(
  { name, takes }: Requirement,
  errors: readonly ToldError[],
): ToldError | undefined {
  return errors
    .filter(
      ({ names: [called, version] }) =>
        called !== undefined &&
        version !== undefined &&
        plain(called) === plain(name) &&
        takes(version),
    )
    .sort((a, b) => hadFrom(a) - hadFrom(b))[0];
}

const lineOf = ({ error }: ToldError) => agentErrorJson(error);

/**
 * What goes under a command's result: many a client says no more than that it
 * was refused, and the reason is Werft's to give. Said even where the output
 * shows the same error. Undefined where nothing was stopped, or where that could not be read.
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
  const errors = told?.errors ?? [];
  const said = plain(`${command}\n${output}`);
  const wanted = unsatisfiedRequirements(output).flatMap(
    (requirement) => soonestFor(requirement, errors) ?? [],
  );
  const lines = [
    ...new Set(
      errors
        .filter((one) => wanted.includes(one) || isOf(one, said))
        .map(lineOf),
    ),
  ];
  if (lines.length === 0) return undefined;
  // What a range wanted is kept before the newest of the rest.
  const first = new Set(wanted.map(lineOf));
  const kept = [...lines.filter((line) => !first.has(line)), ...first].slice(
    -TOLD_MAX,
  );
  return [STOPPED_LINE, ...lines.filter((line) => kept.includes(line))].join(
    "\n",
  );
}
