import {
  CHECKPOINT_UPSTREAM_PREFIX,
  MAX_CHECKPOINT_MERGED,
  MAX_CHECKPOINT_SOURCES,
} from "@werft-ai/runtime-core";
import { required } from "./capture-checks.ts";
import type { Git } from "./workspace.ts";

/**
 * Where HEAD's history meets what origin has (or `known` had), past what
 * `remote` already covers. None when there are too many to list.
 */
export async function mergedTips(
  workspace: Git,
  head: string,
  remote: readonly string[],
  known: readonly string[],
): Promise<string[]> {
  const listed = await required(
    workspace([
      "rev-list",
      "--boundary",
      head,
      "--not",
      "--remotes=origin",
      ...known,
    ]),
    "rev-list",
  );
  const lines = listed.split("\n").filter((line) => line !== "");
  const met =
    lines.length === 0
      ? [head]
      : lines
          .filter((line) => line.startsWith("-"))
          .map((line) => line.slice(1));
  if (met.length === 0) return [];
  const beyond = new Set(
    (
      await required(
        workspace(["rev-list", ...met, "--not", ...remote]),
        "rev-list",
      )
    ).split("\n"),
  );
  const tips = met.filter((oid) => beyond.has(oid));
  return tips.length > MAX_CHECKPOINT_MERGED ? [] : tips;
}

const MAX_SOURCE_NAME_LENGTH = 200;

/** The local branches kept so a push can name them, newest commit first. */
export async function localSources(
  workspace: Git,
): Promise<Array<{ commit: string; name: string }>> {
  const listed = await workspace([
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(objectname)%00%(objecttype)",
    "refs/heads/",
  ]);
  if (listed.code !== 0) return [];
  const sources: Array<{ commit: string; name: string }> = [];
  for (const line of listed.stdout.split("\n")) {
    const [ref = "", commit = "", type = ""] = line.split("\0");
    const name = ref.slice("refs/heads/".length);
    if (
      type !== "commit" ||
      !/^[0-9a-f]{40}$/.test(commit) ||
      name === "" ||
      name.length > MAX_SOURCE_NAME_LENGTH
    ) {
      continue;
    }
    sources.push({ commit, name });
    if (sources.length === MAX_CHECKPOINT_SOURCES) break;
  }
  return sources;
}

/**
 * The `CHECKPOINT_UPSTREAM_PREFIX` ref for what `branch` tracks, when that
 * is a branch on origin the checkout has a commit for. Only origin's: it is
 * the one remote a restore adds back. Anything else is left out rather than
 * refused, the checkout restoring without an upstream as before.
 */
export async function originUpstream(
  workspace: Git,
  branch: string,
): Promise<[string, string] | undefined> {
  // One read, so the remote, origin's branch and the ref origin's fetch
  // refspec maps it to (not always `refs/remotes/origin/<name>`) come from
  // the same `branch.<name>.merge` entry when the config lists several.
  const upstream = await workspace([
    "for-each-ref",
    "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
    `refs/heads/${branch}`,
  ]);
  const [remote, tracked = "", ref = ""] = upstream.stdout
    .replace(/\n$/, "")
    .split("\0");
  if (
    upstream.code !== 0 ||
    remote !== "origin" ||
    ref === "" ||
    !tracked.startsWith("refs/heads/") ||
    (await workspace(["check-ref-format", tracked])).code !== 0
  ) {
    return undefined;
  }
  const commit = await workspace([
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  if (commit.code !== 0) return undefined;
  return [
    `${CHECKPOINT_UPSTREAM_PREFIX}${tracked.slice("refs/".length)}`,
    commit.stdout.trim(),
  ];
}
