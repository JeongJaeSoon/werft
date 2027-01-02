import { join } from "node:path";
import type {
  LineDefinition,
  LineForm,
  LineSaid,
} from "../packages/contracts/src/notices/line.ts";
import { lineText } from "../packages/contracts/src/notices/line.ts";
import {
  SLACK_LINES,
  type SlackNoticeName,
  slackNoticeShown,
} from "../packages/contracts/src/notices/slack-lines.ts";

// Every line Werft posts in Slack, read from the definitions:
// `bun scripts/slack-line-table.ts` writes the page again after one changed.

export const PAGE = join(
  import.meta.dir,
  "../docs/architecture/slack-notice-table.md",
);

const FORM: Record<LineForm, string> = {
  ask: "할 일",
  result: "결과",
  anchor: "첫 줄",
  answer: "한 사람의 답",
  letter: "DM",
  going: "기다림",
};
const TO = { everyone: "모두", one: "한 사람", dm: "DM" } as const;
const LATER = { result: "결과로 바뀜", gone: "내려감", stays: "남음" } as const;

type Words = LineSaid | { of: Readonly<Record<string, LineSaid>> };

const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("<", "&lt;").replaceAll("\n", "<br>");

function saidOf(said: LineSaid): string {
  const text = lineText(said).ko;
  return cell(said.link === undefined ? text : `${text}\n${said.link.ko}`);
}

function rowsOf(line: LineDefinition): string[] {
  const row = (name: string, text: string) => {
    const shown = slackNoticeShown(name as SlackNoticeName);
    return `| \`${name}\` | \`${line.on}\` | ${FORM[line.form]} | ${TO[shown.to]}${
      shown.everyone === null ? "" : ` (모두에게는 \`${shown.everyone}\`)`
    } | ${LATER[shown.later]} | ${text} |`;
  };
  if (line.form === "letter") {
    return Object.keys(line.says).map((name) =>
      row(name, `알림 \`${line.notice}\`의 글`),
    );
  }
  const all: Record<string, Words> = {
    ...line.says,
    ...("becomes" in line ? line.becomes : {}),
  };
  return Object.entries(all).map(([name, said]) =>
    row(
      name,
      "of" in said
        ? Object.entries(said.of)
            .map(([of, one]) => `\`${of}\`: ${saidOf(one)}`)
            .join("<br>")
        : saidOf(said),
    ),
  );
}

export const slackLinePage = (): string =>
  [
    "# Slack 안내의 표",
    "",
    "`bun scripts/slack-line-table.ts`가 [정의](../../packages/contracts/src/notices/slack-lines.ts)에서 만든다. 손으로 고치지 않는다. 정의와 다르면 `tests/slack-line-table.test.ts`가 실패한다. 규칙은 [Slack 안내](slack-notices.md)에 있다.",
    "",
    "| 이름 | 사건 | 종류 | 누가 보나 | 그 뒤 | 글 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...(Object.values(SLACK_LINES) as LineDefinition[]).flatMap(rowsOf),
    "",
  ].join("\n");

if (import.meta.main) await Bun.write(PAGE, slackLinePage());
