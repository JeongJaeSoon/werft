/**
 * The release pull request: one commit that collects the changelog fragments
 * and the upgrade notes into the next version. It stands on the newest commit
 * of main whose rehearsal passed, its base, and is itself what gets the tag:
 * what main got after the base stays out of the release. Merging the pull
 * request only brings the collected text to main and starts the release
 * (images.yml release-detect), which goes out once a person has written in the
 * text what they confirmed. release-pr.yml keeps the pull request.
 *
 *   bun .github/scripts/release-pr.ts refresh [<sizes dir>]
 *       makes the commit, pushes it to release/next and opens or updates its
 *       pull request, on a full checkout of main. <sizes dir> holds what
 *       bundle-size.ts printed for the release before (previous.txt) and for
 *       main (main.txt).
 *   bun .github/scripts/release-pr.ts prepare [vX.Y.Z <previous> <published>]
 *       only changes this checkout's files. With arguments it is that number,
 *       after that newest release and that newest published one.
 *   bun .github/scripts/release-pr.ts check <merge commit>
 *       for the pull request's CI, on the merge's first parent and with its
 *       scripts: the head is what its base makes, the merge is no more than
 *       both, and PR_BODY's number and ticks allow it
 *   bun .github/scripts/release-pr.ts made <commit>
 *       fails unless the release commit is, to the byte, what its one parent,
 *       a commit of main, makes there; prints that parent
 *   bun .github/scripts/release-pr.ts source vX.Y.Z
 *       finds the release commit of that version by its merged pull request,
 *       holds it to `made` and its text to this checkout's, and writes
 *       `commit=` and `base=` to GITHUB_OUTPUT
 *   bun .github/scripts/release-pr.ts candidate <commit> <published dir> <chart dir>
 *       prints, for the run's summary, what the release would be and what to
 *       write in the merged pull request once it is confirmed
 *   bun .github/scripts/release-pr.ts confirmed vX.Y.Z <commit> <published dir> <chart dir>
 *       fails unless the merged pull request of that version says that this
 *       commit and exactly these images and this chart were confirmed.
 *       Writes them to GITHUB_OUTPUT as `candidate`.
 *   bun .github/scripts/release-pr.ts docs
 *       for the control-host image: puts the upgrade notes into the pages of
 *       this checkout, as the release commit has them
 *   bun .github/scripts/release-pr.ts previous
 *       prints the newest release
 *   bun .github/scripts/release-pr.ts notes vX.Y.Z
 *       prints that version's text for its GitHub Release
 *
 * All but `candidate`, `previous` and `notes` ask GitHub (GH_REPO, GH_TOKEN).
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
const COMPLETE = "이 판에 함께 나가야 할 것이 모두 들어 있다";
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
 * published or not. `given` makes a number again that was decided before.
 */
export function prepare(
  root: string,
  previous: string,
  body: string,
  given?: { version: string; published: string },
): Plan {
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
  const published = given?.published ?? newestPublished(root);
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
  const others = given === undefined ? otherTags(root) : [];
  let computed = nextVersion(
    previous,
    TO_DO.some((kind) => sections.has(kind)),
    unreleased,
  );
  // Main already lists this number, so keeping it could leave no pull request
  // to choose another one in.
  const lost =
    given === undefined && computed === unreleased && isTagged(root, computed)
      ? computed
      : undefined;
  while (lost !== undefined && isTagged(root, computed)) {
    computed = nextVersion(computed, false);
  }
  const decided: ReturnType<typeof decide> =
    given === undefined
      ? decide(computed, readChoice(body))
      : { version: given.version };
  const taken = given === undefined && isTagged(root, decided.version);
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
  return `이 PR의 head commit이 \`${plan.version}\`의 후보입니다. main의 예행을 통과한 commit ${main} 위에 모은 글만 더한 것이고, 태그도 여기에 답니다. 그 뒤에 main에 들어온 것은 이 판에 없고 다음 판으로 갑니다. 새 commit이 예행을 통과할 때마다 저절로 다시 맞춰지므로 파일을 직접 고치지 않습니다.

## 내는 법

1. 아래 "번호"와 "병합 전 확인"을 채웁니다.
2. **Enable auto-merge**를 누릅니다. 그때 검사가 시작되고, 모두 초록이면 병합됩니다. 검사가 시작되지 않으면 **Approve workflows to run**을 누릅니다. 누른 뒤에는 PR이 새 commit으로 옮겨 가지 않습니다.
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
${[between(old, BEFORE_MERGE) ?? ""].find((text) => text.includes(COMPLETE)) ?? `- [ ] ${COMPLETE}:`}
${BEFORE_MERGE[1]}

## 태그 전 확인

병합한 뒤에 채웁니다. 데모 줄 둘은 하나만 표시합니다. 표시한 줄의 끝에는 후보의 commit을, 맨 아래에는 확인한 이미지와 chart를 Images run의 요약에서 옮겨 적습니다. 그 run의 것과 다르면 승인해도 나가지 않습니다.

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

const changelogOf = (commit: string) => git("show", `${commit}:CHANGELOG.md`);
const versionsOf = (changelog: string): string[] =>
  [...changelog.matchAll(/^## (v\S+)$/gm)].map(([, version = ""]) => version);
const sectionOf = (changelog: string, version: string): string => {
  const { start, end } = versionSection(changelog, version);
  return changelog.split("\n").slice(start, end).join("\n").trim();
};
/** The paths two trees or commits differ in, "" for none. */
const differing = (a: string, b: string) =>
  git("diff-tree", "-r", "--name-only", "--no-renames", a, b).replaceAll(
    "\n",
    ", ",
  );

/** The commit of main a release commit stands on. */
function baseOf(commit: string): string {
  const refs = ["+refs/heads/main:refs/remotes/origin/main", commit];
  git("fetch", "--quiet", "--no-tags", "origin", ...refs);
  const [, base = "", ...more] = git(
    ...["rev-list", "--parents", "-n", "1", commit],
  ).split(" ");
  const onMain =
    base !== "" &&
    more.length === 0 &&
    git("rev-list", "-n", "1", base, "^origin/main") === "";
  if (!onMain) throw new Error(`${commit} is not one commit on one of main`);
  return base;
}

/**
 * What release-pr.ts of `base` makes there, as a tree: the number its text in
 * `body` gives, or that `version` again.
 */
function makeOn(
  root: string,
  base: string,
  what: { body: string } | { version: string },
): { plan: Plan; tree: string } {
  const at = join(mkdtempSync(join(tmpdir(), "release-base-")), "main");
  must("git", ["worktree", "add", "--quiet", "--detach", at, base], root);
  try {
    const script = join(at, ".github/scripts/release-pr.ts");
    const [given, body] =
      "body" in what
        ? [[], what.body]
        : [[what.version, newestRelease(at), newestPublished(at)], ""];
    const plan = must(process.execPath, [script, "prepare", ...given], at, {
      PR_BODY: body,
    });
    must("git", ["add", "--all", "--", "."], at);
    const tree = must("git", ["write-tree"], at).trim();
    return { plan: JSON.parse(plan), tree };
  } finally {
    must("git", ["worktree", "remove", "--force", at], root);
  }
}

/** Fails unless `commit` is what its base makes. */
function made(root: string, commit: string): { base: string; version: string } {
  const base = baseOf(commit);
  const [version = ""] = versionsOf(changelogOf(commit));
  const wrong = differing(makeOn(root, base, { version }).tree, commit);
  if (wrong !== "") {
    throw new Error(`${commit} is not what ${base} makes of it (${wrong})`);
  }
  return { base, version };
}

const AGAIN =
  "release-pr.yml을 main에서 손으로 돌리면 다시 맞춰집니다. 그 뒤 검사를 다시 시작합니다.";

function check(root: string, merge: string, body: string): string[] {
  const main = git("rev-parse", "HEAD");
  const [, onto, commit = "", ...more] = git(
    ...["rev-list", "--parents", "-n", "1", merge],
  ).split(" ");
  if (onto !== main) {
    throw new Error(`this checkout is not the main ${merge} was merged onto`);
  }
  if (commit === "" || more.length > 0) {
    throw new Error(`${merge} merges no pull request`);
  }
  const base = baseOf(commit);
  const { plan, tree } = makeOn(root, base, { body });
  const text = changelogOf(tree);
  releaseNotes(text, plan.version);
  const wrong = differing(tree, commit);
  // The base has to hold the release pull request merged before this one.
  const later = versionsOf(changelogOf(main)).filter(
    (version) => !versionsOf(changelogOf(base)).includes(version),
  );
  const both = git("merge-tree", "--write-tree", main, commit).split("\n")[0];
  const added = differing(both ?? "", merge);
  return [
    ...bodyProblems(plan, body),
    ...(wrong === ""
      ? []
      : [`릴리스 PR이 main에서 만든 것과 다릅니다(${wrong}). ${AGAIN}`]),
    ...(later.length === 0
      ? []
      : [
          `릴리스 PR이 선 commit ${base}에 먼저 병합한 ${later.join(", ")}의 글이 없습니다. ${AGAIN}`,
        ]),
    ...(added === ""
      ? []
      : [`병합이 PR과 main에 없는 것을 더합니다(${added}).`]),
  ];
}

type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  merged_at: string | null;
  auto_merge: object | null;
  head: { sha: string };
};
const titleOf = (version: string) => `chore(release): ${version}`;

function pulls(root: string, query: string): PullRequest[] {
  const repo = process.env.GH_REPO ?? "";
  const path = `repos/${repo}/pulls?${query}&base=main&head=${repo.split("/")[0]}:${BRANCH}`;
  return JSON.parse(must("gh", ["api", path], root));
}

const output = (text: string) =>
  appendFileSync(process.env.GITHUB_OUTPUT || "/dev/null", `${text}\n`);

/** A version refused before its tag has a merged pull request for each try. */
const mergedPull = (root: string, version: string): PullRequest | undefined =>
  pulls(root, "state=closed&sort=updated&direction=desc&per_page=100")
    .filter((one) => one.merged_at !== null && one.title === titleOf(version))
    .sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at)))[0];
function pullOf(root: string, version: string): PullRequest {
  const pull = mergedPull(root, version);
  if (pull === undefined) {
    throw new Error(`no merged release pull request of ${version}`);
  }
  return pull;
}

/** Finds and proves the commit a version is released from. */
function source(root: string, version: string): void {
  const { number, head } = pullOf(root, version);
  const commit = head.sha;
  const { base, version: own } = made(root, commit);
  const here = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  if (
    own !== version ||
    sectionOf(here, version) !== sectionOf(changelogOf(commit), version)
  ) {
    throw new Error(
      `the section of ${version} in main's CHANGELOG.md is not the one #${number} merged`,
    );
  }
  output(`commit=${commit}\nbase=${base}`);
  console.log(`${version} is ${commit} of #${number}, made on ${base}`);
}

/** Fails unless a person confirmed the candidate. */
function confirmed(
  root: string,
  version: string,
  commit: string,
  candidate: string[],
): void {
  const pull = pullOf(root, version);
  const problems = tagProblems(pull.body ?? "", commit, candidate);
  if (problems.length > 0) {
    throw new Error(
      [
        ...problems,
        `병합된 릴리스 PR #${pull.number}의 "태그 전 확인"을 고친 뒤 이 run의 "Re-run failed jobs"를 누르고 다시 승인합니다.`,
      ].join("\n::error::"),
    );
  }
  output(`candidate<<END\n${candidate.join("\n")}\nEND`);
  console.log(`#${pull.number} confirms ${version} of ${commit}`);
}

const candidateSummary = (commit: string, candidate: string[]): string =>
  `## 확인할 후보

commit \`${commit}\`의 이미지와 chart입니다. main의 예행을 통과한 것 그대로이고, chart는 판 이름만 바꿨습니다. 아직 태그는 없고, 승인하면 이것이 그대로 나갑니다. chart는 \`gh run download ${process.env.GITHUB_RUN_ID} -n chart-release\`로 받습니다.

확인이 끝나면 병합된 릴리스 PR의 "태그 전 확인"에 위 commit과 아래 줄을 적은 뒤 이 run을 승인합니다.

\`\`\`text
${candidate.join("\n")}
\`\`\``;

/** Whether the history of `commit` has `older`. */
const holds = (commit: string, older: string) =>
  git("rev-list", "-n", "1", older, `^${commit}`) === "";

/** The base of the pull request's commit, unless main cannot take it any more. */
function baseToKeep(commit: string): string | undefined {
  try {
    const base = baseOf(commit);
    git("merge-tree", "--write-tree", "HEAD", commit);
    const changed = git("log", "-1", "--format=%H", "--", "CHANGELOG.md");
    return holds(base, changed) ? base : undefined;
  } catch (error) {
    console.log(`::warning::the pull request moves on: ${error}`);
    return undefined;
  }
}

function refresh(root: string, sizesDir: string | undefined): void {
  const repo = process.env.GH_REPO;
  if (!repo) throw new Error("GH_REPO is not set");
  const api = (...args: string[]) => must("gh", ["api", ...args], root);
  const lines = (text: string) => text.split("\n").filter(Boolean);
  const unfinished = (workflow: string, query: string) =>
    lines(
      api(
        `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=100${query}`,
        "--jq",
        `.workflow_runs[] | select(.status != "completed") | "\\(.head_sha) \\(.html_url)"`,
      ),
    );
  const hold = (commit: string) => {
    git("fetch", "--quiet", "--no-tags", "origin", commit);
    const branch = `${CANDIDATE}${commit.slice(0, 12)}`;
    git("push", "--quiet", "origin", `${commit}:refs/heads/${branch}`);
  };
  for (const run of unfinished("main-rehearsal.yml", "")) {
    hold(run.slice(0, 40));
  }

  const [top = ""] = versionsOf(
    readFileSync(join(root, "CHANGELOG.md"), "utf8"),
  );
  const published = newestPublished(root);
  const previous = newestRelease(root);
  // A version CHANGELOG.md lists and nobody can install is one whose release
  // still runs, or stopped. Only then may its entries go into the next one.
  if (top !== published) {
    // Asked by commit: a run may wait days for its approval, longer than a
    // list of the newest runs holds it. By each commit, since the last one may
    // only have corrected an older section.
    const range = `${published}..HEAD`;
    const commits = git("log", "--format=%H", range, "--", "CHANGELOG.md");
    const running = [
      ...commits.split("\n").map((commit) => `&head_sha=${commit}`),
      "&event=workflow_dispatch",
    ].flatMap((query) => unfinished("images.yml", query));
    if (running.length > 0) {
      console.log(`the release of ${top} still runs: ${running.join(", ")}`);
      const pull = mergedPull(root, top);
      if (pull !== undefined) hold(pull.head.sha);
      return;
    }
  }

  const [open] = pulls(root, "state=open");
  const body = open?.body ?? "";
  const passed = must(
    "bash",
    [join(import.meta.dirname, "main-rehearsal.sh"), "find"],
    root,
  ).slice(0, 40);
  // With auto-merge on, a person has decided for the commit there is.
  const base = (open?.auto_merge && baseToKeep(open.head.sha)) || passed;
  if (top === published) {
    const released = git("rev-parse", `${published}^{commit}`);
    const held = git("ls-remote", "origin", `refs/heads/${CANDIDATE}*`);
    for (const line of lines(held)) {
      const [commit = "", ref = ""] = line.split("\t");
      git("fetch", "--quiet", "--no-tags", "origin", commit);
      // The published one goes at once: whatever still follows it shows. One
      // newer than the base may still pass.
      const passedOver = base !== "" && commit !== base && !holds(commit, base);
      if (commit === released || passedOver) {
        git("push", "--quiet", "origin", "--delete", ref);
      }
    }
  }
  if (base === "") {
    console.log(`no commit of main has passed the rehearsal since ${top}`);
    return;
  }
  if (differing(previous, base) === "") {
    console.log(`${base} is ${previous}; nothing to release`);
    return;
  }
  // The docs in an image name the release published when it was built, and the
  // release commit the one published now.
  if (git("ls-tree", base, `${NOTES_DIR}/`) !== "") {
    const out = api(
      `repos/${repo}/releases/tags/${published}`,
      "--jq",
      ".published_at",
    ).trim();
    const built = git("log", "-1", "--format=%cI", base);
    if (!(Date.parse(built) > Date.parse(out))) {
      console.log(
        `${base} is older than the Release of ${published}, so the docs in its images say how to upgrade from the one before. Waiting for a newer commit to pass`,
      );
      return;
    }
  }

  const { plan, tree } = makeOn(root, base, { body });
  for (const line of plan.others) {
    console.log(`::warning::not counted as a release: ${line}`);
  }
  if (differing(base, tree) === "") {
    console.log(
      `nothing to collect for ${plan.version}; a manual Images run on main retries it as it was merged. To release a fix in it, add a changelog fragment for the fix`,
    );
    return;
  }
  const title = titleOf(plan.version);
  // A push drops the checks of the head before it, so only for another commit.
  const pushed = git("ls-remote", "origin", `refs/heads/${BRANCH}`);
  let same = false;
  if (pushed !== "") {
    git("fetch", "--quiet", "--no-tags", "origin", BRANCH);
    same =
      git("log", "-1", "--format=%P %T %B", "FETCH_HEAD") ===
      `${base} ${tree} ${title}`;
  }
  if (!same) {
    const name = "github-actions[bot]";
    const email = `41898282+${name}@users.noreply.github.com`;
    const commit = must(
      "git",
      ["commit-tree", tree, "-p", base, "-m", title],
      root,
      {
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
      },
    ).trim();
    const to = `${commit}:refs/heads/${BRANCH}`;
    git("push", "--quiet", "--force", "origin", to);
  }

  const sizes = (name: string) =>
    readSizes(
      sizesDir !== undefined && existsSync(join(sizesDir, name))
        ? readFileSync(join(sizesDir, name), "utf8")
        : "",
    );
  const text = renderBody(plan, base, body, {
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
    console.log(`#${open.number} is ${plan.version} on ${base}`);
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
        const [previous, published = ""] = dirs;
        const plan =
          argument === undefined || previous === undefined
            ? prepare(root, newestRelease(root), body)
            : prepare(root, previous, "", { version: argument, published });
        console.log(JSON.stringify(plan, null, 2));
        break;
      }
      case "made":
        console.log(made(root, argument ?? "").base);
        break;
      case "source":
        source(root, argument ?? "");
        break;
      case "docs": {
        const pages = pagesWithNotes(
          root,
          readNotes(root),
          newestPublished(root),
        );
        for (const [page, text] of pages) writeFileSync(join(root, page), text);
        rmSync(join(root, NOTES_DIR), { recursive: true, force: true });
        console.log(`put the upgrade notes into ${pages.size} page(s)`);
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
          candidateSummary(
            argument ?? "",
            candidateOf(dirs[0] ?? "", dirs[1] ?? ""),
          ),
        );
        break;
      case "confirmed":
        confirmed(
          root,
          argument ?? "",
          dirs[0] ?? "",
          candidateOf(dirs[1] ?? "", dirs[2] ?? ""),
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
          "usage: release-pr.ts refresh [<sizes dir>] | prepare [vX.Y.Z <previous> <published>] | check <merge commit> | made <commit> | source vX.Y.Z | candidate <commit> <published dir> <chart dir> | confirmed vX.Y.Z <commit> <published dir> <chart dir> | docs | previous | notes vX.Y.Z",
        );
        process.exit(2);
    }
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  }
}
