import { type NoticeText, say } from "../definition.ts";
import {
  anchor,
  answer,
  ask,
  going,
  result,
  unknown,
  withheld,
} from "../line.ts";
import { LINE_PARTS } from "../parts.ts";

const WAITS_UNTIL = say(
  "{until}까지 기다립니다.",
  "I'll wait until {until}.",
  "{until}まで待ちます。",
);
const WRITE_HERE = say(
  "여기에 글을 쓰면 이어서 합니다.",
  "Write here and I'll carry on.",
  "ここに書き込むと続けます。",
);
const WAIT_LONGER = say(
  "더 기다리려면 말해 주세요.",
  "Tell me if I should wait longer.",
  "さらに待つ場合は知らせてください。",
);
const TURN_BACK_ON = say(
  "웹 콘솔에서 다시 켤 수 있습니다.",
  "You can turn it back on in the web console.",
  "Webコンソールで再開できます。",
);
const START_MISSED = say(
  "정한 시각에서 10분 안에 시작하지 못해 이번 회차를 건너뛰었습니다.",
  "This run couldn't start within 10 minutes of its time, so it was skipped.",
  "予定の時刻から10分以内に開始できず、今回の実行をスキップしました。",
);
const ONCE_ONLY = say(
  "한 번만 도는 루틴이라 다시 돌지 않습니다.",
  "It was set to run once, so it won't run again.",
  "1回だけのルーティンのため、もう実行されません。",
);
const TELL_MANAGER = say(
  "이 에이전트를 관리하는 사람에게 알려 주세요.",
  "Let the person who manages this agent know.",
  "このエージェントを管理している人に知らせてください。",
);
const AS_IT_IS = "The reader may be from outside the workspace.";

const armed = (doing: NoticeText) => ({ doing, lasts: WAITS_UNTIL });
const expired = (reason: NoticeText, next = WAIT_LONGER) => ({ reason, next });

/** Waits, routines and reminders: what goes at a time, or once something comes. */
export const SCHEDULE_LINES = {
  "wait.armed": going({
    on: "wait.armed",
    sign: "waiting",
    to: "thread",
    until: "wait_over",
    says: {
      "wait.armed": {
        of: {
          pr_checks: armed(
            say(
              "{pr}의 CI가 끝나면 이어서 하겠습니다.",
              "I'll carry on once CI finishes on {pr}.",
              "{pr}のCIが終わったら続けます。",
            ),
          ),
          pr_review: armed(
            say(
              "{pr}의 리뷰가 오면 이어서 하겠습니다.",
              "I'll carry on once {pr} gets a review.",
              "{pr}のレビューが届いたら続けます。",
            ),
          ),
          pr_followed: armed(
            say(
              "{pr}에 리뷰가 오거나 CI가 실패하면 이어서 하겠습니다.",
              "I'll carry on when {pr} gets a review or its CI fails.",
              "{pr}にレビューが届くかCIが失敗したら続けます。",
            ),
          ),
          pr_merged: armed(
            say(
              "{pr}의 병합이 끝나면 이어서 하겠습니다.",
              "I'll carry on once {pr} is merged.",
              "{pr}のマージが終わったら続けます。",
            ),
          ),
          slack_reply: armed(
            say(
              "이 스레드에 답글이 오면 이어서 하겠습니다.",
              "I'll carry on once someone replies in this thread.",
              "このスレッドに返信が来たら続けます。",
            ),
          ),
          time: {
            doing: say(
              "리마인드를 걸어 두었습니다.",
              "A reminder is set.",
              "リマインドを設定しました。",
            ),
            lasts: say(
              "{due}에 다시 보겠습니다.",
              "I'll look at this again on {due}.",
              "{due}にもう一度確認します。",
            ),
          },
          held_for_words: {
            doing: say(
              "{due} 리마인드는 멈춰 있습니다.",
              "The reminder for {due} is paused.",
              "{due}のリマインドは停止しています。",
            ),
            lasts: LINE_PARTS.heldForWords,
          },
          held_for_mention: {
            doing: say(
              "{due} 리마인드는 멈춰 있습니다.",
              "The reminder for {due} is paused.",
              "{due}のリマインドは停止しています。",
            ),
            lasts: LINE_PARTS.heldForMention,
          },
          held_by_pause: {
            doing: say(
              "작업이 일시 정지되어 {due} 리마인드를 전할 수 없습니다.",
              "The task is paused, so the reminder for {due} can't be passed on.",
              "作業が一時停止しているため、{due}のリマインドを伝えられません。",
            ),
            lasts: say(
              "그 전에 웹에서 작업을 다시 시작해 주세요.",
              "Resume the task on the web before then.",
              "それまでにWebで作業を再開してください。",
            ),
          },
        },
      },
    },
  }),

  "wait.stopped": ask({
    on: "wait.held",
    sign: "stopped",
    to: "thread",
    act: { by: "owner" },
    until: "held_wait_goes_on",
    emptied: "stopped",
    says: {
      "wait.held": {
        of: {
          same_failure: {
            act: "write",
            decide: say(
              "같은 실패가 세 번 이어져 {pr} 일을 멈췄습니다.",
              "The same failure came three times in a row, so work on {pr} has stopped.",
              "同じ失敗が3回続いたため、{pr}の対応を止めました。",
            ),
            effect: say(
              "{until}까지 이 스레드에 글을 쓰면 이어서 합니다.",
              "Write in this thread by {until} and it carries on.",
              "{until}までにこのスレッドに書き込むと続けます。",
            ),
          },
          budget: {
            decide: say(
              "이번 달 에이전트 예산이 부족해 {pr} 일을 멈췄습니다.",
              "The agent's budget for this month ran short, so work on {pr} has stopped.",
              "今月のエージェント予算が足りないため、{pr}の対応を止めました。",
            ),
            effect: say(
              "{until} 전에 워크스페이스 오너가 월 예산을 올리면 이어서 합니다.",
              "It carries on if a workspace owner raises the monthly budget before {until}.",
              "{until}までにワークスペースオーナーが月間予算を上げると続けます。",
            ),
          },
          session_limit: {
            decide: say(
              "세션 한도에 닿아 {pr} 일을 멈췄습니다.",
              "The session reached its limit, so work on {pr} has stopped.",
              "セッションの上限に達したため、{pr}の対応を止めました。",
            ),
            effect: say(
              "{until} 전에 워크스페이스 오너가 세션 한도를 올리면 이어서 합니다.",
              "It carries on if a workspace owner raises the session limit before {until}.",
              "{until}までにワークスペースオーナーがセッションの上限を上げると続けます。",
            ),
          },
          work_stopped: {
            act: "write",
            decide: say(
              "작업이 멈춰 있어 {pr} 일을 이어서 하지 못했습니다.",
              "The task is stopped, so work on {pr} couldn't carry on.",
              "作業が止まっているため、{pr}の対応を続けられませんでした。",
            ),
            effect: say(
              "{until} 전에 작업이 다시 이어지면 이어서 합니다.",
              "It does if the task goes on again before {until}.",
              "{until}までに作業が再開すると続けます。",
            ),
          },
          emergency_stopped: {
            act: "write",
            decide: say(
              "긴급 정지로 {pr} 일을 멈췄습니다.",
              "An emergency stop has stopped work on {pr}.",
              "緊急停止により{pr}の対応を止めました。",
            ),
            effect: say(
              "정지가 풀린 뒤 {until} 전에 이 스레드에서 멘션하면 이어서 합니다.",
              "Once it is lifted, mention me in this thread before {until} and it carries on.",
              "解除された後、{until}までにこのスレッドでメンションすると続けます。",
            ),
          },
          withheld: {
            act: "write",
            decide: withheld(
              say(
                "지금은 이 일을 이어서 할 수 없습니다.",
                "I can't carry on with this right now.",
                "今はこの作業を続けられません。",
              ),
              AS_IT_IS,
            ),
            effect: TELL_MANAGER,
          },
        },
      },
      "wait.refused": {
        of: {
          budget: {
            until: "work_goes_on",
            decide: say(
              "이번 달 에이전트 예산이 모자라 {pr} 일을 멈췄습니다.",
              "The agent's budget for this month ran short, so work on {pr} has stopped.",
              "今月のエージェント予算が足りず、{pr}の対応を止めました。",
            ),
            effect: say(
              "워크스페이스 오너가 월 예산을 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.",
              "Mention me in this thread before {until}, once a workspace owner has raised the monthly budget.",
              "ワークスペースオーナーが月間予算を上げてから、{until}までにこのスレッドでメンションしてください。",
            ),
          },
          session_limit: {
            until: "work_goes_on",
            decide: say(
              "세션 한도에 닿아 {pr} 일을 멈췄습니다.",
              "The session reached its limit, so work on {pr} has stopped.",
              "セッションの上限に達し、{pr}の対応を止めました。",
            ),
            effect: say(
              "워크스페이스 오너가 세션 한도를 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.",
              "Mention me in this thread before {until}, once a workspace owner has raised the session limit.",
              "ワークスペースオーナーがセッションの上限を上げてから、{until}までにこのスレッドでメンションしてください。",
            ),
          },
          unknown_price: {
            until: "work_goes_on",
            decide: say(
              "모델의 단가를 알 수 없어 {pr} 일을 멈췄습니다.",
              "The model's price is not known, so work on {pr} has stopped.",
              "モデルの単価が分からないため、{pr}の対応を止めました。",
            ),
            effect: say(
              "워크스페이스 오너가 고친 뒤 {until} 전에 이 스레드에서 멘션해 주세요.",
              "Mention me in this thread before {until}, once a workspace owner has fixed that.",
              "ワークスペースオーナーが直してから、{until}までにこのスレッドでメンションしてください。",
            ),
          },
          limits: {
            until: "work_goes_on",
            decide: say(
              "예산이나 한도에 닿아 {pr} 일을 멈췄습니다.",
              "A budget or limit was reached, so work on {pr} has stopped.",
              "予算か上限に達し、{pr}の対応を止めました。",
            ),
            effect: say(
              "워크스페이스 오너가 예산이나 한도를 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.",
              "Mention me in this thread before {until}, once a workspace owner has raised the budget or limit.",
              "ワークスペースオーナーが予算か上限を上げてから、{until}までにこのスレッドでメンションしてください。",
            ),
          },
          mixed: {
            until: "work_goes_on",
            decide: say(
              "예산이나 한도에 닿거나 다른 까닭으로 실패해 {pr} 일을 멈췄습니다.",
              "A budget or limit was reached at times and it failed for another reason at others, so work on {pr} has stopped.",
              "予算か上限に達した回と別の理由で失敗した回があり、{pr}の対応を止めました。",
            ),
            effect: say(
              "예산이나 한도를 확인한 뒤 {until} 전에 이 스레드에서 멘션해 주세요.",
              "Check the budget or limit, then mention me in this thread before {until}.",
              "予算か上限を確認してから、{until}までにこのスレッドでメンションしてください。",
            ),
          },
        },
      },
    },
  }),

  "wait.needs_person": ask({
    on: "wait.needs_words",
    sign: "your_turn",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "gone",
    says: {
      "wait.needs_person": {
        of: {
          checks: {
            decide: say(
              "{pr}의 CI가 끝났습니다.",
              "CI has finished on {pr}.",
              "{pr}のCIが終わりました。",
            ),
            effect: WRITE_HERE,
          },
          review: {
            decide: say(
              "{pr}에 리뷰가 왔습니다.",
              "{pr} got a review.",
              "{pr}にレビューが届きました。",
            ),
            effect: WRITE_HERE,
          },
          merged: {
            decide: say(
              "{pr}의 병합이 끝났습니다.",
              "{pr} was merged.",
              "{pr}がマージされました。",
            ),
            effect: WRITE_HERE,
          },
          closed: {
            decide: say(
              "{pr}은(는) 병합하지 않고 닫혔습니다.",
              "{pr} was closed without being merged.",
              "{pr}はマージされずに閉じられました。",
            ),
            effect: WRITE_HERE,
          },
          push_failed: {
            decide: say(
              "{pr} 일의 push가 됐는지 확인하지 못했습니다.",
              "I couldn't confirm whether the push for {pr} went through.",
              "{pr}のプッシュができたか確認できませんでした。",
            ),
            effect: WRITE_HERE,
          },
          time: {
            decide: say(
              "다시 보기로 한 때가 됐습니다.",
              "It is time to look at this again.",
              "もう一度確認する時刻になりました。",
            ),
            effect: WRITE_HERE,
          },
        },
      },
    },
  }),

  "wait.fixes_stopped": ask({
    on: "wait.fixes_stopped",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "wait.fixes_stopped": {
        of: {
          fixes: {
            decide: say(
              "고쳐 올려도 {pr}의 CI가 세 번 이어 실패해 고치기를 멈췄습니다.",
              "CI on {pr} failed three times in a row after my fixes, so I've stopped fixing it.",
              "直してプッシュしても{pr}のCIが3回続けて失敗したため、修正を止めました。",
            ),
            effect: say(
              "여기에 글을 쓰면 다시 고쳐 봅니다.",
              "Write here and I'll try again.",
              "ここに書き込むと、もう一度直してみます。",
            ),
          },
          fixes_asked: {
            decide: say(
              "고쳐 올려도 {pr}의 CI가 세 번 이어 실패해, 고치기도 CI 뒤에 하기로 한 일(병합 등)도 멈췄습니다.",
              "CI on {pr} failed three times in a row after my fixes, so I've stopped fixing it and what was to follow, such as merging.",
              "直してプッシュしても{pr}のCIが3回続けて失敗したため、修正もCIの後に行う予定だったこと（マージなど）も止めました。",
            ),
            effect: say(
              "여기에 글을 쓰면 다시 고쳐 봅니다.",
              "Write here and I'll try again.",
              "ここに書き込むと、もう一度直してみます。",
            ),
          },
        },
      },
    },
  }),

  "wait.over": result({
    on: "wait.ended",
    sign: "stopped",
    to: "thread",
    emptied: "waitOver",
    says: {
      "wait.expired": {
        of: {
          pr_checks: expired(
            say(
              "{until}까지 {pr}의 CI가 끝나지 않아 그만 기다립니다.",
              "CI did not finish on {pr} by {until}, so I've stopped waiting.",
              "{until}までに{pr}のCIが終わらなかったため、待つのをやめます。",
            ),
          ),
          pr_review: expired(
            say(
              "{until}까지 {pr}의 리뷰가 없어 그만 기다립니다.",
              "{pr} got no review by {until}, so I've stopped waiting.",
              "{until}までに{pr}のレビューがなかったため、待つのをやめます。",
            ),
          ),
          pr_merged: expired(
            say(
              "{until}까지 {pr}이(가) 병합되지 않아 그만 기다립니다.",
              "{pr} was not merged by {until}, so I've stopped waiting.",
              "{until}までに{pr}がマージされなかったため、待つのをやめます。",
            ),
          ),
          slack_reply: expired(
            say(
              "{until}까지 이 스레드에 답글이 없어 그만 기다립니다.",
              "No one replied in this thread by {until}, so I've stopped waiting.",
              "{until}までにこのスレッドに返信がなかったため、待つのをやめます。",
            ),
          ),
          time: expired(
            say(
              "{due}에 다시 보기로 했지만 보지 못했습니다.",
              "I was to look at this again on {due}, but could not.",
              "{due}にもう一度確認する予定でしたが、できませんでした。",
            ),
            say(
              "지금 보려면 말해 주세요.",
              "Tell me if I should look now.",
              "今確認する場合は知らせてください。",
            ),
          ),
          not_opened: expired(
            say(
              "{until}까지 PR이 열리지 않아 그만 기다립니다.",
              "The pull request was not opened by {until}, so I've stopped waiting.",
              "{until}までにPRが作成されなかったため、待つのをやめます。",
            ),
          ),
          budget: expired(
            say(
              "예산이 없어 멈춘 채 {until}이 지나 {pr} 일을 그만 기다립니다.",
              "There was no budget through {until}, so I've stopped waiting on {pr}.",
              "予算がないまま{until}を過ぎたため、{pr}を待つのをやめます。",
            ),
            say(
              "이어 가려면 워크스페이스 오너가 월 예산을 올린 뒤 말해 주세요.",
              "To carry on, tell me once a workspace owner has raised the monthly budget.",
              "続ける場合は、ワークスペースオーナーが月間予算を上げてから知らせてください。",
            ),
          ),
          session_limit: expired(
            say(
              "세션 한도에 닿아 멈춘 채 {until}이 지나 {pr} 일을 그만 기다립니다.",
              "The session was at its limit through {until}, so I've stopped waiting on {pr}.",
              "セッションの上限に達したまま{until}を過ぎたため、{pr}を待つのをやめます。",
            ),
            say(
              "이어 가려면 워크스페이스 오너가 세션 한도를 올린 뒤 말해 주세요.",
              "To carry on, tell me once a workspace owner has raised the session limit.",
              "続ける場合は、ワークスペースオーナーがセッションの上限を上げてから知らせてください。",
            ),
          ),
          unfinished: expired(
            say(
              "{until}이 지나 {pr} 일을 이어서 하지 않습니다.",
              "{until} has passed, so work on {pr} won't carry on.",
              "{until}を過ぎたため、{pr}の対応を続けません。",
            ),
            say(
              "이어 가려면 말해 주세요.",
              "Tell me to carry on if you still need it.",
              "続ける場合は知らせてください。",
            ),
          ),
          connection: expired(
            say(
              "모델 연결에 문제가 있는 채 {until}이 지나 {pr} 일을 그만 기다립니다.",
              "The model connection had a problem through {until}, so I've stopped waiting on {pr}.",
              "モデル接続に問題があるまま{until}を過ぎたため、{pr}を待つのをやめます。",
            ),
            say(
              "이어 가려면 워크스페이스 오너에게 알린 뒤 말해 주세요.",
              "To carry on, let a workspace owner know, then tell me.",
              "続ける場合は、ワークスペースオーナーに知らせてから声をかけてください。",
            ),
          ),
        },
      },
      "wait.ended": {
        of: {
          asker_gone: {
            reason: say(
              "요청한 사람이 이 에이전트나 세션을 더 쓸 수 없어 {pr} 일을 이어서 하지 않습니다.",
              "The person who asked can no longer use this agent or session, so work on {pr} won't carry on.",
              "依頼した人がこのエージェントかセッションを使えなくなったため、{pr}の対応を続けません。",
            ),
            next: "none",
          },
          channel_shared: {
            reason: say(
              "이 채널을 다른 조직과 함께 쓰게 되어 기다리던 일을 끝냈습니다.",
              "This channel is now shared with another organization, so I've stopped waiting here.",
              "このチャンネルを他の組織と共有するようになったため、待っていた対応を終えました。",
            ),
            next: say(
              "우리 조직만 쓰는 채널에서 다시 말해 주세요.",
              "Ask again in a channel only your organization uses.",
              "自分の組織だけが使うチャンネルで、もう一度知らせてください。",
            ),
          },
          repository_gone: {
            reason: say(
              "저장소를 더는 읽을 수 없어 {pr} 일을 그만 기다립니다.",
              "I can no longer read the repository, so I've stopped waiting on {pr}.",
              "リポジトリを読めなくなったため、{pr}を待つのをやめます。",
            ),
            next: say(
              "에이전트 관리자에게 저장소 설정을 확인해 달라고 해 주세요.",
              "Ask an agent manager to check the repository settings.",
              "エージェント管理者にリポジトリの設定の確認を依頼してください。",
            ),
          },
          checks_over: {
            reason: say(
              "{pr}의 같은 커밋에서 CI가 거듭 실패해, CI가 통과하면 하기로 한 일(병합 등)을 그만 기다립니다.",
              "CI kept failing on the same commit of {pr}, so I no longer wait to do what was to follow, such as merging.",
              "{pr}の同じコミットでCIが繰り返し失敗したため、CIの後に行う予定だったこと（マージなど）はもう待ちません。",
            ),
            next: say(
              "고친 뒤 다시 말해 주세요.",
              "Tell me again after it is fixed.",
              "直した後に、もう一度知らせてください。",
            ),
          },
        },
      },
    },
  }),

  waitNotInDm: answer({
    on: "wait.in_dm",
    sign: "not_done",
    to: "one",
    says: {
      waitNotInDm: {
        reason: say(
          "DM에서는 PR 소식을 기다릴 수 없습니다.",
          "I can't wait for news of a pull request in a DM.",
          "DMでは、PRの動きを待つことができません。",
        ),
        next: say(
          "작업으로 맡겨 달라고 하면 그 작업이 기다렸다가 이어서 합니다.",
          "Ask me to run it as a task, and the task will wait and carry on.",
          "作業として任せると伝えれば、その作業が待ってから続けます。",
        ),
      },
    },
  }),

  "run.opened": anchor({
    on: "run.opened",
    sign: "waiting",
    to: "thread",
    emptied: "gone",
    until: "run_over",
    says: {
      routineLabel: {
        what: say("루틴 · {name}", "Routine · {name}", "ルーティン · {name}"),
        where: "here",
      },
    },
    becomes: {
      routineRunEnded: {
        sign: "done",
        done: say(
          "이 회차는 끝났습니다.",
          "This run finished.",
          "この回は終了しました。",
        ),
      },
      routineRunStopped: {
        sign: "stopped",
        done: say(
          "이 회차는 멈췄습니다.",
          "This run was stopped.",
          "この回は停止しました。",
        ),
      },
      routineRunFailed: {
        sign: "not_done",
        reason: unknown(
          say(
            "이 회차는 실패했습니다.",
            "This run failed.",
            "この回は失敗しました。",
          ),
          "Why is said where the run's own line has it.",
        ),
        next: "none",
      },
      routineRunSkipped: {
        sign: "note",
        reason: unknown(
          say(
            "이 회차는 건너뛰었습니다.",
            "This run was skipped.",
            "この回はスキップしました。",
          ),
          "Why is said where the run's own line has it.",
        ),
        next: "none",
      },
    },
  }),

  "routine.notRun": result({
    on: "run.not_run",
    sign: "not_done",
    to: "thread",
    emptied: "runSkipped",
    says: {
      routineServerDown: {
        reason: START_MISSED,
        next: say(
          "다음 회차는 정해진 시각에 돕니다.",
          "The next run goes at its scheduled time.",
          "次の実行は予定の時刻に行います。",
        ),
      },
      routineServerDownOnce: { reason: START_MISSED, next: ONCE_ONLY },
      routineSkippedMakerUnseen: {
        reason: say(
          "만든 사람이 이 비공개 채널에 있는지 확인하지 못해 '{name}' 루틴을 건너뛰었습니다.",
          "Whoever made the routine '{name}' couldn't be confirmed as a member of this private channel, so it was skipped.",
          "作成者がこの非公開チャンネルに参加していることを確認できず、ルーティン「{name}」をスキップしました。",
        ),
        next: ONCE_ONLY,
      },
      routineBudgetShort: {
        reason: say(
          "{budget} {name}루틴이 돌지 못했습니다.",
          "{budget}, so the routine{name} didn't run.",
          "{budget}、ルーティン{name}を実行できませんでした。",
        ),
        next: say(
          "워크스페이스 오너가 예산을 올리거나 다음 달이 되면 다시 돕니다.",
          "It runs again once a workspace owner raises the budget or next month begins.",
          "ワークスペースオーナーが予算を上げるか翌月になると、また実行します。",
        ),
      },
      routineBudgetShortOnce: {
        reason: say(
          "{budget} {name}루틴이 돌지 못했습니다.",
          "{budget}, so the routine{name} didn't run.",
          "{budget}、ルーティン{name}を実行できませんでした。",
        ),
        next: ONCE_ONLY,
      },
      missedRoutineOnce: {
        reason: withheld(
          say(
            "{name}루틴을 하지 못했습니다.",
            "The routine{name} wasn't run.",
            "ルーティン{name}を実行できませんでした。",
          ),
          AS_IT_IS,
        ),
        next: TELL_MANAGER,
      },
      missedRoutine: {
        reason: withheld(
          say(
            "{name}루틴을 건너뛰었습니다.",
            "The routine{name} was skipped.",
            "ルーティン{name}をスキップしました。",
          ),
          AS_IT_IS,
        ),
        next: TELL_MANAGER,
      },
    },
  }),

  "routine.paused": ask({
    on: "routine.paused",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "routine_on",
    emptied: "routineStopped",
    says: {
      routinePausedMissed: {
        decide: say(
          "회차가 {count}번 이어 돌지 못해 '{name}' 루틴을 멈췄습니다.",
          "{count} runs in a row didn't go through, so the routine '{name}' is paused.",
          "{count}回続けて実行できなかったため、ルーティン「{name}」を停止しました。",
        ),
        effect: TURN_BACK_ON,
      },
      routinePausedIgnored: {
        act: "button",
        emptied: "lookAroundStopped",
        decide: say(
          "제안이 {count}번 이어 시작 없이 기한을 넘겨 '{name}' 둘러보기를 멈췄습니다.",
          "Proposals ran out {count} times in a row with no one starting any, so the look-around '{name}' is paused.",
          "提案が{count}回続けて開始されないまま期限を過ぎたため、見回り「{name}」を停止しました。",
        ),
        effect: say(
          "[다시 켜기]로 켤 수 있습니다.",
          "You can turn it back on with [Turn back on].",
          "[再開]で再開できます。",
        ),
      },
      routinePausedThreadGone: {
        decide: say(
          "만든 스레드를 찾지 못해 회차가 {count}번 이어 돌지 못했고 '{name}' 루틴을 멈췄습니다.",
          "The thread the routine '{name}' was made in couldn't be found for {count} runs in a row, so it is paused.",
          "作成したスレッドが見つからず{count}回続けて実行できなかったため、ルーティン「{name}」を停止しました。",
        ),
        effect: TURN_BACK_ON,
      },
      routinePausedMakerUnseen: {
        decide: say(
          "만든 사람이 이 비공개 채널에 있는지 확인하지 못해 '{name}' 루틴을 멈췄습니다.",
          "Whoever made the routine '{name}' couldn't be confirmed as a member of this private channel, so it is paused.",
          "作成者がこの非公開チャンネルに参加していることを確認できず、ルーティン「{name}」を停止しました。",
        ),
        effect: TURN_BACK_ON,
      },
    },
  }),

  "routine.not_done": ask({
    on: "run.left_undone",
    sign: "your_turn",
    to: "thread",
    act: "button",
    until: "run_continued",
    emptied: "gone",
    says: {
      "routine.not_done": {
        decide: say(
          "루틴이 하지 않은 작업이 있습니다: {work}.",
          "The routine left this undone: {work}.",
          "ルーティンが実行しなかった作業があります: {work}。",
        ),
        effect: say(
          "[이어서 시키기]를 누르면 이어서 합니다.",
          "Press [Ask to continue] and it goes on.",
          "[続きを頼む]を押すと続けます。",
        ),
      },
    },
  }),

  "routine.card": ask({
    on: "routine.asked",
    sign: "your_turn",
    to: "thread",
    act: "button",
    until: "redrawn",
    emptied: "gone",
    says: {
      "routine.card": {
        decide: say("{act}: {name}", "{act}: {name}", "{act}: {name}"),
        effect: say(
          "누르기 전에는 아무것도 바뀌지 않습니다.",
          "Nothing changes until you press.",
          "押すまで何も変わりません。",
        ),
      },
    },
  }),

  "routine.digest": result({
    on: "run.digest",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      // The heading over its table.
      "routine.digest": {
        of: {
          done: {
            done: say(
              "밤사이 루틴 {count}개 모두 완료",
              "Overnight routines all done: {count}",
              "夜間のルーティン{count}件がすべて完了",
            ),
          },
          running: {
            done: say(
              "밤사이 루틴 {count}개 중 {some}개 실행 중",
              "Overnight routines still running: {some} of {count}",
              "夜間のルーティン{count}件中{some}件は実行中",
            ),
          },
          check: {
            done: say(
              "밤사이 루틴 {count}개 중 {some}개 확인 필요",
              "Overnight routines to check: {some} of {count}",
              "夜間のルーティン{count}件中{some}件は確認が必要",
            ),
          },
        },
      },
    },
  }),

  "schedule.routine_stopped": result({
    on: "routine.turned_off",
    sign: "stopped",
    to: "thread",
    emptied: "routineStopped",
    until: "routine_on",
    says: {
      "schedule.routine_stopped": {
        done: say(
          "{name} 님이 {at}에 '{routine}' 루틴을 멈췄습니다.",
          "{name} paused the routine '{routine}' at {at}.",
          "{name}さんが{at}にルーティン「{routine}」を停止しました。",
        ),
      },
    },
  }),
  routineDraftsDeleted: result({
    on: "routine.drafts_deleted",
    sign: "note",
    to: "dm",
    emptied: "own",
    says: {
      routineDraftsDeleted: {
        done: say(
          "메시지가 삭제되어 그 메시지로 만든 루틴 초안도 삭제했습니다.",
          "A message was deleted, so the routine drafts made from it were deleted too.",
          "メッセージが削除されたため、そのメッセージから作ったルーティンの下書きも削除しました。",
        ),
      },
    },
  }),

  "look_around.unread": result({
    on: "run.places_unread",
    sign: "not_done",
    to: "thread",
    emptied: "placesUnread",
    says: {
      "look_around.unread": {
        of: {
          named: {
            reason: say(
              "'{name}' 둘러보기가 보지 못한 곳이 있습니다: {places}.",
              "The look-around '{name}' couldn't look at: {places}.",
              "見回り「{name}」で確認できなかった場所があります: {places}。",
            ),
            next: "none",
          },
          here: {
            reason: say(
              "이번에 보지 못한 곳이 있습니다: {places}.",
              "Not looked at this time: {places}.",
              "今回確認できなかった場所があります: {places}。",
            ),
            next: "none",
          },
          unnamed: {
            reason: withheld(
              say(
                "'{name}' 둘러보기가 보지 못한 곳이 있습니다.",
                "The look-around '{name}' couldn't look at some places.",
                "見回り「{name}」で確認できなかった場所があります。",
              ),
              "Which places is for members alone.",
            ),
            next: say(
              "콘솔의 회차 기록에서 확인할 수 있습니다.",
              "See its runs in the console.",
              "コンソールの実行記録で確認できます。",
            ),
          },
          unnamed_here: {
            reason: withheld(
              say(
                "이번에 보지 못한 곳이 있습니다.",
                "Some places were not looked at this time.",
                "今回確認できなかった場所があります。",
              ),
              "Which places is for members alone.",
            ),
            next: say(
              "콘솔의 회차 기록에서 확인할 수 있습니다.",
              "See this run in the console.",
              "コンソールの実行記録で確認できます。",
            ),
          },
        },
      },
      "look_around.readable": {
        of: {
          named: {
            sign: "note",
            emptied: "gone",
            done: say(
              "'{name}' 둘러보기가 이제 볼 수 있습니다: {places}.",
              "The look-around '{name}' can now look at: {places}.",
              "見回り「{name}」で確認できるようになりました: {places}。",
            ),
          },
          here: {
            sign: "note",
            emptied: "gone",
            done: say(
              "이제 볼 수 있습니다: {places}.",
              "It can now look at: {places}.",
              "確認できるようになりました: {places}。",
            ),
          },
          unnamed: {
            sign: "note",
            emptied: "gone",
            done: say(
              "'{name}' 둘러보기가 보지 못하던 곳을 이제 볼 수 있습니다.",
              "The look-around '{name}' can now look at places it couldn't before.",
              "見回り「{name}」で確認できなかった場所が、確認できるようになりました。",
            ),
          },
          unnamed_here: {
            sign: "note",
            emptied: "gone",
            done: say(
              "보지 못하던 곳을 이제 볼 수 있습니다.",
              "Places that couldn't be looked at before now can be.",
              "確認できなかった場所が、確認できるようになりました。",
            ),
          },
        },
      },
    },
  }),

  "schedule.stop_asked": ask({
    on: "reminder.asked",
    sign: "your_turn",
    to: "thread",
    act: "button",
    until: "reminder_over",
    emptied: "gone",
    says: {
      "schedule.stop_asked": {
        of: {
          noted: {
            decide: say(
              "{due}에 하기로 한 리마인드입니다: {note}.",
              "This reminder is due {due}: {note}.",
              "{due}に予定しているリマインドです: {note}。",
            ),
            effect: say(
              "[끄기]를 누르면 꺼집니다.",
              "Press [Turn off] to turn it off.",
              "[オフにする]を押すとオフになります。",
            ),
          },
          plain: {
            decide: say(
              "{due}에 하기로 한 리마인드입니다.",
              "This reminder is due {due}.",
              "{due}に予定しているリマインドです。",
            ),
            effect: say(
              "[끄기]를 누르면 꺼집니다.",
              "Press [Turn off] to turn it off.",
              "[オフにする]を押すとオフになります。",
            ),
          },
        },
      },
    },
  }),
  "reminder.held": result({
    on: "reminder.held",
    sign: "stopped",
    to: "thread",
    emptied: "reminderStopped",
    says: {
      followUpHeldQuiet: {
        reason: say(
          "7일 동안 새 글이 없어 리마인드를 멈췄습니다.",
          "This thread had no new post for 7 days, so the reminder is paused.",
          "7日間新しい投稿がないため、リマインドを止めました。",
        ),
        next: say(
          "이어서 보려면 저를 멘션해 주세요.",
          "To pick it up again, mention me.",
          "続けて確認するには、私をメンションしてください。",
        ),
      },
      followUpHeldSame: {
        reason: say(
          "같은 답이 세 번 이어져 리마인드를 멈췄습니다.",
          "The same answer came three times in a row, so the reminder is paused.",
          "同じ返答が3回続いたため、リマインドを止めました。",
        ),
        next: say(
          "이어서 보려면 저를 멘션해 주세요.",
          "To pick it up again, mention me.",
          "続けて確認するには、私をメンションしてください。",
        ),
      },
    },
  }),
  "reminder.missed": result({
    on: "reminder.missed",
    sign: "not_done",
    to: "thread",
    emptied: "reminderSkipped",
    says: {
      followUpServerDown: {
        reason: say(
          "서버가 쉬는 동안 이 스레드를 다시 확인할 때가 지나 건너뛰었습니다.",
          "The time to check this thread again passed while the server was down, so it was skipped.",
          "サーバーが止まっていた間に、このスレッドを確認する時刻が過ぎたためスキップしました。",
        ),
        next: say(
          "필요하면 다시 요청해 주세요.",
          "Ask again if it is still needed.",
          "必要な場合は、もう一度依頼してください。",
        ),
      },
      budgetMissedReminder: {
        reason: say(
          "{budget} {name}리마인드를 하지 못했습니다.",
          "{budget}, so the reminder{name} wasn't done.",
          "{budget}、リマインド{name}を実行できませんでした。",
        ),
        next: say(
          "워크스페이스 오너가 예산을 올리거나 다음 달이 되면 다시 부탁해 주세요.",
          "Ask again once a workspace owner raises the budget or next month begins.",
          "ワークスペースオーナーが予算を上げるか翌月になったら、もう一度依頼してください。",
        ),
      },
      budgetMissedOwnReminder: {
        reason: say(
          "{budget} {name}리마인드를 하지 못했습니다.",
          "{budget}, so the reminder{name} wasn't done.",
          "{budget}、リマインド{name}を実行できませんでした。",
        ),
        next: say(
          "필요하면 워크스페이스 오너가 예산을 올리거나 다음 달이 된 뒤 부탁해 주세요.",
          "If you need it, ask once a workspace owner raises the budget or next month begins.",
          "必要な場合は、ワークスペースオーナーが予算を上げるか翌月になってから依頼してください。",
        ),
      },
      missedReminder: {
        reason: withheld(
          say(
            "{name}리마인드를 하지 못했습니다.",
            "The reminder{name} wasn't done.",
            "リマインド{name}を実行できませんでした。",
          ),
          AS_IT_IS,
        ),
        next: TELL_MANAGER,
      },
    },
  }),
  "reminder.off": result({
    on: "reminder.off",
    sign: "note",
    to: "thread",
    emptied: "reminderOff",
    says: {
      "schedule.look_back": {
        of: {
          noted: {
            done: say(
              "{name} 님이 {at}에 리마인드를 껐습니다: {note}.",
              "{name} turned off the reminder at {at}: {note}.",
              "{name}さんが{at}にリマインドをオフにしました: {note}。",
            ),
          },
          plain: {
            done: say(
              "{name} 님이 {at}에 리마인드를 껐습니다.",
              "{name} turned off the reminder at {at}.",
              "{name}さんが{at}にリマインドをオフにしました。",
            ),
          },
        },
      },
      followUpCancelled: {
        emptied: "own",
        done: say(
          "이 스레드의 리마인드를 껐습니다.",
          "The reminder in this thread was turned off.",
          "このスレッドのリマインドをオフにしました。",
        ),
      },
    },
  }),
} as const;
