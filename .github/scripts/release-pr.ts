/**
 * The release pull request: one commit on main that collects the changelog
 * fragments and the upgrade notes into the next version. release-pr.yml keeps
 * it, and its merge starts the release (images.yml release-detect), which goes
 * out once a person has written in its text what they confirmed.
 *
 *   bun .github/scripts/release-pr.ts refresh [<sizes dir>]
 *       makes the commit on this checkout of main, pushes it to release/next
 *       and opens or updates its pull request. env: GH_REPO, GH_TOKEN.
 *       <sizes dir> holds what bundle-size.ts printed for the release before
 *       (previous.txt) and for main (main.txt).
 *   bun .github/scripts/release-pr.ts prepare
 *       only changes this checkout's files, to look at
 *   bun .github/scripts/release-pr.ts check <merge commit>
 *       for the pull request's CI, on the merge's first parent and with its
 *       scripts: the merge holds exactly what `prepare` makes here, and
 *       PR_BODY's number and ticks allow the merge
 *   bun .github/scripts/release-pr.ts candidate <published dir> <chart dir>
 *       prints, for the run's summary, what GITHUB_SHA would release and what
 *       to write in the merged pull request once it is confirmed
 *   bun .github/scripts/release-pr.ts confirmed vX.Y.Z <published dir> <chart dir>
 *       fails unless the merged pull request of that version says that this
 *       GITHUB_SHA and exactly these images and this chart were confirmed.
 *       Writes them to GITHUB_OUTPUT as `candidate`.
 *   bun .github/scripts/release-pr.ts previous
 *       prints the newest release
 *   bun .github/scripts/release-pr.ts notes vX.Y.Z
 *       prints that version's text for its GitHub Release
 *
 * `refresh`, `prepare`, `check` and `confirmed` ask GitHub (GH_REPO, GH_TOKEN).
 * It imports no package, so the job that may push installs none.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NOTES_DIR,
  pagesWithNotes,
  readNotes,
} from "../../apps/docs/src/lib/upgrade-notes.ts";
import {
  must,
  newestPublished,
  newestRelease,
  otherTags,
} from "../../scripts/lib/newest-release.ts";
import {
  FRAGMENT_DIR,
  fragmentNames,
  joinSections,
  parseSections,
  type Sections,
  sectionLines,
  TO_DO,
  versionSection,
  withVersion,
} from "./changelog-release.ts";

const BRANCH = "release/next";
/**
 * A branch on each commit a release still running may tag. GitHub refuses a
 * GITHUB_TOKEN a tag on a commit whose workflow files no branch has as they
 * are there, which is so once main changes one. No tag or other ref will do.
 */
const CANDIDATE = "release/candidate-";
const ACCEPTED_DIR = "scripts/lib/worker-protocol-accepted";
const UPGRADE_GUIDE =
  "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/";

type Version = [number, number, number];
const parse = (version: string): Version | undefined => {
  const parts = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(
    version,
  );
  return parts === null
    ? undefined
    : [Number(parts[1]), Number(parts[2]), Number(parts[3])];
};
const known = (version: string): Version => {
  const parts = parse(version);
  if (parts === undefined) throw new Error(`${version} is not vX.Y.Z`);
  return parts;
};
function isHigher(a: Version, b: Version): boolean {
  const at = a.findIndex((part, i) => part !== b[i]);
  return at !== -1 && (a[at] ?? 0) > (b[at] ?? 0);
}

/**
 * The number the changes ask for: the middle one when an operator has to act
 * or something no longer fits, the last one otherwise. The first number is
 * never raised here. `unreleased` is a number CHANGELOG.md already gave to a
 * release that was refused.
 */
export function nextVersion(
  previous: string,
  toDo: boolean,
  unreleased?: string,
): string {
  const [major, minor, patch] = known(previous);
  const next: Version = toDo
    ? [major, minor + 1, 0]
    : [major, minor, patch + 1];
  return unreleased !== undefined && isHigher(known(unreleased), next)
    ? unreleased
    : `v${next.join(".")}`;
}

const CHOICE = ["<!-- 번호 고르기 -->", "<!-- 번호 고르기 끝 -->"] as const;
const BEFORE_MERGE = [
  "<!-- 병합 전 확인 -->",
  "<!-- 병합 전 확인 끝 -->",
] as const;
const BEFORE_TAG = [
  "<!-- 태그 전 확인 -->",
  "<!-- 태그 전 확인 끝 -->",
] as const;
const AUTOMATIC = "자동";
const COMPLETE = "이 판에 함께 나가야 할 것이 모두 main에 있다";
const TESTED = "태그 전 확인 묶음을 통과했다";
const DEMO = "데모에서 확인했다";
/** Ticked instead of `DEMO`, with every field under it filled. */
const NO_DEMO = "데모에서 확인하지 못했다";
const LINK_FIELD = "대신 본 것(링크)";
const NO_DEMO_FIELDS = ["까닭", LINK_FIELD, "못 본 것"];
const BEFORE_TAG_LINES = [
  `- [ ] ${TESTED}:`,
  `- [ ] ${DEMO}:`,
  `- [ ] ${NO_DEMO}(데모를 볼 수 없을 때만 씁니다):`,
  ...NO_DEMO_FIELDS.map((name) => `  - ${name}:`),
].join("\n");

/** The text a person writes between two markers of the body. */
function between(
  body: string,
  [open, close]: readonly [string, string],
): string | undefined {
  const text = body.replaceAll("\r\n", "\n");
  const start = text.indexOf(open);
  const end = text.indexOf(close, start);
  return start === -1 || end === -1
    ? undefined
    : text.slice(start + open.length, end).trim();
}

/** The number and the reason a person wrote in the body, "" for none. */
export function readChoice(body: string): { version: string; reason: string } {
  const text = between(body, CHOICE) ?? "";
  const field = (name: string) =>
    new RegExp(`^${name}:(.*)$`, "m").exec(text)?.[1]?.trim() ?? "";
  const version = field("번호");
  return {
    version: version === AUTOMATIC ? "" : version,
    reason: field("까닭"),
  };
}

/**
 * The number to release. A person may raise the one the changes ask for, with
 * a reason, and never lower it. `refused` says why a choice is not taken.
 */
export function decide(
  computed: string,
  choice: { version: string; reason: string },
): { version: string; refused?: string } {
  if (choice.version === "") return { version: computed };
  const chosen = parse(choice.version);
  const refuse = (why: string) => ({ version: computed, refused: why });
  if (chosen === undefined) {
    return refuse(`고른 번호는 \`v0.7.0\` 꼴이어야 합니다.`);
  }
  if (isHigher(known(computed), chosen)) {
    return refuse(
      `고른 번호 \`${choice.version}\`은 이 변경에 필요한 \`${computed}\`보다 낮습니다. 번호는 올릴 수만 있습니다.`,
    );
  }
  if (isHigher(chosen, known(computed)) && choice.reason === "") {
    return refuse("번호를 올리려면 까닭을 한 줄 적어야 합니다.");
  }
  return { version: choice.version };
}

const isTagged = (root: string, version: string): boolean =>
  must("git", ["ls-remote", "origin", `refs/tags/${version}`], root) !== "";

/** The accepted worker protocol differences the release `previous` has itself. */
function releasedDifferences(root: string, previous: string): string[] {
  // "<mode> blob <id>\t<path>"; an unchanged file keeps its id.
  const list = (commit: string) =>
    must("git", ["ls-tree", "-r", commit, `${ACCEPTED_DIR}/`], root)
      .split("\n")
      .filter(Boolean);
  const then = list(previous);
  return list("HEAD")
    .filter((line) => then.includes(line))
    .map((line) => line.split("\t")[1] ?? "");
}

export type Plan = {
  previous: string;
  computed: string;
  version: string;
  refused?: string;
  /** `version` already has a tag, which is no release: it cannot be released. */
  taken: boolean;
  /** The number a merged release lost to such a tag. */
  lost?: string;
  /** The v* tags passed over, and why. */
  others: string[];
  /** The kinds of each fragment, by its file's name. */
  fragments: { name: string; kinds: string[] }[];
  /**
   * The versions a release run tagged and nobody can install, after the newest
   * published one. Installations skip them, so this release has their entries.
   */
  unpublished: { name: string; kinds: string[] }[];
};

/**
 * Changes the files of `root`, a checkout of main, into the release's. Every
 * input is read before anything is written. `previous` is the newest release,
 * published or not.
 */
export function prepare(root: string, previous: string, body: string): Plan {
  const path = join(root, "CHANGELOG.md");
  const changelog = readFileSync(path, "utf8");
  const listed = [...changelog.matchAll(/^## (v\S+)$/gm)].map(([, v]) => v);
  const pending = listed.slice(0, listed.indexOf(previous));
  if (pending.length > 1) {
    throw new Error(
      `CHANGELOG.md lists more than one version after ${previous}: ${pending.join(", ")}`,
    );
  }
  const [unreleased] = pending;
  const published = newestPublished(root);
  const unpublished = listed
    .slice(listed.indexOf(previous), listed.indexOf(published))
    .map((name = "") => ({
      name,
      sections: versionSection(changelog, name).sections(),
    }));
  const fragments = fragmentNames(root).map((name) => ({
    name,
    sections: parseSections(
      readFileSync(join(root, FRAGMENT_DIR, name), "utf8"),
      `${FRAGMENT_DIR}/${name}`,
    ),
  }));
  const sections = joinSections([
    ...fragments.map((fragment) => fragment.sections),
    ...(unreleased === undefined
      ? []
      : [versionSection(changelog, unreleased).sections()]),
    ...unpublished.map((version) => version.sections),
  ]);
  const others = otherTags(root);
  let computed = nextVersion(
    previous,
    TO_DO.some((kind) => sections.has(kind)),
    unreleased,
  );
  // Main already lists this number, so keeping it could leave no pull request
  // to choose another one in.
  const lost =
    computed === unreleased && isTagged(root, computed) ? computed : undefined;
  while (lost !== undefined && isTagged(root, computed)) {
    computed = nextVersion(computed, false);
  }
  const decided = decide(computed, readChoice(body));
  const taken = isTagged(root, decided.version);
  const notes = readNotes(root);
  const pages = pagesWithNotes(root, notes, published);
  const released = releasedDifferences(root, previous);

  writeFileSync(
    path,
    withVersion(changelog, decided.version, sections, unreleased),
  );
  for (const [page, text] of pages) writeFileSync(join(root, page), text);
  for (const { name } of notes) {
    rmSync(join(root, NOTES_DIR, name), { recursive: true });
  }
  for (const { name } of fragments) rmSync(join(root, FRAGMENT_DIR, name));
  for (const file of released) rmSync(join(root, file));
  const kindsOf = (of: { name: string; sections: Sections }[]) =>
    of.map(({ name, sections: own }) => ({ name, kinds: [...own.keys()] }));
  return {
    previous,
    computed,
    ...decided,
    taken,
    ...(lost === undefined ? {} : { lost }),
    others,
    fragments: kindsOf(fragments),
    unpublished: kindsOf(unpublished),
  };
}

type Sizes = Map<string, { bytes: number; total: number }>;
/** What bundle-size.ts printed. */
export const readSizes = (text: string): Sizes =>
  new Map(
    [
      ...text.matchAll(/^bundle total (\S+): (\d+) bytes gzip, total (\d+)$/gm),
    ].map(([, entry = "", bytes, total]) => [
      entry,
      { bytes: Number(bytes), total: Number(total) },
    ]),
  );

function sizeTable(previous: string, before: Sizes, now: Sizes): string {
  if (now.size === 0) {
    return "크기를 재지 못했습니다. 이 PR의 검사가 한도를 다시 봅니다.";
  }
  const rows = [...now].map(([entry, { bytes, total }]) => {
    const old = before.get(entry);
    const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;
    const limit =
      old !== undefined && old.total !== total
        ? `${total} (**\`${previous}\`의 ${old.total}에서 바뀜**)`
        : `${total}`;
    const state = bytes > total ? " **한도를 넘음**" : "";
    return `| \`${entry}\` | ${old?.bytes ?? "없음"} | ${bytes}${state} | ${old === undefined ? "새 항목" : signed(bytes - old.bytes)} | ${limit} |`;
  });
  return [
    `| 항목 | \`${previous}\` | 지금 | 늘어난 양 | 한도 |`,
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "단위는 gzip 바이트입니다. 한도를 넘으면 이 PR의 검사가 실패합니다.",
  ].join("\n");
}

/** The pull request's text, with what people wrote in `old` kept. */
export function renderBody(
  plan: Plan,
  main: string,
  old: string,
  sizes: { before: Sizes; now: Sizes },
): string {
  const choice = readChoice(old);
  const why = [...plan.fragments, ...plan.unpublished].flatMap(
    ({ name, kinds }) =>
      kinds
        .filter((kind) => (TO_DO as readonly string[]).includes(kind))
        .map((kind) => `${kind}(${name.replace(/\.md$/, "")})`),
  );
  const reason =
    why.length > 0
      ? `${why.join(", ")}이 있어 가운데 숫자를 올립니다.`
      : "맞지 않는 변경이나 운영자가 꼭 할 일이 없으면 끝 숫자를 올립니다.";
  const notices = [
    ...(plan.refused === undefined
      ? []
      : [`**고른 번호를 쓰지 않았습니다.** ${plan.refused}`]),
    ...(plan.taken
      ? [
          `**번호를 올려야 합니다.** \`${plan.version}\` 태그가 이미 다른 commit에 있어 이 번호로는 낼 수 없습니다. "번호"에 더 높은 번호를, "까닭"에 한 줄을 적습니다.`,
        ]
      : []),
    ...(plan.lost === undefined
      ? []
      : [
          `**\`${plan.lost}\`은 건너뜁니다.** 그 번호로 병합했지만, 같은 이름의 태그가 이미 다른 commit에 있어 내지 못했습니다.`,
        ]),
    ...plan.unpublished.map(
      ({ name }) =>
        `**\`${name}\`은 공개되지 않았습니다.** 태그만 있고 공개된 GitHub Release가 없습니다. 그 판의 항목을 이 판에 함께 담고 번호에도 셌습니다. 그 판을 이어서 내려면 그 Images run의 "Re-run failed jobs"를 누릅니다.`,
    ),
    ...(plan.others.length === 0
      ? []
      : [
          `**릴리스로 세지 않은 \`v*\` 태그가 있습니다.** 다음 번호와 호환 기준에 쓰지 않았습니다: ${plan.others.map((line) => `\`${line.split(":")[0]}\``).join(", ")}`,
        ]),
  ];
  return `이 PR을 병합한 commit이 \`${plan.version}\`의 후보입니다. 후보를 확인하고 승인하면 확인한 그대로 나갑니다. main이 바뀔 때마다 저절로 다시 맞춰지므로 파일을 직접 고치지 않습니다.

## 내는 법

1. 아래 "번호"와 "병합 전 확인"을 채웁니다.
2. **Enable auto-merge**를 누릅니다. 그때 검사가 시작되고, 모두 초록이면 병합됩니다. 검사가 시작되지 않으면 **Approve workflows to run**을 누릅니다. 누른 뒤 main에 새 조각이 들어와 PR이 바뀌었을 때도 같습니다.
3. 병합한 push의 Images run 요약에 후보의 이미지와 chart가 나옵니다. 그것으로 확인합니다. 그동안 main에는 계속 병합해도 됩니다.
4. 확인이 끝나면 병합된 이 PR의 "태그 전 확인"을 채우고, 그 run에서 \`release\`를 승인합니다. 고칠 것이 나오면 거절합니다.

## 번호

\`${plan.previous}\` 다음은 \`${plan.computed}\`입니다. ${reason}
${notices.map((notice) => `\n${notice}\n`).join("")}
더 올리려면 "번호"에 \`v0.7.0\`처럼 적고 "까닭"을 한 줄 적습니다. 내릴 수는 없습니다.

${CHOICE[0]}
번호: ${choice.version === "" ? AUTOMATIC : choice.version}
까닭: ${choice.reason}
${CHOICE[1]}

## 병합 전 확인

표시해야 검사가 통과합니다.

${BEFORE_MERGE[0]}
${between(old, BEFORE_MERGE) || `- [ ] ${COMPLETE}:`}
${BEFORE_MERGE[1]}

## 태그 전 확인

병합한 뒤에 채웁니다. 데모 줄 둘은 하나만 표시합니다. 표시한 줄의 끝에는 확인한 commit을, 맨 아래에는 확인한 이미지와 chart를 Images run의 요약에서 옮겨 적습니다. 그 run의 것과 다르면 승인해도 나가지 않습니다.

데모를 볼 수 없을 때만 "${NO_DEMO}"를 표시하고, 그 아래 세 칸을 같은 줄에 채웁니다.

${BEFORE_TAG[0]}
${between(old, BEFORE_TAG) || BEFORE_TAG_LINES}
${BEFORE_TAG[1]}

## 담은 것

main의 ${main}까지 담았습니다. 변경 기록 조각은 ${plan.fragments.length}개입니다.

${plan.fragments.map(({ name, kinds }) => `- ${name.replace(/\.md$/, "")}: ${kinds.join(", ")}`).join("\n")}

## 번들 크기

${sizeTable(plan.previous, sizes.before, sizes.now)}
`;
}

const linesOf = (body: string, markers: readonly [string, string]) =>
  between(body, markers)?.split("\n") ?? [];
// At the start only: a note after another line may name it.
const ticked = (lines: string[], what: string) =>
  lines.find((line) => new RegExp(`^- \\[x\\] ${what}`, "i").test(line));
const unconfirmed = (what: string) => `사람의 확인이 남았습니다: ${what}`;

/** Why the pull request's text does not allow the merge. */
function bodyProblems(plan: Plan, body: string): string[] {
  return [
    ...(plan.refused === undefined ? [] : [plan.refused]),
    ...(ticked(linesOf(body, BEFORE_MERGE), COMPLETE) === undefined
      ? [unconfirmed(COMPLETE)]
      : []),
  ];
}

/** What a run would release: a line for each image, and the chart's file. */
function candidateOf(publishedDir: string, chartDir: string): string[] {
  const images = readdirSync(publishedDir).map((name) => {
    const { image, digest } = JSON.parse(
      readFileSync(join(publishedDir, name), "utf8"),
    );
    return `${image}@${digest}`;
  });
  const charts = readdirSync(chartDir)
    .filter((name) => name.endsWith(".tgz"))
    .map((name) => {
      const file = readFileSync(join(chartDir, name));
      return `${name}@sha256:${createHash("sha256").update(file).digest("hex")}`;
    });
  return [...images, ...charts].sort();
}

/** Why the merged pull request's text does not allow the tag. */
export function tagProblems(
  body: string,
  commit: string,
  candidate: string[],
): string[] {
  const lines = linesOf(body, BEFORE_TAG);
  const noDemo = ticked(lines, NO_DEMO) !== undefined;
  const written = lines
    .map((line) => line.replace(/^[-\s`]+|[\s`]+$/g, ""))
    .filter((line) => line.includes("@sha256:"))
    .sort();
  const value = (name: string) =>
    lines
      .map((line) => line.trim())
      .find((line) => line.startsWith(`- ${name}:`))
      ?.slice(`- ${name}:`.length)
      .trim() ?? "";
  return [
    ...(noDemo && ticked(lines, DEMO) !== undefined
      ? [`"${DEMO}"와 "${NO_DEMO}" 가운데 하나만 표시합니다.`]
      : []),
    ...(noDemo
      ? NO_DEMO_FIELDS.filter((name) =>
          name === LINK_FIELD
            ? !/https?:\/\/[^\s/]/.test(value(name))
            : value(name) === "",
        ).map((name) => `"${NO_DEMO}" 아래 "${name}" 칸을 채웁니다.`)
      : []),
    ...[TESTED, noDemo ? NO_DEMO : DEMO].flatMap((what) => {
      const line = ticked(lines, what);
      if (line === undefined) return [unconfirmed(what)];
      const commits = line.match(/\b[0-9a-f]{40}\b/g) ?? [];
      return commits.length > 0 && commits.every((named) => named === commit)
        ? []
        : [`"${what}" 줄에 이 run의 commit ${commit}만 적어야 합니다.`];
    }),
    ...(written.join("\n") === candidate.join("\n")
      ? []
      : [
          `확인했다고 적은 이미지와 chart가 이 run의 것과 다릅니다. 이 run의 것: ${candidate.join(", ")}`,
        ]),
  ];
}

const NOTES_LIMIT = 100_000;

/**
 * A version's text for its GitHub Release, which takes 125,000 characters with
 * the generated list under it: what to do before the upgrade, then the rest.
 */
export function releaseNotes(
  changelog: string,
  version: string,
  limit = NOTES_LIMIT,
): string {
  const sections = versionSection(changelog, version).sections();
  const isToDo = (kind: string) => (TO_DO as readonly string[]).includes(kind);
  const lines = (wanted: boolean) =>
    sectionLines(
      new Map([...sections].filter(([kind]) => isToDo(kind) === wanted)),
    );
  const link = `https://github.com/JeongJaeSoon/werft/blob/${version}/CHANGELOG.md`;
  const top = ["## 올리기 전에 할 일", "", ...lines(true)];
  const guide = [`올리는 법은 [업그레이드 안내](${UPGRADE_GUIDE})에 있다.`, ""];
  const rest = [...sections.keys()].some((kind) => !isToDo(kind))
    ? ["## 바뀐 것", "", ...lines(false)]
    : [];
  const elsewhere = (what: string) => [
    `${what} 길어서 [CHANGELOG.md](${link})에 있다.`,
    "",
  ];
  const whole = [...top, ...guide, ...rest].join("\n");
  if (whole.length <= limit) return whole;
  const short = [...top, ...guide, ...elsewhere("나머지 항목은")].join("\n");
  if (short.length <= limit) return short;
  return [top[0], "", ...elsewhere("할 일이"), ...guide].join("\n");
}

const git = (...args: string[]) => must("git", args, process.cwd()).trim();

function check(root: string, merge: string, body: string): string[] {
  if (git("rev-parse", `${merge}^1`) !== git("rev-parse", "HEAD")) {
    throw new Error(`this checkout is not the main ${merge} was merged onto`);
  }
  const plan = prepare(root, newestRelease(root), body);
  releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), plan.version);
  git("add", "--all", "--", ".");
  const wrong = git("diff", "--cached", "--name-only", "--no-renames", merge);
  return [
    ...bodyProblems(plan, body),
    ...(wrong === ""
      ? []
      : [
          `릴리스 PR이 main에서 만든 것과 다릅니다(${wrong.replaceAll("\n", ", ")}). release-pr.yml을 main에서 손으로 돌리면 다시 맞춰집니다. 그 뒤 검사를 다시 시작합니다.`,
        ]),
  ];
}

type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  merged_at: string | null;
};
const titleOf = (version: string) => `chore(release): ${version}`;

function pulls(root: string, query: string): PullRequest[] {
  const repo = process.env.GH_REPO ?? "";
  const path = `repos/${repo}/pulls?${query}&base=main&head=${repo.split("/")[0]}:${BRANCH}`;
  return JSON.parse(must("gh", ["api", path], root));
}

/** Fails unless a person confirmed the candidate this commit would release. */
function confirmed(root: string, version: string, candidate: string[]): void {
  // A version refused before its tag has a merged pull request for each try.
  const pull = pulls(
    root,
    "state=closed&sort=updated&direction=desc&per_page=100",
  )
    .filter((one) => one.merged_at !== null && one.title === titleOf(version))
    .sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at)))[0];
  if (pull === undefined) {
    throw new Error(`no merged release pull request of ${version}`);
  }
  const commit = process.env.GITHUB_SHA ?? "";
  const problems = tagProblems(pull.body ?? "", commit, candidate);
  if (problems.length > 0) {
    throw new Error(
      [
        ...problems,
        `병합된 릴리스 PR #${pull.number}의 "태그 전 확인"을 고친 뒤 이 run의 "Re-run failed jobs"를 누르고 다시 승인합니다.`,
      ].join("\n::error::"),
    );
  }
  appendFileSync(
    process.env.GITHUB_OUTPUT ?? "/dev/null",
    `candidate<<END\n${candidate.join("\n")}\nEND\n`,
  );
  console.log(`#${pull.number} confirms ${version} of ${commit}`);
}

const candidateSummary = (candidate: string[]): string =>
  `## 확인할 후보

commit \`${process.env.GITHUB_SHA}\`의 이미지와 chart입니다. 아직 태그는 없고, 승인하면 이것이 그대로 나갑니다. chart는 \`gh run download ${process.env.GITHUB_RUN_ID} -n chart-release\`로 받습니다.

확인이 끝나면 병합된 릴리스 PR의 "태그 전 확인"에 위 commit과 아래 줄을 적은 뒤 이 run을 승인합니다.

\`\`\`text
${candidate.join("\n")}
\`\`\``;

function refresh(root: string, sizesDir: string | undefined): void {
  const repo = process.env.GH_REPO;
  if (!repo) throw new Error("GH_REPO is not set");
  const api = (...args: string[]) => must("gh", ["api", ...args], root);
  const main = git("rev-parse", "HEAD");
  // A version CHANGELOG.md lists and nobody can install is one whose release
  // still runs, or stopped. Only then may its entries go into the next one.
  const top = /^## (v\S+)$/m.exec(
    readFileSync(join(root, "CHANGELOG.md"), "utf8"),
  )?.[1];
  const published = newestPublished(root);
  if (top === published) {
    const left = git("ls-remote", "origin", `refs/heads/${CANDIDATE}*`);
    for (const [ref] of left.matchAll(/refs\S+/g)) {
      git("push", "--quiet", "origin", "--delete", ref);
    }
  }
  const previous = newestRelease(root);
  if (git("rev-parse", `${previous}^{commit}`) === main) {
    console.log(`main is ${previous}; nothing to release`);
    return;
  }
  if (top !== published) {
    // Asked by commit: a run may wait days for its approval, longer than a
    // list of the newest runs holds it. By each commit, since the last one may
    // only have corrected an older section.
    const range = `${published}..HEAD`;
    const commits = git("log", "--format=%H", range, "--", "CHANGELOG.md");
    const running = [
      ...commits.split("\n").map((commit) => `head_sha=${commit}`),
      "event=workflow_dispatch",
    ].flatMap((query) =>
      api(
        `repos/${repo}/actions/workflows/images.yml/runs?branch=main&per_page=100&${query}`,
        "--jq",
        `.workflow_runs[] | select(.status != "completed") | "\\(.head_sha) \\(.html_url)"`,
      )
        .split("\n")
        .filter(Boolean),
    );
    if (running.length > 0) {
      console.log(`the release of ${top} still runs: ${running.join(", ")}`);
      for (const commit of running.map((run) => run.slice(0, 40))) {
        const branch = `${CANDIDATE}${commit.slice(0, 12)}`;
        git("push", "--quiet", "origin", `${commit}:refs/heads/${branch}`);
      }
      return;
    }
  }

  const [open] = pulls(root, "state=open");
  const body = open?.body ?? "";
  const plan = prepare(root, previous, body);
  for (const line of plan.others) {
    console.log(`::warning::not counted as a release: ${line}`);
  }
  git("add", "--all", "--", ".");
  if (git("diff", "--cached", "--name-only") === "") {
    console.log(
      `nothing to collect for ${plan.version}; a manual Images run on main retries it`,
    );
    return;
  }
  const title = titleOf(plan.version);
  git(
    ...["-c", "user.name=github-actions[bot]"],
    ...[
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    ],
    ...["commit", "--quiet", "-m", title],
  );
  // A push drops the checks of the head before it, so only for new content, or
  // for a branch that is not one commit on a commit of main.
  const files = git("diff", "--name-only", "--no-renames", "HEAD^", "HEAD");
  const pushed = git("ls-remote", "origin", `refs/heads/${BRANCH}`);
  let same = false;
  if (pushed !== "") {
    git("fetch", "--quiet", "--no-tags", "origin", BRANCH);
    // Each commit main lacks, with its parents: one line of two ids.
    const own = git("rev-list", "--parents", "FETCH_HEAD", `^${main}`);
    same =
      own.split(/\s+/).length === 2 &&
      git("log", "-1", "--format=%B", "FETCH_HEAD") === title &&
      git(
        "diff",
        "--name-only",
        "--no-renames",
        "FETCH_HEAD^",
        "FETCH_HEAD",
      ) === files &&
      git("diff", "HEAD", "FETCH_HEAD", "--", ...files.split("\n")) === "";
  }
  if (!same) {
    git("push", "--quiet", "--force", "origin", `HEAD:refs/heads/${BRANCH}`);
  }

  const sizes = (name: string) =>
    readSizes(
      sizesDir !== undefined && existsSync(join(sizesDir, name))
        ? readFileSync(join(sizesDir, name), "utf8")
        : "",
    );
  const text = renderBody(plan, main, body, {
    before: sizes("previous.txt"),
    now: sizes("main.txt"),
  });
  const bodyFile = join(mkdtempSync(join(tmpdir(), "release-pr-")), "body.md");
  writeFileSync(bodyFile, text);
  const fields = ["-f", `title=${title}`, "-F", `body=@${bodyFile}`];
  if (open !== undefined) {
    const path = `repos/${repo}/pulls/${open.number}`;
    const live = JSON.parse(api(path)) as PullRequest;
    if ((live.body ?? "") !== body) {
      console.log(
        "the text was edited meanwhile; the run of that edit goes on",
      );
      return;
    }
    api("-X", "PATCH", path, ...fields);
    console.log(`#${open.number} is ${plan.version} of ${main}`);
    return;
  }
  try {
    api(
      ...["-X", "POST", `repos/${repo}/pulls`, "-f", `head=${BRANCH}`],
      ...["-f", "base=main", ...fields],
    );
  } catch (error) {
    if (!/not permitted to create/.test(String(error))) throw error;
    throw new Error(
      `Settings > Actions > General의 "Allow GitHub Actions to create and approve pull requests"가 꺼져 ${plan.version} 릴리스 PR을 열지 못했습니다. 켜고 다시 돌리거나 https://github.com/${repo}/compare/main...${BRANCH}?expand=1 에서 손으로 엽니다.`,
    );
  }
  console.log(`opened the pull request of ${plan.version}`);
}

if (import.meta.main) {
  const [command, argument, ...dirs] = process.argv.slice(2);
  const root = process.cwd();
  const body = process.env.PR_BODY ?? "";
  try {
    switch (command) {
      case "refresh":
        refresh(root, argument);
        break;
      case "prepare": {
        const plan = prepare(root, newestRelease(root), body);
        console.log(JSON.stringify(plan, null, 2));
        break;
      }
      case "check": {
        const problems = check(root, argument ?? "", body);
        if (problems.length > 0) throw new Error(problems.join("\n::error::"));
        console.log("the release pull request is what main makes");
        break;
      }
      case "candidate":
        console.log(
          candidateSummary(candidateOf(argument ?? "", dirs[0] ?? "")),
        );
        break;
      case "confirmed":
        confirmed(
          root,
          argument ?? "",
          candidateOf(dirs[0] ?? "", dirs[1] ?? ""),
        );
        break;
      case "previous":
        console.log(newestRelease(root));
        break;
      case "notes":
        console.log(
          releaseNotes(
            readFileSync(join(root, "CHANGELOG.md"), "utf8"),
            argument ?? "",
          ),
        );
        break;
      default:
        console.error(
          "usage: release-pr.ts refresh [<sizes dir>] | prepare | check <merge commit> | candidate <published dir> <chart dir> | confirmed vX.Y.Z <published dir> <chart dir> | previous | notes vX.Y.Z",
        );
        process.exit(2);
    }
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  }
}
