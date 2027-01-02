import { RECOVERY_LABELS } from "../../domain/recovery-labels.ts";
import { type NoticeText, say } from "../definition.ts";
import { answer, ask, result, unknown, withheld } from "../line.ts";

const RESUME_ON_WEB = say(
  "웹 세션에서 다시 시작하면 이어집니다.",
  "It goes on once it is resumed from its session on the web.",
  "Webのセッションで再開すると続きます。",
);
const WRITE_TO_GO_ON = say(
  "이 스레드에 이어서 말하면 다시 시작합니다.",
  "Write in this thread and I'll start again.",
  "このスレッドに続けて書くと、もう一度始めます。",
);
const MENTION_TO_GO_ON = say(
  "이어서 하려면 다시 멘션해 주세요.",
  "To carry on, mention me again.",
  "続けるには、もう一度メンションしてください。",
);
const ASK_AS_NEW = say(
  "다시 하려면 새로 맡겨 주세요.",
  "To do it again, ask for it as a new task.",
  "もう一度行うには、新しく依頼してください。",
);
const MAY_MOVE_AGAIN = say(
  "다른 글이나 일이 오면 다시 움직일 수 있습니다.",
  "Another message, or anything else that comes in, can start me again.",
  "ほかのメッセージや用件が届くと、また動くことがあります。",
);
const GOES_ON_WITH_OTHERS = say(
  "기다리던 다른 요청으로 이어 갑니다.",
  "I go on with the other requests that were waiting.",
  "待っていた別の依頼で作業を続けます。",
);
const KEEP_HERE = say(
  "남겨야 할 것은 지금 여기에 보내 달라고 말해 주세요.",
  "If anything is important, ask me to post it here now.",
  "残しておきたいものは、今ここに投稿するよう伝えてください。",
);
const KEEP_ON_GITHUB = say(
  "남겨야 할 것은 지금 GitHub에 올려 달라고 말해 주세요.",
  "If anything is important, ask me to push it to GitHub now.",
  "残しておきたいものは、今GitHubにプッシュするよう伝えてください。",
);

/** `why` is a clause that what follows from it is said after. */
const failing = (why: NoticeText, next: NoticeText) => ({
  reason: say(
    `${why.ko} 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다.`,
    `What changed can't be saved and may be lost, because ${why.en}.`,
    `${why.ja}、変更した内容を保存できておらず、失われる可能性があります。`,
  ),
  next,
});
const askMe = (ko: string, en: string, ja: string) =>
  say(
    `${ko} 달라고 말해 주세요.`,
    `Ask me to ${en}.`,
    `${ja}よう伝えてください。`,
  );

const SAVE_SERVER = say(
  "저장 서버에 올리지 못해",
  "the server that keeps the work can't be reached",
  "保存サーバーにアップロードできず",
);
const SAVE_UNKNOWN = say(
  "까닭은 확인하지 못했지만",
  "of a reason I couldn't find out",
  "理由は確認できていませんが",
);
const OLD_CONTENTS = say(
  "저장에 필요한 예전 파일을 저장소에서 받지 못해",
  "old files that saving needs couldn't be downloaded from the repository",
  "保存に必要な古いファイルをリポジトリから取得できず",
);

/** Why saves fail, by `SaveBlockKind`; `{it}` is the submodule or the file. */
const SAVES_FAIL = {
  submodule_changed: failing(
    say(
      "{it} 안에 커밋하지 않은 변경이 있어",
      "there are uncommitted changes in {it}",
      "{it}の中にコミットしていない変更があり",
    ),
    askMe(
      "그 변경을 submodule의 원격 저장소에 올리거나 되돌려",
      "push them to the submodule's remote, or to undo them",
      "その変更をsubmoduleのリモートにプッシュするか、元に戻す",
    ),
  ),
  submodule_unpushed: failing(
    say(
      "{it}에 원격에 없는 커밋이나 stash가 있어",
      "{it} has commits or stashes that its remote doesn't",
      "{it}にリモートにないコミットかstashがあり",
    ),
    askMe(
      "submodule의 원격 저장소에 올리거나, 필요 없으면 없애",
      "push them to the submodule's remote, or to remove them",
      "submoduleのリモートにプッシュするか、不要なら削除する",
    ),
  ),
  submodule_remote_silent: failing(
    say(
      "{it}의 원격이 답하지 않아 커밋을 확인하지 못해",
      "the remote of {it} didn't answer, so its commits couldn't be checked",
      "{it}のリモートが応答せずコミットを確認できないため",
    ),
    say(
      "계속되면 워크스페이스 오너에게 그 원격의 주소와 네트워크를 확인해 달라고 해 주세요.",
      "If this goes on, ask a workspace owner to check that remote's address and network access.",
      "続く場合は、ワークスペースオーナーにそのリモートのアドレスとネットワークの確認を依頼してください。",
    ),
  ),
  submodule_remote_barred: failing(
    say(
      "{it}의 원격을 지금은 확인할 수 없어",
      "the remote of {it} can't be asked right now",
      "{it}のリモートを今は確認できないため",
    ),
    say(
      "저를 멘션하고 `!restart`를 쓰면 마지막 저장부터 새로 시작합니다.",
      "Mention me with `!restart` to start over from the last save.",
      "私をメンションして`!restart`と書くと、最後の保存から最初からやり直します。",
    ),
  ),
  submodule_moved: failing(
    say(
      "{it}의 커밋이 이 저장소에 적힌 커밋과 달라",
      "the commit of {it} is not the one this repository has recorded",
      "{it}のコミットがこのリポジトリに記録されたコミットと違うため",
    ),
    askMe(
      "바뀐 커밋을 이 저장소에 반영하거나 원래 커밋으로 되돌려",
      "record the new commit here, or to go back to the old one",
      "変わったコミットをこのリポジトリに反映するか、元のコミットに戻す",
    ),
  ),
  submodule_folder: failing(
    say(
      "{it}의 폴더를 git이 읽지 못하거나 다른 파일이 들어 있어",
      "git can't read the folder of {it}, or other files are in it",
      "{it}のフォルダをgitが読めないか、別のファイルが入っているため",
    ),
    askMe(
      "그 폴더를 원래대로 돌려놓아",
      "put that folder back as it was",
      "そのフォルダを元に戻す",
    ),
  ),
  nested_repository: failing(
    say(
      "작업 공간 안에 저장할 수 없는 {it} 폴더가 있어",
      "the workspace has a folder that can't be saved, {it}",
      "作業スペースの中に保存できない{it}のフォルダがあり",
    ),
    askMe(
      "필요한 것을 원격에 올린 뒤 그 폴더를 지워",
      "push what you need from it, then delete the folder",
      "必要なものをリモートにプッシュしてから、そのフォルダを削除する",
    ),
  ),
  merge_conflict: failing(
    say(
      "{it}의 병합 충돌이 풀리지 않아",
      "the merge conflicts in {it} are not resolved",
      "{it}のマージの競合が解決していないため",
    ),
    askMe(
      "충돌을 풀거나 병합을 취소해",
      "resolve them, or to cancel the merge",
      "競合を解決するか、マージを取り消す",
    ),
  ),
  git_setup: failing(
    say(
      "저장소의 git 상태가 얕은 clone처럼 저장할 수 없는 모양이라",
      "the repository is in a git state that can't be saved, such as a shallow clone",
      "リポジトリのgitの状態がshallow cloneなど保存できない形のため",
    ),
    askMe(
      "저장할 수 있는 상태로 바꿔",
      "change it to one that can be saved",
      "保存できる状態に変える",
    ),
  ),
  file_rewritten: failing(
    say(
      "{it}의 내용이 .gitattributes의 규칙과 맞지 않아",
      "the content of {it} doesn't match the rules in .gitattributes",
      "{it}の内容が.gitattributesのルールと合わないため",
    ),
    askMe(
      "파일이나 규칙을 서로 맞춰",
      "make the file and the rules match",
      "ファイルかルールを合わせる",
    ),
  ),
  file_name: failing(
    say(
      "이름이 UTF-8이 아니어서 읽을 수 없는 파일이 있어",
      "there is a file whose name isn't UTF-8",
      "名前がUTF-8ではなく読めないファイルがあり",
    ),
    askMe(
      "그 파일의 이름을 바꾸거나 지워",
      "rename or delete that file",
      "そのファイルの名前を変えるか削除する",
    ),
  ),
  file_type: failing(
    say(
      "링크나 소켓처럼 일반 파일이 아닌 {it}이(가) 있어",
      "there is something that isn't a regular file, {it}",
      "リンクやソケットなど通常のファイルではない{it}があり",
    ),
    askMe(
      "필요 없으면 지워",
      "delete it if it isn't needed",
      "不要なら削除する",
    ),
  ),
  changing: failing(
    say(
      "저장하는 동안 파일이 계속 바뀌어",
      "files kept changing while they were being saved",
      "保存している間にファイルが変わり続けたため",
    ),
    askMe(
      "파일을 쓰는 프로그램이 돌고 있으면 멈춰",
      "stop any program that is still writing files",
      "ファイルに書き込むプログラムが動いていれば止める",
    ),
  ),
  program_running: failing(
    say(
      "아직 돌고 있는 프로그램이 있어",
      "a program is still running",
      "まだ動いているプログラムがあり",
    ),
    askMe("필요 없으면 멈춰", "stop it if it isn't needed", "不要なら止める"),
  ),
  too_large: failing(
    say(
      "작업 공간이 저장할 수 있는 크기를 넘어",
      "the workspace is larger than what can be saved",
      "作業スペースが保存できる大きさを超えたため",
    ),
    askMe(
      "필요 없는 큰 파일을 지워",
      "delete large files that aren't needed",
      "不要な大きいファイルを削除する",
    ),
  ),
  git_limit: failing(
    say(
      "저장할 때 git이 쓸 수 있는 메모리나 시간, 크기를 넘어",
      "saving took more memory, time or space than git may use",
      "保存のときにgitが使えるメモリ、時間、サイズを超えたため",
    ),
    askMe(
      "필요 없는 아주 큰 파일이나 변경을 지워",
      "delete very large files or changes that aren't needed",
      "不要なとても大きいファイルや変更を削除する",
    ),
  ),
  contents_missing: failing(
    say(
      "저장에 필요한 예전 파일의 내용이 작업 공간과 저장소에 없어",
      "contents of old files that saving needs are nowhere in the workspace or its repository",
      "保存に必要な古いファイルの内容が作業スペースにもリポジトリにもないため",
    ),
    askMe(
      "그 내용이 있는 원격에서 받거나, 그 내용이 필요한 커밋을 빼",
      "download them from a remote that has them, or to drop the commits that need them",
      "その内容があるリモートから取得するか、その内容が必要なコミットを外す",
    ),
  ),
  repository_unreachable: failing(OLD_CONTENTS, KEEP_HERE),
  storage: failing(SAVE_SERVER, KEEP_HERE),
  storage_push: failing(SAVE_SERVER, KEEP_ON_GITHUB),
  unknown: failing(SAVE_UNKNOWN, KEEP_HERE),
  unknown_push: failing(SAVE_UNKNOWN, KEEP_ON_GITHUB),
} as const;

const overLimit = (what: NoticeText, next: NoticeText) => ({
  reason: say(
    `${what.ko} 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다.`,
    `${what.en}, so it can't be saved, and what changed is lost if this goes on.`,
    `${what.ja}保存できておらず、このままでは変更した内容が失われます。`,
  ),
  next,
});
const FILES_SINCE_GONE = say(
  "그 뒤에 바꾼 파일은 남아 있지 않습니다.",
  "Files changed after that are gone.",
  "その後に変更したファイルは残っていません。",
);
const FREE_LARGE = say(
  "큰 파일을 지우거나 작업 공간 밖으로 옮기고, 커밋했다면 그 커밋도 되돌려 주세요.",
  "Delete large files or move them out of the workspace, and undo any commit that added one.",
  "大きなファイルを削除するか作業スペースの外へ移し、コミットした場合はそのコミットも取り消してください。",
);

/** Why the worker went with work unsaved, and who can set it going again. */
const LEFT_FOR = {
  saves_failing: {
    why: say(
      "저장이 계속 실패해 작업을 멈췄고",
      "The work kept failing to save, so it was stopped",
      "保存に失敗し続けたため作業を止め",
    ),
    when: say(
      "이 스레드에 이어서 말하면",
      "Write in this thread and it",
      "このスレッドに続けて書くと",
    ),
  },
  session_limit: {
    why: say(
      "세션의 비용이나 토큰 한도에 닿아 작업을 멈췄고",
      "The session reached its cost or token limit, so the work was stopped",
      "セッションの費用かトークンの上限に達したため作業を止め",
    ),
    when: say(
      "워크스페이스 오너가 닿은 한도를 올린 뒤 말하면",
      "Write here once a workspace owner has raised the limit, and it",
      "ワークスペースオーナーが上限を上げてから書くと",
    ),
  },
  model_removed: {
    why: say(
      "쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈췄고",
      "The model in use was taken off its connection, so the work was stopped",
      "使っていたモデルが接続の「使用するモデル」から外れたため作業を止め",
    ),
    when: say(
      "워크스페이스 오너가 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말하면",
      "Write here once the model is back on or the agent uses another one, and it",
      "モデルを再びオンにするかエージェントのモデルを変えてから書くと",
    ),
  },
  worker_replaced: {
    why: say(
      "서버를 교체하느라 작업을 멈췄고",
      "The server was being replaced, so the work was stopped",
      "サーバーを入れ替えるため作業を止め",
    ),
    when: say(
      "이 스레드에 이어서 말하면",
      "Write in this thread and it",
      "このスレッドに続けて書くと",
    ),
  },
  server_stopped: {
    why: say(
      "서버가 내려가 작업이 멈췄고",
      "The server shut down, so the work stopped",
      "サーバーの停止にともない作業が止まり",
    ),
    when: say(
      "이 스레드에 이어서 말하면",
      "Write in this thread and it",
      "このスレッドに続けて書くと",
    ),
  },
} as const;
type LeftFor = (typeof LEFT_FOR)[keyof typeof LEFT_FOR];
const fromLastSave = ({ why, when }: LeftFor) => ({
  decide: say(
    `${why.ko}, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다.`,
    `${why.en}, and files changed after the last save are gone.`,
    `${why.ja}、最後の保存の後に変更したファイルは残っていません。`,
  ),
  effect: say(
    `${when.ko} 마지막 저장({time})부터 이어 갑니다.`,
    `${when.en} goes on from the last save ({time}).`,
    `${when.ja}、最後の保存（{time}）から続けます。`,
  ),
});
const fromNothing = ({ why, when }: LeftFor) => ({
  decide: say(
    `${why.ko}, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다.`,
    `${why.en}, and with nothing saved the files changed may be gone.`,
    `${why.ja}、保存されたものがないため変更したファイルは残っていないことがあります。`,
  ),
  effect: say(
    `${when.ko} 새로 시작합니다.`,
    `${when.en} makes a new start.`,
    `${when.ja}、新しく始めます。`,
  ),
});

const kept = (why: NoticeText) => ({
  reason: say(
    `${why.ko} 바뀐 설정을 이 대화에 적용하지 못했습니다.`,
    `The changed settings couldn't be applied here, because ${why.en}.`,
    `${why.ja}、変わった設定をこの会話に適用できませんでした。`,
  ),
  next: say(
    "앞 설정으로 계속합니다.",
    "This conversation goes on with the settings it had.",
    "前の設定で続けます。",
  ),
});

const COMMANDS = say(
  "저를 멘션하고 명령만 써 주세요.\n• `!help` 쓸 수 있는 명령 보기(나만 보입니다)\n• `!status` 지금 하는 일 보기(나만 보입니다)\n• `!mute` / `!unmute` 이 스레드에서 조용히 하기 / 다시 답하기\n• `!restart` 지금까지의 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로입니다)\n• 끊긴 작업 이어 하기: 작업이 끊긴 스레드에서 저를 멘션만 하기",
  "Mention me and write only the command.\n• `!help` See the commands you can use (only you see this)\n• `!status` See what I'm doing now (only you see this)\n• `!mute` / `!unmute` Keep quiet in this thread / answer again\n• `!restart` Forget the conversation so far and start over (saved work files stay)\n• Carry on with work that was cut off: mention me with nothing else in its thread",
  "私をメンションして、コマンドだけを書いてください。\n• `!help` 使えるコマンドを見る（自分にだけ表示されます）\n• `!status` 今何をしているかを見る（自分にだけ表示されます）\n• `!mute` / `!unmute` このスレッドで静かにする / また答える\n• `!restart` これまでの会話を忘れて最初からやり直す（保存済みの作業ファイルはそのままです）\n• 途切れた作業を続ける: 作業が途切れたスレッドで、私をメンションだけする",
);

/** Work in a session: that it stands still, stopped, ended or could not be kept. */
export const WORK_LINES = {
  "turn.cut": ask({
    on: "turn.cut",
    sign: "stopped",
    to: "thread",
    act: "button",
    until: "cut_turn_goes_on",
    emptied: "stopped",
    says: {
      workerGone: {
        decide: unknown(
          say(
            "답이 중간에 끊겼습니다.",
            "My answer was cut off partway.",
            "回答が途中で途切れました。",
          ),
          "The worker went without a word.",
        ),
        effect: say(
          "이미 된 일이 있는지 확인한 뒤 [이어서 하기]를 눌러 주세요.",
          "Check what was already done, then press [Continue].",
          "すでに行われたことがないか確認してから、[続きから進める]を押してください。",
        ),
      },
      ownershipLost: {
        decide: say(
          "서버 연결이 끊겨 작업이 멈췄습니다.",
          "The connection to the server dropped, so the work stopped.",
          "サーバーとの接続が切れ、作業が止まりました。",
        ),
        effect: say(
          "마지막 저장 뒤의 일을 확인한 뒤 [이어서 하기]를 눌러 주세요.",
          "Check what was done after the last save, then press [Continue].",
          "最後の保存の後に行ったことを確認してから、[続きから進める]を押してください。",
        ),
      },
      storageUnavailable: {
        emptied: "notDone",
        decide: say(
          "저장 서버에 닿지 못해 이 요청에서 바뀐 파일을 저장하지 못했습니다.",
          "The storage server couldn't be reached, so files changed in this request weren't saved.",
          "保存サーバーに接続できず、この依頼で変更したファイルを保存できませんでした。",
        ),
        effect: say(
          "[이어서 하기]를 누르면 이 요청부터 다시 합니다.",
          "Press [Continue] to pick it up again from this request.",
          "[続きから進める]を押すと、この依頼からやり直します。",
        ),
      },
      cutTurnGaveUp: {
        decide: unknown(
          say(
            "작업이 끊겨 다시 시도했지만 잇지 못했습니다.",
            "The work was cut off, and trying again didn't get it going.",
            "作業が途切れ、再試行しましたが続けられませんでした。",
          ),
          "Each try ended the way the first did.",
        ),
        effect: say(
          "[이어서 하기]를 누르면 이 요청부터 다시 합니다.",
          "Press [Continue] to pick it up again from this request.",
          "[続きから進める]を押すと、この依頼からやり直します。",
        ),
      },
      cutRoutineOfGuest: {
        until: "work_goes_on",
        decide: unknown(
          say(
            "게스트가 마지막으로 저장한 루틴의 작업이 끊겼습니다.",
            "Work of a routine a guest last saved was cut off.",
            "ゲストが最後に保存したルーティンの作業が途切れました。",
          ),
          "The worker went without a word.",
        ),
        effect: say(
          "내용을 확인한 뒤 [이어서 하기]를 눌러 주세요.",
          "Check what it does, then press [Continue].",
          "内容を確認してから、[続きから進める]を押してください。",
        ),
      },
      cutRoutineUnconfirmed: {
        until: "work_goes_on",
        decide: unknown(
          say(
            "멤버로 확인되지 않은 사람이 마지막으로 저장한 루틴의 작업이 끊겼습니다.",
            "Work of a routine last saved by someone not confirmed to be a member was cut off.",
            "メンバーと確認できていない人が最後に保存したルーティンの作業が途切れました。",
          ),
          "The worker went without a word.",
        ),
        effect: say(
          "내용을 확인한 뒤 [이어서 하기]를 눌러 주세요.",
          "Check what it does, then press [Continue].",
          "内容を確認してから、[続きから進める]を押してください。",
        ),
      },
      startFresh: {
        act: "write",
        until: "work_goes_on",
        decide: unknown(
          say(
            "답하기 전에 작업이 끊겼습니다.",
            "The work was cut off before I could answer.",
            "回答する前に作業が途切れました。",
          ),
          "The worker went without a word.",
        ),
        effect: say(
          "이 스레드에 이어서 말하면 새로 시작합니다.",
          "Write in this thread and I'll start again.",
          "このスレッドに続けて書くと、新しく始めます。",
        ),
      },
    },
  }),

  turnStalled: ask({
    on: "turn.stalled",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "turnStopped",
    says: {
      turnStalled: {
        decide: say(
          "오래 진행이 없어 이번 작업을 멈췄습니다.",
          "This made no progress for too long, so it was stopped.",
          "長い間進みがなかったため、今回の作業を止めました。",
        ),
        effect: say(
          "이어서 하려면 답글을 남겨 주세요.",
          "Reply to carry on.",
          "続けるには返信してください。",
        ),
      },
    },
  }),

  "work.paused": ask({
    on: "session.paused",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "session_goes_on",
    emptied: "stopped",
    says: {
      workPaused: {
        decide: say(
          "이 작업은 일시 정지되어 있습니다.",
          "This task is paused.",
          "この作業は一時停止しています。",
        ),
        effect: RESUME_ON_WEB,
      },
      workPausedAwaitingInput: {
        act: "request",
        decide: say(
          "답을 기다리다 일시 정지됐습니다.",
          "This task paused while waiting for an answer.",
          "この作業は回答を待ったまま一時停止しました。",
        ),
        effect: say(
          "웹의 세션에서 요청에 답하면 이어집니다.",
          "It goes on once the request is answered in its session on the web.",
          "Webのセッションでリクエストに答えると続きます。",
        ),
      },
      workPausedEmergencyStop: {
        decide: say(
          "에이전트를 긴급 정지할 때 이 작업도 일시 정지됐습니다.",
          "This task was paused when the agent was emergency-stopped.",
          "エージェントを緊急停止したときに、この作業も一時停止しました。",
        ),
        effect: RESUME_ON_WEB,
      },
      workPausedHeavyTokenUse: {
        act: "button",
        decide: say(
          "토큰을 많이 써서 멈췄습니다.",
          "This task paused after using a lot of tokens.",
          "多くのトークンを使ったため停止しました。",
        ),
        effect: say(
          "계속하려면 눌러 주세요.",
          "Press Continue to keep going.",
          "続けるにはボタンを押してください。",
        ),
      },
      outsidePaused: {
        decide: say(
          "이 작업이 일시 정지됐습니다.",
          "This task was paused.",
          "この作業は一時停止されました。",
        ),
        effect: RESUME_ON_WEB,
      },
      outsidePausedBy: {
        decide: say(
          "{name} 님이 이 작업을 일시 정지했습니다.",
          "{name} paused this task.",
          "{name}さんがこの作業を一時停止しました。",
        ),
        effect: RESUME_ON_WEB,
      },
      workStopped: {
        act: "write",
        decide: say(
          "이 작업은 멈춰 있습니다.",
          "This task is stopped.",
          "この作業は停止しています。",
        ),
        effect: say(
          "이어서 하려면 저를 멘션하거나 웹에서 다시 시작해 주세요.",
          "To carry on, mention me or resume it on the web.",
          "続けるには、私をメンションするか、Webで再開してください。",
        ),
      },
    },
  }),

  "pause.failed": ask({
    on: "session.pause_failed",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      outsidePauseFailed: {
        decide: say(
          "작업을 저장하지 못해 일시 정지하지 못했고, 하던 일이 끊겼습니다.",
          "The work couldn't be saved, so it was cut off instead of paused.",
          "作業を保存できず、一時停止できないまま途中で途切れました。",
        ),
        effect: WRITE_TO_GO_ON,
      },
      outsidePauseBlocked: {
        act: "open",
        until: "session_goes_on",
        emptied: "gone",
        decide: say(
          "작업을 저장하지 못해 일시 정지하지 못했습니다.",
          "The work couldn't be saved, so it couldn't be paused.",
          "作業を保存できず、一時停止できませんでした。",
        ),
        effect: say(
          "이어 가려면 웹에서 확인해 주세요.",
          "Check it on the web before it goes on.",
          "続けるには、Webで確認してください。",
        ),
      },
    },
  }),

  "model.removed": ask({
    on: "session.model_removed",
    sign: "stopped",
    to: "thread",
    act: { by: "owner" },
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "model.removed": {
        of: {
          model_removed: {
            decide: say(
              "쓰던 모델 {model}이(가) 연결의 사용할 모델에서 빠져 멈췄습니다.",
              "The model {model} was taken off its connection's models in use, so this stopped.",
              "使っていたモデル {model} が接続の「使用するモデル」から外れたため、止まりました。",
            ),
            effect: say(
              "워크스페이스 오너가 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 메시지를 다시 보내 주세요.",
              "Send your message again once a workspace owner turns it back on or the agent uses another model.",
              "ワークスペースオーナーがモデルを再びオンにするか、エージェントのモデルを変えてから、もう一度メッセージを送ってください。",
            ),
          },
          connection_removed: {
            decide: say(
              "모델 {model}을(를) 쓰던 연결이 꺼지거나 없어져 멈췄습니다.",
              "The connection that served the model {model} is off or gone, so this stopped.",
              "モデル {model} の接続がオフになったかなくなったため、止まりました。",
            ),
            effect: say(
              "워크스페이스 오너가 연결을 되살리거나, 에이전트 설정에서 다른 연결을 고른 뒤 새 세션을 시작해 주세요.",
              "Ask a workspace owner to restore it, or choose another connection for the agent and start a new session.",
              "ワークスペースオーナーに接続を戻してもらうか、エージェントの設定で別の接続を選んでから新しいセッションを始めてください。",
            ),
          },
        },
      },
    },
  }),

  "save.waits": ask({
    on: "save.waits",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "cut_turn_goes_on",
    emptied: "stopped",
    says: {
      "save.waits": {
        decide: say(
          "작업이 끊겨 바깥에 한 일이 됐는지 확인하지 못했습니다: {doing}.",
          "I was cut off and couldn't confirm whether this went through: {doing}.",
          "作業が途切れ、外部に行ったことが反映されたか確認できませんでした: {doing}。",
        ),
        effect: say(
          "확인한 뒤 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 가고, 그 뒤에 바꾼 파일은 남아 있지 않습니다.",
          "Check it and write here, and I go on from the last save ({time}); files changed after that are gone.",
          "確認してからこのスレッドに書き込むと最後の保存（{time}）から続けますが、その後に変更したファイルは残っていません。",
        ),
      },
    },
  }),

  "save.dropped": ask({
    on: "save.dropped",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "save.dropped": {
        of: {
          saves_failing: fromLastSave(LEFT_FOR.saves_failing),
          session_limit: fromLastSave(LEFT_FOR.session_limit),
          model_removed: fromLastSave(LEFT_FOR.model_removed),
          worker_replaced: fromLastSave(LEFT_FOR.worker_replaced),
          server_stopped: fromLastSave(LEFT_FOR.server_stopped),
          saves_failing_never: fromNothing(LEFT_FOR.saves_failing),
          session_limit_never: fromNothing(LEFT_FOR.session_limit),
          model_removed_never: fromNothing(LEFT_FOR.model_removed),
          worker_replaced_never: fromNothing(LEFT_FOR.worker_replaced),
          server_stopped_never: fromNothing(LEFT_FOR.server_stopped),
        },
      },
    },
  }),

  "save.held_by_shutdown": ask({
    on: "session.shutdown_held",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "save.held_by_shutdown": {
        decide: say(
          "서버가 거듭 내려가 스스로 이어 가기를 멈췄습니다.",
          "Servers kept shutting down, so I stopped carrying on by myself.",
          "サーバーの停止が続いたため、自動の再開を止めました。",
        ),
        effect: say(
          "이 스레드에 답하면 하던 곳에서 이어 갑니다.",
          "Reply in this thread and I go on from where I was.",
          "このスレッドに返信すると、中断したところから続けます。",
        ),
      },
    },
  }),

  "save.unsaved_by_shutdown": result({
    on: "save.shutdown",
    sign: "not_done",
    to: "thread",
    emptied: "notSaved",
    says: {
      "save.unsaved_by_shutdown": {
        reason: say(
          "서버가 내려가 하던 작업을 저장하지 못했습니다.",
          "The server shut down, so the work in progress couldn't be saved.",
          "サーバーが停止し、実行中の作業を保存できませんでした。",
        ),
        next: say(
          "마지막 저장 뒤의 변경은 남지 않았을 수 있습니다.",
          "Changes made after the last save may be gone.",
          "最後の保存の後の変更は残っていない可能性があります。",
        ),
      },
    },
  }),

  "save.restored": result({
    on: "save.restored",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      "save.fell_back": {
        of: {
          earlier_save: {
            done: say(
              "마지막 저장을 되살리지 못해 그 전 저장에서 이어 갑니다.",
              "The last save couldn't be restored, so this goes on from the one before it.",
              "最後の保存を復元できなかったため、その前の保存から続けます。",
            ),
            next: say(
              "그 뒤에 바뀐 파일과 에이전트가 기억하던 대화는 남아 있지 않습니다.",
              "Files changed since then, and what the agent remembered since then, are gone.",
              "その後に変わったファイルと、エージェントが覚えていた会話は残っていません。",
            ),
          },
          last_save: {
            done: say(
              "마지막 저장({time})부터 이어서 했습니다.",
              "I went on from the last save ({time}).",
              "最後の保存（{time}）から続けました。",
            ),
            next: FILES_SINCE_GONE,
          },
          stopped: {
            done: say(
              "긴급 정지로 끊겨 마지막 저장({time})부터 이어서 했습니다.",
              "An emergency stop cut me off, so I went on from the last save ({time}).",
              "緊急停止で中断されたため、最後の保存（{time}）から続けました。",
            ),
            next: FILES_SINCE_GONE,
          },
          stopped_never: {
            done: say(
              "긴급 정지로 끊겼을 때 저장된 것이 없어 새로 시작했습니다.",
              "An emergency stop cut me off before anything was saved, so I made a new start.",
              "緊急停止で中断されたとき、保存されたものがなかったため新しく始めました。",
            ),
            next: say(
              "그 전에 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
              "I don't remember the work before it, and the files I changed may be gone.",
              "それまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
            ),
          },
        },
      },
      "save.not_restored": {
        of: {
          paths: {
            sign: "not_done",
            emptied: "notRestored",
            reason: say(
              "저장에 담기지 않아 되살리지 못한 것이 있습니다: {list}.",
              "Some of the workspace isn't in the save and couldn't be brought back: {list}.",
              "保存に含まれず、元に戻せなかったものがあります: {list}。",
            ),
            next: say(
              "필요하면 다시 만들어 주세요.",
              "Make them again if they are needed.",
              "必要な場合は作り直してください。",
            ),
          },
          stashes: {
            sign: "not_done",
            emptied: "notRestored",
            reason: say(
              "되살리지 못한 stash가 있습니다: {list}.",
              "Some stash entries couldn't be brought back: {list}.",
              "元に戻せなかったstashがあります: {list}。",
            ),
            next: say(
              "필요하면 다시 만들어 주세요.",
              "Make them again if they are needed.",
              "必要な場合は作り直してください。",
            ),
          },
        },
      },
      "save.replaced": {
        of: {
          merged: {
            done: say(
              "시작한 커밋이 저장소에서 없어져 바꾼 것을 브랜치의 지금 코드에 합쳤습니다.",
              "The commit this started from is gone from the repository, so its changes were merged onto the branch as it is now.",
              "開始時のコミットがリポジトリになくなったため、変更をブランチの今のコードに合わせました。",
            ),
          },
          check: {
            done: say(
              "시작한 커밋이 저장소에서 없어져 바꾼 것을 브랜치의 지금 코드에 합쳤습니다.",
              "The commit this started from is gone from the repository, so its changes were merged onto the branch as it is now.",
              "開始時のコミットがリポジトリになくなったため、変更をブランチの今のコードに合わせました。",
            ),
            next: say(
              "확인해 주세요: {left}.",
              "Please check: {left}.",
              "確認してください: {left}。",
            ),
          },
        },
      },
    },
  }),

  "save.failing": result({
    on: "save.failing",
    sign: "your_turn",
    to: "thread",
    emptied: "gone",
    until: "saved",
    goes: true,
    says: {
      "save.limit": {
        of: {
          workspace: overLimit(
            say(
              "저장본이 {limit}를 넘어",
              "The saved workspace is over {limit}",
              "保存データが{limit}を超えたため",
            ),
            FREE_LARGE,
          ),
          bundle: overLimit(
            say(
              "커밋 묶음이 {limit}를 넘어",
              "The commits are over {limit}",
              "コミットのまとまりが{limit}を超えたため",
            ),
            FREE_LARGE,
          ),
          file: overLimit(
            say(
              "{limit}를 넘는 파일이 있어",
              "One file is over {limit}",
              "{limit}を超えるファイルがあるため",
            ),
            FREE_LARGE,
          ),
          tracked_changes: overLimit(
            say(
              "지난 저장 뒤 바뀐 파일이 {limit}를 넘어",
              "The files changed since the last save are over {limit}",
              "前回の保存の後に変わったファイルが{limit}を超えたため",
            ),
            FREE_LARGE,
          ),
          untracked_files: overLimit(
            say(
              "추적하지 않는 파일이 {limit}개를 넘어",
              "There are more than {limit} untracked files",
              "追跡していないファイルが{limit}個を超えたため",
            ),
            say(
              "그 파일을 지우거나 .gitignore에 넣어 주세요.",
              "Delete them or list them in .gitignore.",
              "そのファイルを削除するか、.gitignoreに入れてください。",
            ),
          ),
        },
      },
      "save.failing": { of: SAVES_FAIL },
      "save.turn_waits": {
        until: "saved_or_over",
        of: {
          saves: {
            until: "saved_or_over",
            reason: say(
              "앞선 작업을 아직 저장하지 못해 기다리고 있으며, 저장되면 시작합니다.",
              "The work before this isn't saved yet, so this waits and starts once it is.",
              "これまでの作業をまだ保存できていないため待っており、保存でき次第始めます。",
            ),
            next: say(
              "기다리지 않으려면 저를 멘션하고 `!restart`를 써 주세요(저장하지 못한 일은 사라질 수 있습니다).",
              "To start without waiting, mention me with `!restart` (what isn't saved may be lost).",
              "待たずに始めるには、私をメンションして`!restart`と書いてください（保存できていない作業は失われることがあります）。",
            ),
          },
          stuck: {
            until: "saved_or_over",
            reason: say(
              "앞선 작업을 저장할 수 없어 시작하지 못하고 있습니다.",
              "The work before this can't be saved, so this can't start.",
              "これまでの作業を保存できないため、始められていません。",
            ),
            next: say(
              "계속하려면 저를 멘션하고 `!restart`를 써 주세요(저장하지 못한 일은 사라질 수 있습니다).",
              "To go on, mention me with `!restart` (what isn't saved may be lost).",
              "続けるには、私をメンションして`!restart`と書いてください（保存できていない作業は失われることがあります）。",
            ),
          },
        },
      },
    },
  }),

  "session.runtime_retired": ask({
    on: "session.runtime_retired",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "session.runtime_retired": {
        decide: say(
          "저장을 되살릴 실행 환경이 철회되어 세션이 멈췄습니다.",
          "The environment that restores this session's save was retracted, so the session stopped.",
          "保存を復元できる実行環境が撤回されたため、セッションが止まりました。",
        ),
        effect: say(
          "서버 운영자가 새로 넣으면 되살릴 수 있고, 웹에서 저장 없이 이어 가거나 닫을 수도 있습니다.",
          "It can be restored once the server's operator adds a fixed one, or go on without the save or be closed on the web.",
          "サーバーの運用者が修正版を入れると復元でき、Webで保存なしで続けるか閉じることもできます。",
        ),
      },
    },
  }),

  "session.worker_outdated": ask({
    on: "session.worker_outdated",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "session.worker_outdated": {
        decide: say(
          "이 세션을 이을 worker가 하루 동안 없어 멈췄습니다.",
          "No worker that can take this session on was there for a day, so it stopped.",
          "このセッションを続けられるworkerが1日なかったため、止まりました。",
        ),
        effect: say(
          "서버 운영자가 worker를 업데이트한 뒤 세션을 열어 이어 갈 방법을 골라 주세요.",
          "Once the server's operator updates the workers, open the session and choose how it goes on.",
          "サーバーの運用者がworkerを更新したら、セッションを開いて続け方を選んでください。",
        ),
      },
    },
  }),

  "transcript.full": ask({
    on: "session.record_full",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "transcript.full": {
        decide: say(
          "대화 기록이 가득 차 이 세션은 더 이어 갈 수 없습니다.",
          "The conversation's record is full, so this session can't go on.",
          "会話の記録がいっぱいになったため、このセッションはこれ以上続けられません。",
        ),
        effect: say(
          `새 세션을 열거나 웹에서 [${RECOVERY_LABELS.ko.startFresh}]을 눌러 이어 가 주세요.`,
          `Open a new session, or press [${RECOVERY_LABELS.en.startFresh}] on the web.`,
          `新しいセッションを開くか、Webで[${RECOVERY_LABELS.ja.startFresh}]を押してください。`,
        ),
      },
    },
  }),

  "transcript.near_full": result({
    on: "session.record_near_full",
    sign: "your_turn",
    to: "thread",
    emptied: "gone",
    says: {
      "transcript.near_full": {
        done: say(
          "대화 기록이 담을 수 있는 크기의 80%를 넘었습니다.",
          "The conversation's record is past 80% of what it may hold.",
          "会話の記録が入る大きさの80%を超えました。",
        ),
        next: say(
          "다음 일은 새 세션에서 맡겨 주세요.",
          "Please ask for the next task in a new session.",
          "次の作業は新しいセッションで依頼してください。",
        ),
      },
    },
  }),

  "repository.base_refused": ask({
    on: "session.base_refused",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "work_goes_on",
    emptied: "stopped",
    says: {
      "repository.base_refused": {
        of: {
          own: {
            decide: say(
              "저장소에 접근할 수 없어 세션을 이어 가지 못합니다.",
              "The repository can't be reached, so the session can't go on.",
              "リポジトリにアクセスできないため、セッションを続けられません。",
            ),
            effect: say(
              `접근 권한을 되돌린 뒤 웹에서 [${RECOVERY_LABELS.ko.retryRestore}]를 눌러 주세요.`,
              `Give the access back, then press [${RECOVERY_LABELS.en.retryRestore}] on the web.`,
              `アクセス権を戻してから、Webで[${RECOVERY_LABELS.ja.retryRestore}]を押してください。`,
            ),
          },
          attached: {
            decide: say(
              "이 세션에 붙인 저장소 `{repository}`에 접근할 수 없어 세션을 이어 가지 못합니다.",
              "`{repository}`, a repository attached to this session, can't be reached, so it can't go on.",
              "このセッションに追加したリポジトリ`{repository}`にアクセスできないため、続けられません。",
            ),
            effect: say(
              `접근 권한을 되돌린 뒤 웹에서 [${RECOVERY_LABELS.ko.retryRestore}]를 눌러 주세요.`,
              `Give the access back, then press [${RECOVERY_LABELS.en.retryRestore}] on the web.`,
              `アクセス権を戻してから、Webで[${RECOVERY_LABELS.ja.retryRestore}]を押してください。`,
            ),
          },
        },
      },
    },
  }),

  "repository.setup_stopped": result({
    on: "session.commands_stopped",
    sign: "not_done",
    to: "thread",
    emptied: "setupStopped",
    says: {
      "repository.setup_stopped": {
        reason: say(
          "{name} 저장소의 명령이 세 번 연속 실패해 이 세션에서는 건너뜁니다.",
          "The commands of {name} failed three times in a row, so this session skips them.",
          "{name}リポジトリのコマンドが3回続けて失敗したため、このセッションでは省きます。",
        ),
        next: say(
          "다시 실행하려면 설정 파일을 고치거나 새 세션을 열어 주세요.",
          "To run them again, fix the settings file or open a new session.",
          "もう一度実行するには、設定ファイルを直すか新しいセッションを開いてください。",
        ),
      },
    },
  }),

  "session.settings_kept": result({
    on: "session.settings_kept",
    sign: "not_done",
    to: "thread",
    emptied: "settingsKept",
    says: {
      "session.settings_kept": {
        of: {
          engine_changed: kept(
            say(
              "새 설정은 다른 엔진으로 돌아",
              "the new settings run on another engine",
              "新しい設定は別のエンジンで動くため",
            ),
          ),
          connection_missing: kept(
            say(
              "새 설정의 모델 연결이 꺼졌거나 없어",
              "their model connection is off or gone",
              "新しい設定のモデル接続がオフか、なくなっているため",
            ),
          ),
          model_removed: kept(
            say(
              "새 설정의 모델이 연결의 사용할 모델에서 빠져",
              "their model is off its connection's models in use",
              "新しい設定のモデルが接続の「使用するモデル」から外れているため",
            ),
          ),
          runtime_unshipped: kept(
            say(
              "새 설정의 런타임 버전을 지금 worker 이미지가 싣지 않아",
              "the worker images don't ship their runtime version",
              "新しい設定のランタイムのバージョンが今のworkerイメージに入っていないため",
            ),
          ),
          credential_unbound: kept(
            say(
              "새 설정이 쓰는 자격 증명이 에이전트에 연결되지 않아",
              "a credential they use is not bound to the agent",
              "新しい設定が使う認証情報がエージェントに紐づいていないため",
            ),
          ),
          caller_limited: kept(
            say(
              "세션을 시작했거나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막아",
              "the caller limit of who started the session or sent a waiting message blocks them",
              "セッションを開始した人か待機中のメッセージを送った人の呼び出し元制限が新しい設定を妨げているため",
            ),
          ),
          spec_unverified: kept(
            say(
              "새 설정을 확인하지 못해",
              "they couldn't be verified",
              "新しい設定を確認できなかったため",
            ),
          ),
          skills_unresolved: kept(
            say(
              "새 설정의 스킬을 실을 수 없어",
              "their skills can't be loaded",
              "新しい設定のスキルを読み込めないため",
            ),
          ),
        },
      },
    },
  }),

  "session.seat_stopped": result({
    on: "session.seat_lost",
    sign: "stopped",
    to: "thread",
    emptied: "backgroundStopped",
    says: {
      "session.seat_stopped": {
        reason: say(
          "배경 작업이 끝나기 전에 멈췄습니다.",
          "The background work stopped before it finished.",
          "バックグラウンド作業は終わる前に止まりました。",
        ),
        next: say(
          "필요하면 다시 띄워 달라고 요청해 주세요.",
          "Ask me to start it again if you still need it.",
          "必要な場合は、もう一度起動するよう依頼してください。",
        ),
      },
    },
  }),

  needsPersonRecovery: ask({
    on: "session.recovery",
    sign: "your_turn",
    to: "thread",
    act: "open",
    until: "session_goes_on",
    emptied: "gone",
    says: {
      needsPersonRecovery: {
        decide: say(
          "작업을 어떻게 이어 갈지 정해 주세요.",
          "Please decide how this task goes on.",
          "作業をどう続けるか決めてください。",
        ),
        effect: say(
          "세션에서 정하면 이어집니다.",
          "It goes on once you decide in the session.",
          "セッションで決めると続きます。",
        ),
      },
    },
  }),
  needsPersonInput: ask({
    on: "session.needs_input",
    sign: "your_turn",
    to: "thread",
    act: "open",
    until: "turn_answered",
    emptied: "gone",
    says: {
      needsPersonInput: {
        decide: say(
          "답이 필요한 요청이 있습니다.",
          "A request is waiting for your answer.",
          "回答が必要なリクエストがあります。",
        ),
        effect: say(
          "세션에서 답하면 이어집니다.",
          "It goes on once you answer it in the session.",
          "セッションで回答すると続きます。",
        ),
      },
    },
  }),
  "input.held": ask({
    on: "session.input_held",
    sign: "stopped",
    to: "thread",
    act: "open",
    until: "session_goes_on",
    emptied: "stopped",
    says: {
      workPausedInputHeld: {
        decide: say(
          "작업이 답을 기다리며 멈춰 있어 이 메시지를 받아 두었습니다.",
          "This task is paused waiting for an answer, so I've kept this message.",
          "作業が回答を待って停止しているため、このメッセージをお預かりしています。",
        ),
        effect: say(
          "웹의 세션에서 요청에 답하면 이어서 처리합니다.",
          "I take it once the request is answered in its session on the web.",
          "Webのセッションでリクエストに答えると、続けて処理します。",
        ),
      },
    },
  }),
  workWaitsInputHeld: answer({
    on: "session.input_kept",
    sign: "waiting",
    to: "one",
    says: {
      workWaitsInputHeld: {
        done: say(
          "메시지를 받아 두었습니다.",
          "I've kept this message.",
          "このメッセージをお預かりしました。",
        ),
        next: say(
          "위의 승인이나 답 요청에 답하면 이어서 처리합니다.",
          "I take it once the request above is approved or answered.",
          "上の承認か回答のリクエストに答えると、続けて処理します。",
        ),
      },
    },
  }),

  botTalkWaitsForPerson: ask({
    on: "bot.talked_long",
    sign: "stopped",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "gone",
    says: {
      botTalkWaitsForPerson: {
        decide: say(
          "봇과 진전 없이 주고받아 여기서 기다립니다.",
          "A bot and I were going back and forth with no progress, so I'll wait here.",
          "ボットと進展のないやり取りが続いたため、ここで待ちます。",
        ),
        effect: say(
          "사람이 이 스레드에 글을 쓰면 이어 갑니다.",
          "I carry on once a person writes in this thread.",
          "人がこのスレッドに書き込むと続けます。",
        ),
      },
    },
  }),

  "cleanup.soon": ask({
    on: "session.cleanup",
    sign: "your_turn",
    to: "thread",
    act: "write",
    until: "cleanup_over",
    emptied: "gone",
    says: {
      cleanupNoticeSession: {
        decide: say(
          "{days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다.",
          "This session hasn't been used for {days} days, so its record and files are set to be deleted.",
          "{days}日間使われていないため、このセッションの記録とファイルが削除される予定です。",
        ),
        effect: say(
          "{time} 전에 이 스레드에 글을 쓰거나 워크스페이스 오너가 콘솔에서 대화를 숨기면 지우지 않습니다.",
          "They stay if someone writes here before {time} or a workspace owner hides this conversation in the console.",
          "{time}までにこのスレッドに書き込むか、ワークスペースオーナーがコンソールで会話を非表示にすると削除しません。",
        ),
      },
      cleanupNoticeOwn: {
        decide: say(
          "{days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다.",
          "This session hasn't been used for {days} days, so its record and files are set to be deleted.",
          "{days}日間使われていないため、このセッションの記録とファイルが削除される予定です。",
        ),
        effect: say(
          "{time} 전에 여기에 글을 쓰거나 콘솔에서 대화를 숨기면 지우지 않습니다.",
          "They stay if you write here before {time} or hide this conversation in the console.",
          "{time}までにここに書き込むか、コンソールで会話を非表示にすると削除しません。",
        ),
      },
    },
  }),

  "work.stopped": result({
    on: "turn.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "stopped",
    says: {
      sessionStopped: {
        done: say(
          "요청하신 대로 작업을 멈췄습니다.",
          "I stopped the task as you asked.",
          "ご依頼どおり作業を止めました。",
        ),
        next: MENTION_TO_GO_ON,
      },
      sessionStoppedQueued: {
        done: say(
          "요청하신 대로 작업을 멈췄고, 기다리던 메시지 {count}개도 처리하지 않았습니다.",
          "I stopped the task as you asked; {count} waiting messages were not processed either.",
          "ご依頼どおり作業を止め、待っていた{count}件のメッセージも処理していません。",
        ),
        next: MENTION_TO_GO_ON,
      },
      taskStoppedBeforeStart: {
        done: say(
          "요청하신 대로 시작하기 전에 멈추고 닫았습니다.",
          "I stopped and closed the task before it started, as you asked.",
          "ご依頼どおり、始める前に止めて閉じました。",
        ),
        next: ASK_AS_NEW,
      },
      taskStoppedBeforeStartQueued: {
        done: say(
          "요청하신 대로 시작하기 전에 닫았고, 기다리던 메시지 {count}개도 처리하지 않았습니다.",
          "I closed the task before it started, as you asked; {count} waiting messages were not processed either.",
          "ご依頼どおり始める前に閉じ、待っていた{count}件のメッセージも処理していません。",
        ),
        next: ASK_AS_NEW,
      },
      turnStopped: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 하던 작업만 멈췄습니다.",
          "I stopped only what was running, as you asked.",
          "ご依頼どおり、実行中の作業だけを止めました。",
        ),
        next: MAY_MOVE_AGAIN,
      },
      turnStoppedQueued: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다.",
          "I stopped as you asked; {count} of your waiting messages will not be processed.",
          "ご依頼どおり止め、お送りいただいたうち待っていた{count}件は処理しません。",
        ),
        next: MAY_MOVE_AGAIN,
      },
      sessionStoppedOthersWait: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 하던 작업을 멈췄습니다.",
          "I stopped what was running, as you asked.",
          "ご依頼どおり実行中の作業を止めました。",
        ),
        next: GOES_ON_WITH_OTHERS,
      },
      sessionStoppedQueuedOthersWait: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다.",
          "I stopped as you asked; {count} of your waiting messages will not be processed.",
          "ご依頼どおり止め、お送りいただいたうち待っていた{count}件は処理しません。",
        ),
        next: GOES_ON_WITH_OTHERS,
      },
      outsideInterrupted: {
        emptied: "turnStopped",
        done: say(
          "지금 하던 일만 멈췄습니다.",
          "Only the work in progress was stopped.",
          "実行中の処理だけを停止しました。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 다시 합니다.",
          "Write in this thread to go on.",
          "このスレッドに続けて書くと、また始めます。",
        ),
      },
      outsideInterruptedBy: {
        emptied: "turnStopped",
        done: say(
          "{name} 님이 지금 하던 일만 멈췄습니다.",
          "{name} stopped only the work in progress.",
          "{name}さんが実行中の処理だけを停止しました。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 다시 합니다.",
          "Write in this thread to go on.",
          "このスレッドに続けて書くと、また始めます。",
        ),
      },
      outsideInterruptedNext: {
        emptied: "own",
        done: say(
          "지금 하던 일만 멈췄습니다.",
          "Only the work in progress was stopped.",
          "実行中の処理だけを停止しました。",
        ),
      },
      outsideInterruptedNextBy: {
        emptied: "turnStopped",
        done: say(
          "{name} 님이 지금 하던 일만 멈췄습니다.",
          "{name} stopped only the work in progress.",
          "{name}さんが実行中の処理だけを停止しました。",
        ),
      },
      outsideStopped: {
        emptied: "own",
        reason: withheld(
          say(
            "이 작업에서 하던 일을 멈췄습니다.",
            "The work in progress on this task was stopped.",
            "この作業の実行中の処理を停止しました。",
          ),
          "Where it was stopped from is not told.",
        ),
        next: "none",
      },
      outsideSourceDeleted: {
        reason: say(
          "원래 글이 지워져 작업을 멈췄습니다.",
          "The original message was deleted, so this task was stopped.",
          "元のメッセージが削除されたため、この作業を停止しました。",
        ),
        next: say(
          "계속하려면 이 스레드가 아니라 새 글로 다시 부탁해 주세요.",
          "To go on, ask again in a new message, not in this thread.",
          "続けるには、このスレッドではなく新しいメッセージで依頼してください。",
        ),
      },
    },
  }),

  "work.ended": result({
    on: "session.ended",
    sign: "done",
    to: "thread",
    emptied: "ended",
    says: {
      outsideEnded: {
        emptied: "own",
        done: say(
          "이 작업이 끝났습니다.",
          "This task was ended.",
          "この作業は終了されました。",
        ),
      },
      outsideEndedBy: {
        done: say(
          "{name} 님이 이 작업을 끝냈습니다.",
          "{name} ended this task.",
          "{name}さんがこの作業を終了しました。",
        ),
      },
    },
  }),

  emergencyStop: result({
    on: "agent.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "own",
    says: {
      emergencyStop: {
        done: say(
          "에이전트 관리자나 워크스페이스 오너가 이 에이전트를 멈췄습니다.",
          "An agent manager or a workspace owner stopped this agent.",
          "エージェント管理者かワークスペースオーナーがこのエージェントを停止しました。",
        ),
      },
    },
  }),

  restarted: result({
    on: "session.restarted",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      restarted: {
        done: say(
          "새로 시작해, 저장한 파일은 그대로지만 앞 대화는 이어받지 않습니다.",
          "I started over: saved files stay, but the conversation so far isn't carried over.",
          "最初からやり直し、保存済みのファイルはそのままですが、これまでの会話は引き継ぎません。",
        ),
        next: say(
          "할 일을 이 스레드에 다시 써 주세요.",
          "Write what to do next in this thread.",
          "次にすることをこのスレッドにもう一度書いてください。",
        ),
      },
    },
  }),

  "answer.withheld": result({
    on: "turn.withheld",
    sign: "not_done",
    to: "thread",
    emptied: "notPosted",
    says: {
      "answer.withheld": {
        reason: say(
          "다른 대화에서 읽은 내용을 여기에 보여도 되는지 확인하지 못해 답을 올리지 않았습니다.",
          "I couldn't confirm that what I read in another conversation may be shown here, so I didn't post the answer.",
          "別の会話で読んだ内容をここに表示してよいか確認できなかったため、回答を投稿しませんでした。",
        ),
        next: say(
          "다시 물어봐 주세요.",
          "Please ask me again.",
          "もう一度聞いてください。",
        ),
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

  "command.help": answer({
    on: "command.help",
    sign: "note",
    to: "one",
    says: {
      commandHelp: { done: COMMANDS },
      commandHelpStop: {
        done: say(
          `${COMMANDS.ko}\n• 멈추기: 작업을 맡긴 사람이 그 스레드에 \`그만\`, \`멈춰\`, \`stop\` 중 하나만 쓰기`,
          `${COMMANDS.en}\n• Stop: the person who asked for a task writes only \`stop\` in its thread`,
          `${COMMANDS.ja}\n• 止める: 作業を依頼した人が、そのスレッドに\`止めて\`、\`やめて\`、\`stop\`のどれかだけを書く`,
        ),
      },
    },
  }),
  commandUnknown: answer({
    on: "command.unknown",
    sign: "not_done",
    to: "one",
    says: {
      commandUnknown: {
        reason: say(
          "모르는 명령입니다.",
          "I don't know that command.",
          "知らないコマンドです。",
        ),
        next: say(
          "`!help`로 쓸 수 있는 명령을 볼 수 있습니다.",
          "Write `!help` to see the ones you can use.",
          "`!help`で使えるコマンドを確認できます。",
        ),
      },
    },
  }),

  "stop.failed": answer({
    on: "turn.stop_failed",
    sign: "not_done",
    to: "one",
    says: {
      stopFailed: {
        reason: unknown(
          say(
            "작업을 멈추지 못했습니다.",
            "I couldn't stop the task.",
            "作業を止められませんでした。",
          ),
          "The stop was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 웹의 세션에서 확인해 주세요.",
          "Waiting messages may have been cancelled, so check its session on the web.",
          "待っていたメッセージは取り消された可能性があるため、Webのセッションで確認してください。",
        ),
      },
      stopGaveUp: {
        reason: unknown(
          say(
            "작업을 멈추지 못했습니다.",
            "I couldn't stop the task.",
            "作業を止められませんでした。",
          ),
          "The stop was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 잠시 뒤 다시 말해 주세요.",
          "Waiting messages may have been cancelled, so ask again in a moment.",
          "待っていたメッセージは取り消された可能性があるため、しばらくしてからもう一度伝えてください。",
        ),
      },
    },
  }),

  status: answer({
    on: "command.status",
    sign: "waiting",
    to: "one",
    says: {
      statusRunning: {
        done: say(
          "이번 작업은 {count}분째입니다.",
          "This has run for {count} min.",
          "今回の作業は{count}分目です。",
        ),
      },
      statusRetrying: {
        done: say(
          "다시 시도하는 중입니다({count}번째).",
          "Trying again (try {count}).",
          "もう一度試しています（{count}回目）。",
        ),
      },
      statusAnswering: {
        done: say(
          "지금 답을 만들고 있습니다.",
          "I'm writing an answer now.",
          "今、回答を作っています。",
        ),
      },
      statusStarting: {
        done: say("곧 시작합니다.", "Starting soon.", "まもなく始めます。"),
      },
      statusWaitingTurn: {
        done: say(
          "차례를 기다리고 있습니다({count}초째).",
          "Waiting for my turn ({count}s so far).",
          "順番を待っています（{count}秒目）。",
        ),
      },
      statusQueued: {
        done: say(
          "기다리는 글이 {count}개 있습니다.",
          "Messages waiting: {count}.",
          "待っているメッセージは{count}件です。",
        ),
      },
      statusLate: {
        done: say(
          "답이 늦어지고 있습니다.",
          "My reply is delayed.",
          "回答が遅れています。",
        ),
      },
      statusNeedsInput: {
        sign: "your_turn",
        done: say(
          "답이 필요한 요청이 {count}건 있습니다.",
          "Requests that need an answer: {count}.",
          "回答が必要なリクエストが{count}件あります。",
        ),
        next: say(
          "이 스레드의 카드나 웹에서 답해 주세요.",
          "Answer on the card in this thread or on the web.",
          "このスレッドのカードかWebで答えてください。",
        ),
      },
      statusCutOff: {
        sign: "stopped",
        done: say(
          "하던 작업이 끊겨 있습니다.",
          "The work I was on was cut off.",
          "途中の作業が途切れています。",
        ),
        next: say(
          "저를 멘션만 하면 마지막 저장부터 이어 갑니다.",
          "Mention me with nothing else and I go on from the last save.",
          "私をメンションだけすると、最後の保存から続けます。",
        ),
      },
      statusHeld: {
        sign: "stopped",
        done: say(
          "하던 작업이 끊겨 있습니다.",
          "The work I was on was cut off.",
          "途中の作業が途切れています。",
        ),
        next: say(
          "답하면 하던 곳에서 이어 갑니다.",
          "Reply and I go on from where I was.",
          "返信すると中断したところから続けます。",
        ),
      },
      statusWaitsAtSave: {
        sign: "stopped",
        done: say(
          "작업이 끊겨 있습니다.",
          "The work was cut off.",
          "作業が途中で途切れています。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다.",
          "Write in this thread and I go on from the last save ({time}).",
          "このスレッドに続けて書き込むと、最後の保存（{time}）から続けます。",
        ),
      },
      statusIdle: {
        sign: "note",
        done: say(
          "진행 중인 일이 없습니다.",
          "Nothing is running.",
          "動いている作業はありません。",
        ),
        next: say(
          "마지막 답은 {time}에 끝났습니다.",
          "The last answer ended at {time}.",
          "最後の回答は{time}に終わりました。",
        ),
      },
      statusNothing: {
        sign: "note",
        done: say(
          "진행 중인 일이 없습니다.",
          "Nothing is running.",
          "動いている作業はありません。",
        ),
      },
      statusMuted: {
        sign: "note",
        done: say(
          "이 스레드는 음소거되어 있습니다.",
          "This thread is muted.",
          "このスレッドはミュートされています。",
        ),
      },
    },
  }),
} as const;
