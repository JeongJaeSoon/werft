import { say } from "../definition.ts";
import { result, unknown } from "../line.ts";

const ASK_AGAIN = say(
  "다시 물어봐 주세요.",
  "Please ask me again.",
  "もう一度聞いてください。",
);

/** What became of an answer on its way to the thread. */
export const ANSWER_LINES = {
  "answer.withheld": result({
    on: "turn.withheld",
    sign: "not_done",
    to: "thread",
    emptied: "notPosted",
    says: {
      "answer.withheld": {
        of: {
          unconfirmed: {
            reason: say(
              "다른 대화에서 읽은 내용을 여기에 보여도 되는지 확인하지 못해 답을 올리지 않았습니다.",
              "I couldn't confirm that what I read in another conversation may be shown here, so I didn't post the answer.",
              "別の会話で読んだ内容をここに表示してよいか確認できなかったため、回答を投稿しませんでした。",
            ),
            next: ASK_AGAIN,
          },
          late: {
            reason: say(
              "답이 늦어져 올리지 않았습니다.",
              "The answer came too late, so I didn't post it.",
              "回答が遅れたため、投稿しませんでした。",
            ),
            next: ASK_AGAIN,
          },
          // The answer kept copying a post a search found.
          copied: {
            reason: say(
              "찾은 글을 그대로 옮기지 않고는 답을 쓰지 못했습니다.",
              "I couldn't write an answer without copying the posts I found.",
              "見つけた投稿をそのまま写さずに回答を書けませんでした。",
            ),
            next: say(
              "원래 글은 Slack 검색에서 확인해 주세요.",
              "Look the original posts up with Slack search.",
              "元の投稿はSlackの検索で確認してください。",
            ),
          },
        },
      },
    },
  }),
  "answer.unconfirmed": result({
    on: "turn.unconfirmed",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      "answer.unconfirmed": {
        reason: unknown(
          say(
            "답을 보냈는지 확인하지 못했습니다.",
            "I couldn't confirm whether the answer was sent.",
            "回答を送信できたか確認できませんでした。",
          ),
          "Slack gave no answer to the post.",
        ),
        next: say(
          "웹에서 확인해 주세요.",
          "Please check it on the web.",
          "Webで確認してください。",
        ),
      },
      "answer.notSent": {
        reason: unknown(
          say(
            "답을 Slack에 올리지 못했습니다.",
            "I couldn't post the answer to Slack.",
            "返答をSlackに投稿できませんでした。",
          ),
          "It never left Werft, for an error of Werft's own.",
        ),
        next: say(
          "웹에서 확인해 주세요.",
          "Read it on the web.",
          "Webで確認してください。",
        ),
      },
    },
  }),
  "answer.empty": result({
    on: "turn.unposted",
    sign: "done",
    to: "thread",
    emptied: "done",
    says: {
      "answer.empty": {
        done: say(
          "답변을 마쳤습니다.",
          "I finished answering.",
          "回答を終えました。",
        ),
        next: say(
          "내용은 웹에서 확인해 주세요.",
          "See it on the web.",
          "内容はWebで確認してください。",
        ),
      },
    },
  }),
  "answer.files": result({
    on: "turn.answered",
    sign: "not_done",
    to: "answer",
    emptied: "filesNotPosted",
    says: {
      "answer.files_left_out": {
        of: {
          unsent: {
            reason: say(
              "파일 {count}개는 Slack에 올리지 못했습니다.",
              "Files that couldn't be posted to Slack: {count}.",
              "ファイル{count}件はSlackに投稿できませんでした。",
            ),
            next: say(
              "이유와 파일은 세션에서 볼 수 있습니다.",
              "The session shows why, and has what was kept.",
              "理由とファイルはセッションで確認できます。",
            ),
          },
          unsure: {
            reason: unknown(
              say(
                "파일 {count}개가 Slack에 올라갔는지 확인하지 못했습니다.",
                "Files I couldn't confirm as posted to Slack: {count}.",
                "ファイル{count}件がSlackに投稿されたか確認できませんでした。",
              ),
              "Slack gave no answer to the post.",
            ),
            next: say(
              "세션에서 받아 주세요.",
              "Get them in the session.",
              "セッションで受け取ってください。",
            ),
          },
        },
      },
      "answer.files_on_web": {
        sign: "note",
        emptied: "gone",
        done: say(
          "만든 파일이 {count}개 있습니다.",
          "Files made: {count}.",
          "作成したファイルが{count}件あります。",
        ),
        next: say(
          "세션에서 받아 주세요.",
          "Get them in the session.",
          "セッションで受け取ってください。",
        ),
      },
    },
  }),
} as const;
