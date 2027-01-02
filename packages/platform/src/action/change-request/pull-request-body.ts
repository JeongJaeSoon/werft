import {
  DEFAULT_USER_LOCALE,
  hasStructuredFields,
  type PullRequestBodySource,
  type PullRequestTemplateRecord,
  type RelatedIssue,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "../../catalog/index.ts";
import { sessionUrlOf } from "../../sessions/index.ts";
import type {
  PullRequestWritable,
  RepositoryReadable,
} from "../ports/capabilities.ts";
import { repoRefOf } from "../ports/forge.ts";
import type { PullRequestSource } from "../ports/pull-requests.ts";
import type { SessionAttributionStore } from "../ports/session-attribution.ts";
import {
  createAgentLineOf,
  withAgentLine,
  withoutAgentLine,
} from "./agent-line.ts";
import { sectionsEndSurely, withSections } from "./pull-request-sections.ts";
import {
  closeOpenBlocks,
  pullRequestTail,
  surfaceOfChannel,
  type TailRequester,
  textAboveTail,
  withoutPullRequestTail,
  withPullRequestTail,
} from "./pull-request-tail.ts";
import {
  fillTemplate,
  type PreparedTemplate,
  readRepositoryTemplate,
  SECTION_NAMES,
  type SectionBlocks,
  type SectionName,
  templateRecord,
} from "./pull-request-template.ts";
import {
  cleanBodies,
  cleanBody,
  cut,
  lineRedactor,
  stripEngineSignatures,
} from "./pull-request-text.ts";

/** The fields the agent gives, before the platform lays them out. */
export type PullRequestFields = {
  summary?: string | undefined;
  changes?: readonly string[] | undefined;
  rationale?: string | undefined;
  testing?: string | undefined;
  notes?: string | undefined;
  related?: readonly RelatedIssue[] | undefined;
};

const HEADINGS: Record<UserLocale, Record<SectionName, string>> = {
  ko: {
    summary: "요약",
    changes: "변경 사항",
    rationale: "배경",
    testing: "테스트",
    related: "관련 이슈",
    notes: "참고",
  },
  en: {
    summary: "Summary",
    changes: "Changes",
    rationale: "Background",
    testing: "Testing",
    related: "Related issues",
    notes: "Notes",
  },
  ja: {
    summary: "概要",
    changes: "変更点",
    rationale: "背景",
    testing: "テスト",
    related: "関連イシュー",
    notes: "備考",
  },
};

const OWN_HEADINGS: ReadonlyMap<string, SectionName> = new Map(
  Object.values(HEADINGS).flatMap((headings) =>
    SECTION_NAMES.map((name) => [headings[name], name] as const),
  ),
);

const OMITTED: Record<UserLocale, string> = {
  ko: "…(생략)",
  en: "…(omitted)",
  ja: "…(省略)",
};

// The order a body too long for the forge gives text up: the least central
// first.
const SHRINK_ORDER = [
  "notes",
  "testing",
  "rationale",
  "changes",
  "summary",
] as const;
type ShrinkField = (typeof SHRINK_ORDER)[number];

const MAX_RELATED_REPOSITORY_NAME = 140;

/**
 * The line a `related` item becomes, or null when the platform cannot name
 * it. Only the pull request's own repository's issue is closed; any other is
 * referenced. The reference is built here from validated parts, never from
 * agent text, so it is the one place a closing keyword or a cross-reference
 * is written on purpose.
 */
function relatedLine(
  item: RelatedIssue,
  repository: {
    id: string;
    repositories: Readonly<Record<string, { url: string }>>;
  },
): string | null {
  const own =
    item.repository_id === undefined || item.repository_id === repository.id;
  if (own) return `${item.closes ? "Closes" : "Refs"} #${item.number}`;
  const id = item.repository_id ?? "";
  const entry = Object.hasOwn(repository.repositories, id)
    ? repository.repositories[id]
    : undefined;
  const ref = entry === undefined ? null : repoRefOf(entry.url);
  if (ref === null) return null;
  const name = `${ref.owner}/${ref.name}`;
  if (name.length > MAX_RELATED_REPOSITORY_NAME) return null;
  return `Refs ${name}#${item.number}`;
}

type Cleaned = {
  summary: string;
  changes: string[];
  rationale: string;
  testing: string;
  notes: string;
  related: string[];
};

function blocksOf(fields: Cleaned): SectionBlocks {
  const bullets = (items: readonly string[]) =>
    items.map((item) => `- ${item}`).join("\n");
  return {
    summary: fields.summary,
    changes: bullets(fields.changes),
    rationale: fields.rationale,
    testing: fields.testing,
    related: bullets(fields.related),
    notes: fields.notes,
  };
}

function assemble(
  fields: Cleaned,
  locale: UserLocale,
  template: PreparedTemplate | null,
): string {
  const headings = HEADINGS[locale];
  const blocks = blocksOf(fields);
  if (template !== null) return fillTemplate(template, blocks, headings);
  return SECTION_NAMES.filter((name) => (blocks[name] ?? "") !== "")
    .map((name) => `## ${headings[name]}\n${blocks[name]}`)
    .join("\n\n");
}

const ZWSP = "​";

/**
 * A change item as one bullet line. A zero-width space in front keeps the text
 * from starting a block inside the bullet (fence, rule, heading, quote, list,
 * checkbox, link definition, HTML), each of which would hide the text or take
 * in the next item or the tail. It is not whitespace to Markdown.
 */
function oneLine(item: string): string {
  const line = item.replace(/\s*\n\s*/g, " ");
  return line === "" ? "" : `${ZWSP}${line}`;
}

// Slack for the closing text a cut may add.
const CLOSING_ROOM = 16;

/**
 * What starts HTML in Markdown: a tag, a closing tag, a processing instruction,
 * a declaration, CDATA. An HTML block runs on past the next section and the
 * tail, and each kind ends differently, so fields carry none: a zero-width
 * space after the `<` leaves the text as it reads. (Comments are already
 * broken by the cleaning.)
 */
const HTML_START = new RegExp(`<(?=[A-Za-z/?]|!(?!${ZWSP}))`, "g");

/** Each text cleaned in order (a private key block carries over). */
function cleanAll(
  values: readonly string[],
  redact: (line: string) => string,
): string[] {
  return cleanBodies(
    values.map((value) =>
      // A lone CR also ends a line for Markdown.
      stripEngineSignatures(value.replace(/\r\n?/g, "\n")),
    ),
    Number.MAX_SAFE_INTEGER,
    redact,
  ).map((text) => fenceSafe(text.trim().replace(HTML_START, `<${ZWSP}`)));
}

const FENCE_RUN = /`{3,}|~{3,}/g;
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/;
const breakRun = (run: string) => [...run].join(ZWSP);

// A task item with no text, in a list, a quote or both, takes the next line
// into itself in the renderer.
const EMPTY_TASK =
  /^((?:[ \t>]|[-*+]\s|\d+[.)]\s)*(?:[-*+]|\d+[.)])\s+\[[ xX]\])\s*$/;

/**
 * A field's code fences, made safe whatever Markdown makes of the text around
 * them. A fence is kept only as a pair, on a line of its own after a blank line
 * (one is added), at the left edge: an opening with no closing line is text, so
 * no closing fence is ever added that a renderer could read as the opening of a
 * new block. The closing is the first line a renderer would take as one. Every
 * other run of three or more backticks or tildes is broken with zero-width
 * spaces, so a fence in a list item, a quote, a table or an indented block does
 * not exist.
 */
function fenceSafe(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  const plain = (line: string) =>
    line.replace(FENCE_RUN, breakRun).replace(EMPTY_TASK, `$1 ${ZWSP}`);
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const marks = open?.[1] ?? "";
    const info = open?.[2] ?? "";
    let close = -1;
    // A backtick fence's info string has no backtick: that line is inline code.
    if (open !== null && !(marks[0] === "`" && info.includes("`"))) {
      const closing = new RegExp(
        `^ {0,3}[${marks[0]}]{${marks.length},}[ \\t]*$`,
      );
      close = lines.findIndex(
        (candidate, i) => i > at && closing.test(candidate),
      );
    }
    if (close === -1) {
      out.push(plain(line));
      continue;
    }
    if (out.length > 0 && out.at(-1) !== "") out.push("");
    out.push(`${marks}${info.replace(FENCE_RUN, breakRun)}`);
    for (let i = at + 1; i < close; i += 1) out.push(lines[i] ?? "");
    out.push((lines[close] ?? "").trim());
    at = close;
  }
  return out.join("\n");
}

/**
 * `value` cut by at least `overflow` characters, closing included, or empty
 * when that cannot be done: a fence that closes with a run as long as its
 * opening would otherwise make a cut longer than what it cut.
 */
function shrunk(value: string, overflow: number, marker: string): string {
  const room = value.length - overflow - CLOSING_ROOM;
  if (room <= marker.length) return "";
  const next = closeOpenBlocks(cut(value, room, marker));
  return next.length <= value.length - overflow ? next : "";
}

/** Why a body on GitHub is not changed: see `PULL_REQUEST_REFUSAL_VALUES`. */
export type BodyRefusal = "body_part_unclear" | "body_full";

/**
 * The platform's default body for structured fields: a heading per field that
 * has content, in the workspace's language, then the tail. Every field goes
 * through the same cleaning as a legacy body. The length is judged on the
 * final string, tail included: while it is over `maxLength`, text is cut from
 * `notes`, `testing`, `rationale`, `changes` (last item first) and `summary`,
 * in that order, leaving a marker where it was cut.
 */
export function renderPullRequestBody(input: {
  fields: PullRequestFields;
  locale: UserLocale;
  tail: string;
  maxLength: number;
  redact: (line: string) => string;
  repository: {
    id: string;
    repositories: Readonly<Record<string, { url: string }>>;
  };
  template?: PreparedTemplate | null | undefined;
  /** The body to change: only the fields given are written in it anew. */
  onto?: string | undefined;
}): {
  body: string;
  relatedDropped: number;
  templateUsed: boolean;
  /** Why `body` is `onto` unchanged. */
  refusal?: BodyRefusal;
} {
  const { fields, locale, tail, maxLength, redact, onto } = input;
  const redactRow = lineRedactor(redact);
  let template: PreparedTemplate | null =
    input.template == null
      ? null
      : {
          rows: input.template.rows.map((row) => ({
            ...row,
            text: redactRow(row.text),
          })),
        };
  // The validation judged the comment boundaries on the text as read. A row
  // inside or at the edge of a comment that redaction rewrote may have lost
  // its `-->` (or its `<!--`), and a rewritten fence line may have lost its
  // marker, so a closing fence would open one: the checked structure no longer
  // holds.
  if (
    template !== null &&
    input.template != null &&
    input.template.rows.some(
      (row, at) =>
        row.text !== template?.rows[at]?.text &&
        (row.startsInComment ||
          FENCE_LINE.test(row.text) ||
          row.text.includes("<!--") ||
          row.text.includes("-->")),
    )
  ) {
    template = null;
  }
  const related: string[] = [];
  let relatedDropped = 0;
  for (const item of fields.related ?? []) {
    const line = relatedLine(item, input.repository);
    if (line === null) relatedDropped += 1;
    else if (!related.includes(line)) related.push(line);
  }
  // In the order they appear in the body.
  const changeCount = fields.changes?.length ?? 0;
  const texts = cleanAll(
    [
      fields.summary ?? "",
      ...(fields.changes ?? []),
      fields.rationale ?? "",
      fields.testing ?? "",
      fields.notes ?? "",
    ],
    redact,
  );
  // A text that leaves a fence or element open is closed, so what follows it
  // is not swallowed. An item of `changes` is one line: a fence in a bullet
  // would be read as the start of a block the tail then falls into.
  const block = (at: number) => closeOpenBlocks(texts[at] ?? "");
  const cleaned: Cleaned = {
    summary: block(0),
    changes: texts
      .slice(1, 1 + changeCount)
      .map((change) => oneLine(change))
      .filter((change) => change !== ""),
    rationale: block(1 + changeCount),
    testing: block(2 + changeCount),
    notes: block(3 + changeCount),
    related,
  };
  const marker = OMITTED[locale];
  const given = SECTION_NAMES.filter((name) => fields[name] !== undefined);
  const headings = { own: OWN_HEADINGS, template };
  const held = (refusal: BodyRefusal) => ({
    body: onto ?? "",
    relatedDropped,
    templateUsed: false,
    refusal,
  });
  if (
    onto !== undefined &&
    !sectionsEndSurely(textAboveTail(onto), given, headings)
  ) {
    return held("body_part_unclear");
  }
  const render = () => {
    if (onto === undefined) {
      return withPullRequestTail(assemble(cleaned, locale, template), tail);
    }
    const blocks = blocksOf(cleaned);
    return withPullRequestTail(onto, tail, (above) =>
      withSections(
        above,
        Object.fromEntries(given.map((name) => [name, blocks[name]])),
        HEADINGS[locale],
        headings,
      ),
    );
  };
  const filled = () => {
    const blocks = blocksOf(cleaned);
    return (
      given.filter((name) => blocks[name] !== "").length +
      cleaned.changes.length
    );
  };
  const asked = filled();
  let body = render();
  const shrinkable = (field: ShrinkField) =>
    field === "changes" ? cleaned.changes.length > 0 : cleaned[field] !== "";
  while (body.length > maxLength) {
    const field = SHRINK_ORDER.find(shrinkable);
    if (field === undefined) {
      if (onto !== undefined) return held("body_full");
      if (template !== null) {
        template = null;
        return renderPullRequestBody({ ...input, template: null });
      }
      // Only the platform's own lines are left over the limit.
      return {
        body: cut(body, maxLength, ""),
        relatedDropped,
        templateUsed: false,
      };
    }
    const overflow = body.length - maxLength;
    if (field === "changes") {
      const last = cleaned.changes.at(-1) ?? "";
      if (last.length - overflow > marker.length) {
        cleaned.changes[cleaned.changes.length - 1] = cut(
          last,
          last.length - overflow,
          marker,
        );
      } else {
        cleaned.changes.pop();
      }
    } else {
      cleaned[field] = shrunk(cleaned[field], overflow, marker);
    }
    // A part cut to nothing would not be in the body the call is answered for.
    if (onto !== undefined && filled() < asked) return held("body_full");
    body = render();
  }
  return { body, relatedDropped, templateUsed: template !== null };
}

/**
 * Text an agent read off a pull request and sends back without the first line
 * and the tail that came with it: new ones are added. Before the text is
 * cleaned, which breaks what they are known by.
 */
const unwrapped = (text: string | undefined) =>
  text === undefined
    ? undefined
    : withoutAgentLine(withoutPullRequestTail(text));

export type PullRequestBodyDeps = {
  catalog: SessionCatalog;
  /** Applied to each line of caller text before the forge sees it. */
  redact: (line: string) => string;
  /** Who the session's work is attributed to, for the body's tail. */
  attribution: SessionAttributionStore;
  consoleOrigin: string | null;
  /** The name its App is called by there; null where no call is read. */
  calledAs?(repositoryId: string): Promise<string | null>;
  logger: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
};

export type WrittenBody = {
  body: string;
  /** Why the body GitHub holds is not to be changed. */
  refusal?: BodyRefusal;
  source: PullRequestBodySource;
  template: PullRequestTemplateRecord | null;
};

export function createPullRequestBodyBuilder(deps: PullRequestBodyDeps) {
  const { catalog, redact, logger } = deps;
  const lineOf = createAgentLineOf(deps);

  async function requesterOf(
    sessionId: string,
    turnSequence: number | null,
  ): Promise<TailRequester | null> {
    const turn =
      turnSequence === null
        ? null
        : await deps.attribution.requesterOfTurn(sessionId, turnSequence);
    if (turn === null) return null;
    if (turn.caller) return { kind: "caller", ...turn.caller };
    if (turn.userId === null) return { kind: "none" };
    return {
      kind: "person",
      github: await deps.attribution.githubLinkOf(sessionId, turn.userId),
      surface: surfaceOfChannel(turn.channel),
    };
  }

  async function tailFor({
    sessionId,
    commit,
    turnSequence,
    repositoryId,
  }: PullRequestSource): Promise<string> {
    return pullRequestTail({
      sessionId,
      sessionUrl: sessionUrlOf(deps.consoleOrigin, sessionId),
      commit,
      record: await deps.attribution.attribution(sessionId),
      requester: await requesterOf(sessionId, turnSequence),
      calledAs: (await deps.calledAs?.(repositoryId)) ?? null,
    });
  }

  /**
   * Reads what the body needs and answers how it is written: a new one, or
   * with `onto` the body GitHub holds, changed in the fields given alone.
   */
  async function bodyFor(
    forge: RepositoryReadable & Pick<PullRequestWritable, "maxBodyLength">,
    source: Pick<PullRequestSource, "sessionId" | "repositoryId">,
    content: PullRequestFields & { body?: string | undefined },
    tail: string,
  ): Promise<(onto?: string) => WrittenBody> {
    const { repositoryId } = source;
    const line = await lineOf(source);
    if (!hasStructuredFields(content)) {
      const text = stripEngineSignatures(unwrapped(content.body) ?? "");
      const cleaned = cleanBody(text, forge.maxBodyLength - 2_000, redact);
      return () => ({
        template: null,
        body: withAgentLine(line, withPullRequestTail(cleaned, tail)),
        source: { kind: content.body === undefined ? "platform" : "agent" },
      });
    }
    const read = await readRepositoryTemplate(forge);
    if (read.kind === "skipped" && read.error !== undefined) {
      logger.warn("Pull request template not read", { error: read.error });
    }
    return (onto) => {
      // The line of the agent is put anew around what is under it.
      const under = onto === undefined ? undefined : withoutAgentLine(onto);
      const lined = under === onto && onto !== undefined ? "" : line;
      const rendered = renderPullRequestBody({
        onto: under,
        fields: {
          ...content,
          summary: unwrapped(content.summary),
          rationale: unwrapped(content.rationale),
          testing: unwrapped(content.testing),
          notes: unwrapped(content.notes),
        },
        locale: DEFAULT_USER_LOCALE,
        tail,
        maxLength: forge.maxBodyLength - withAgentLine(lined, " ").length,
        redact,
        repository: { id: repositoryId, repositories: catalog.repositories },
        template: read.kind === "found" ? read.template : null,
      });
      const record: PullRequestTemplateRecord =
        read.kind === "found" && !rendered.templateUsed
          ? { commit: read.commit, path: read.path, skipped: "too_large" }
          : templateRecord(read);
      return {
        body: withAgentLine(lined, rendered.body),
        ...(rendered.refusal === undefined
          ? {}
          : { refusal: rendered.refusal }),
        source: {
          kind: rendered.templateUsed ? "repository" : "platform",
          ...(record.path === undefined ? {} : { path: record.path }),
          ...(record.skipped === undefined ? {} : { skipped: record.skipped }),
          ...(rendered.relatedDropped === 0
            ? {}
            : { related_dropped: rendered.relatedDropped }),
        },
        template: record,
      };
    };
  }

  return { bodyFor, tailFor };
}
