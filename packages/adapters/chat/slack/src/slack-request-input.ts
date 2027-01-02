import {
  askedFields,
  SLACK_INTERACTION_ACTIONS,
  shownCommand,
  spelledOut,
  type UserLocale,
  writesToAgent,
} from "@werft-ai/contracts";
import { button, escapeMrkdwn, plain } from "./slack-prompts.ts";

export const SLACK_REQUEST_INPUT_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      /** All of the input, as it was sent. */
      raw: string;
      /** What of the input does not decide what the call does. */
      rest: string;
      /** On a card that cut some of it; the button opens all of it. */
      cut: string;
      seeAll: string;
      /** In a window that cannot hold all of it either; the link follows. */
      tooLong: string;
      seeOnWeb: string;
      windowTitle: string;
    }
  >
> = {
  ko: {
    raw: "입력 원본",
    rest: "나머지 입력",
    cut: "내용이 길어 일부만 보입니다.",
    seeAll: "전체 보기",
    tooLong: "내용이 길어 여기에는 다 들어가지 않습니다.",
    seeOnWeb: "웹에서 전체 보기",
    windowTitle: "요청 전체 보기",
  },
  en: {
    raw: "Raw input",
    rest: "Rest of the input",
    cut: "This is long, so only part of it is shown.",
    seeAll: "See all",
    tooLong: "This is too long to show in full here.",
    seeOnWeb: "See all of it on the web",
    windowTitle: "Full request",
  },
  ja: {
    raw: "入力の原文",
    rest: "残りの入力",
    cut: "内容が長いため、一部だけを表示しています。",
    seeAll: "すべて表示",
    tooLong: "内容が長いため、ここにはすべて表示できません。",
    seeOnWeb: "Webですべて表示",
    windowTitle: "リクエストの全文",
  },
};

/** The characters of a request's input one block shows. */
const BLOCK_TEXT_MAX = 2500;
/** The blocks of an agent's text a card folds. */
const FOLDED_BLOCKS_MAX = 10;
/**
 * What a window holds of an input. Slack takes a view of 100 blocks and
 * 250 KB; the words and buttons around the input are in it too.
 */
const WINDOW_BLOCKS_MAX = 80;
const WINDOW_BYTES_MAX = 200_000;

type Run = {
  type: "text";
  text: string;
  style?: { bold?: true; code?: true };
};
type Room = { blocks: number; bytes: number };

const text = (value: string, style?: Run["style"]): Run => ({
  type: "text",
  text: value,
  ...(style === undefined ? {} : { style }),
});

/**
 * The runs over as many blocks as there is room for, which they use up. Where
 * it runs out they end in "…".
 */
function filled(runs: readonly Run[], room: Room) {
  const blocks: Run[][] = [];
  let left = 0;
  for (const run of runs) {
    let chars = [...run.text];
    while (chars.length > 0) {
      const fits = left === 0 ? BLOCK_TEXT_MAX : left;
      const taken = chars.slice(0, fits);
      const part = { ...run, text: taken.join("") };
      room.bytes -= Buffer.byteLength(JSON.stringify(part));
      if (left === 0) room.blocks -= 1;
      if (room.bytes < 0 || room.blocks < 0) {
        return { blocks: marked(blocks), cut: true };
      }
      if (left === 0) blocks.push([]);
      blocks.at(-1)?.push(part);
      left = fits - taken.length;
      chars = chars.slice(fits);
    }
  }
  return { blocks, cut: false };
}

/** The mark of a cut in place of the last character. */
function marked(blocks: Run[][]): Run[][] {
  const last = blocks.at(-1)?.at(-1);
  if (last !== undefined) {
    last.text = `${[...last.text].slice(0, -1).join("")}…`;
  }
  return blocks;
}

const richText = (type: string) => (elements: Run[]) => ({
  type: "rich_text",
  elements: [{ type, elements }],
});
const preformatted = richText("rich_text_preformatted");
const section = richText("rich_text_section");
export const preformattedText = (value: string) => preformatted([text(value)]);

/** Folded by default: what a person may open, never what they decide on. */
const folded = (title: string, blocks: readonly unknown[]) => ({
  type: "container",
  is_collapsible: true,
  default_collapsed: true,
  title: plain(title, 150),
  child_blocks: blocks,
});

/**
 * An input as a person reads it: an object's fields one by one, a
 * string field's own line breaks kept rather than shown as `\n`. An input
 * with nothing to list (`{}`, `""`, `null`) shows as JSON, so the card says
 * the input was empty; null only when there is no JSON form at all.
 */
function written(input: unknown): string | null {
  if (input === undefined) return null;
  let said: string;
  try {
    if (input === null) {
      said = "null";
    } else if (typeof input === "string") {
      said = input;
    } else if (typeof input === "object" && !Array.isArray(input)) {
      said = Object.entries(input)
        .map(([key, value]) => {
          if (typeof value !== "string") {
            return `${key}: ${JSON.stringify(value, null, 2) ?? String(value)}`;
          }
          return value.includes("\n")
            ? `${key}:\n${value}`
            : `${key}: ${value}`;
        })
        .join("\n");
    } else {
      said = JSON.stringify(input, null, 2) ?? "";
    }
    if (said === "") said = JSON.stringify(input) ?? "";
  } catch {
    return null;
  }
  return said === "" ? null : spelledOut(said);
}

/**
 * A request's input on its card, or `inWindow`, where nothing folds and a
 * command is read in the input itself. What the person decides on comes
 * `first`, each value on a line; the `rest` goes under what else the card says.
 * `target` is what the card's first line names already.
 */
export function slackRequestInput(
  { tool, input }: { tool: string; input: unknown },
  on: { target: string | null; inWindow: boolean; locale: UserLocale },
): {
  command: boolean;
  first: unknown[];
  rest: unknown[];
  /** Some of it is not shown. */
  cut: boolean;
} {
  const copy = SLACK_REQUEST_INPUT_MESSAGES[on.locale];
  const window = { blocks: WINDOW_BLOCKS_MAX, bytes: WINDOW_BYTES_MAX };
  const roomOf = (blocks: number) =>
    on.inWindow ? window : { blocks, bytes: WINDOW_BYTES_MAX };
  const command = on.inWindow ? null : shownCommand(tool, input);
  const fields = askedFields(tool, input, on.target);
  const first = filled(
    command === null
      ? (fields?.decides ?? []).flatMap(([name, value], index) => [
          text(`${index === 0 ? "" : "\n"}${spelledOut(name)}`, { bold: true }),
          text(" "),
          text(value, { code: true }),
        ])
      : [text(command.trim())],
    roomOf(1),
  );
  const said = written(fields === null ? input : fields.rest);
  const rest = filled(
    said === null ? [] : [text(said)],
    roomOf(writesToAgent(tool) ? FOLDED_BLOCKS_MAX : 1),
  );
  const title = fields === null ? copy.raw : copy.rest;
  const texts = rest.blocks.map(preformatted);
  return {
    command: command !== null,
    first: first.blocks.map(command === null ? section : preformatted),
    rest:
      texts.length === 0
        ? []
        : on.inWindow
          ? [{ type: "context", elements: [plain(title)] }, ...texts]
          : [folded(title, texts)],
    cut: first.cut || rest.cut,
  };
}

/** The input over a card's blocks as it will be sent; null where not all of it shows. */
function wholeIn(
  input: unknown,
  kept: (value: string) => string,
): Run[][] | null {
  const said = written(input) ?? "";
  const { blocks, cut } = filled([text(said)], {
    blocks: FOLDED_BLOCKS_MAX,
    bytes: Number.POSITIVE_INFINITY,
  });
  return !cut &&
    blocks.length > 0 &&
    [said, ...blocks.flat().map((run) => run.text)].every(
      (value) => kept(value) === value,
    )
    ? blocks
    : null;
}

/** Whether an agent's text is read whole on its card, as it will be sent. */
export const readsWhole = (
  input: unknown,
  kept: (value: string) => string,
): boolean => wholeIn(input, kept) !== null;

/**
 * An input lying open whole, as JSON, so no text in it reads as a field of
 * its own; null where not all of it shows.
 */
export const openInput = (
  input: unknown,
  kept: (value: string) => string,
): unknown[] | null =>
  wholeIn(JSON.stringify(input, null, 2), kept)?.map(preformatted) ?? null;

/**
 * Right over the buttons, that some of the input is not shown: on a card with
 * the button that opens all of it, in the window it opens with the web page.
 */
export function slackInputCut(on: {
  inWindow: boolean;
  link: string | null;
  locale: UserLocale;
  value: string;
}): unknown {
  const copy = SLACK_REQUEST_INPUT_MESSAGES[on.locale];
  if (!on.inWindow) {
    return {
      type: "section",
      text: plain(copy.cut),
      accessory: button(
        copy.seeAll,
        SLACK_INTERACTION_ACTIONS.permissionSeeAll,
        on.value,
      ),
    };
  }
  const web =
    on.link === null ? "" : ` <${on.link}|${escapeMrkdwn(copy.seeOnWeb)}>`;
  return {
    type: "section",
    text: { type: "mrkdwn", text: `${escapeMrkdwn(copy.tooLong)}${web}` },
  };
}
