import { describe, expect, test } from "bun:test";
import { COPIED_TEXT_RUN, copiesMessage } from "./copied-text.ts";

const korean =
  "내일 오전 열 시에 운영 데이터베이스 마이그레이션을 시작하니까 그 전에 배포를 모두 끝내 주세요";
const japanese =
  "明日の午前十時から本番データベースの移行を始めるので、それまでにデプロイをすべて終わらせてください";

describe("copiesMessage", () => {
  test("a text holding 40 code points of a message in a row copies it", () => {
    expect(COPIED_TEXT_RUN).toBe(40);
    for (const message of [korean, japanese]) {
      const points = Array.from(message);
      const run = points.slice(3, 3 + COPIED_TEXT_RUN).join("");
      const short = points.slice(3, 3 + COPIED_TEXT_RUN - 1).join("");
      expect(copiesMessage(`누군가 "${run}"라고 했다`, [message])).toBe(true);
      expect(copiesMessage(`누군가 "${short}"라고 했다`, [message])).toBe(
        false,
      );
      // The run may be all there is of the text and of the message.
      expect(copiesMessage(run, [run])).toBe(true);
    }
    // Compared after NFC and white-space folding: a decomposed or re-spaced
    // copy is a copy.
    const decomposed = korean.normalize("NFD").replaceAll(" ", "  \n");
    expect(copiesMessage(decomposed, [korean])).toBe(true);
    // Against every message read, not only one.
    expect(copiesMessage(korean, ["other", japanese, korean])).toBe(true);
    expect(
      copiesMessage("누군가 내일 아침 DB 이전 전에 배포를 끝내 달라고 했다", [
        korean,
      ]),
    ).toBe(false);
  });

  test("a run held elsewhere as well was not copied of the message, and what is around it still is", () => {
    const run = Array.from(korean)
      .slice(3, 3 + COPIED_TEXT_RUN)
      .join("");
    expect(copiesMessage(run, [korean], [`${run} …`])).toBe(false);
    expect(copiesMessage(run, [korean], [run.slice(1)])).toBe(true);
    expect(copiesMessage(korean, [korean], [run])).toBe(true);
  });
});
