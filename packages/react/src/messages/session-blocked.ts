import { RECOVERY_LABELS } from "@werft-ai/contracts";

export const sessionBlockedKo = {
  "session.blocked.contextGap":
    "저장 지점이 덮지 못한 턴이 있어 복구 결정을 기다립니다.",
  "session.blocked.catalogMismatch":
    "모델 연결이나 저장소 설정이 바뀌어 실행할 수 없습니다.",
  "session.blocked.noWorkerImage":
    "이 엔진의 작업 이미지가 모두 내려져 실행할 수 없습니다.",
  "session.blocked.restoreFailed": "저장 지점에서 복원하지 못했습니다.",
  "session.blocked.remoteBaseRefused":
    "저장소에 접근할 수 없어서 복원하지 못했습니다. 바꾼 파일은 저장 지점에 그대로 있습니다.",
  "session.blocked.attachedBaseRefused":
    "이 세션에 붙인 저장소 {repository}에 접근할 수 없어서 복원하지 못했습니다. 바꾼 파일은 저장 지점에 그대로 있습니다.",
  "session.blocked.startupFailed": "작업 환경을 시작하지 못했습니다.",
  "session.blocked.retrying": "잠시 뒤 다시 시도합니다.",
  "session.blocked.reopening":
    "작업을 다시 여는 중입니다. 보낸 입력은 대기열에서 기다립니다.",
  "session.blocked.workerOutdated":
    "이 세션을 이을 수 있는 작업 이미지가 아직 없습니다.",
  "session.blocked.waitsForWorker":
    "생기면 저절로 이어집니다. 보낸 입력은 대기열에서 기다리고, 세션을 멈추거나 새로 시작할 수도 있습니다.",
  "session.blocked.needsDecision": "오너의 복구 결정을 기다립니다.",
  "session.blocked.transcriptLimit":
    "대화 기록이 한도를 넘어 새 턴을 받지 않습니다.",
  "session.blocked.sourceDeleted":
    "원본 Slack 메시지가 지워져 세션이 멈췄습니다.",
  "session.checkpointHeld.tooLarge":
    "작업 공간이 저장 지점의 크기 상한을 넘어 저장하지 못했습니다. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다. 커밋은 256 MiB까지만 저장되므로, 큰 파일을 커밋했다면 그 커밋도 되돌려야 합니다.",
  "session.checkpointHeld.failed":
    "작업 공간의 저장 지점을 남기지 못했습니다. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라집니다.",
  "session.recovery.unknown": "마지막 일이 어디까지 됐는지 알 수 없습니다",
  "session.recovery.unknown.hint":
    "실행 중에 연결이 끊겼습니다. 같은 일을 두 번 하지 않도록 멈춰 두었습니다. 결과를 확인한 뒤 고르세요.",
  "session.recovery.abandon": "그 일은 두고 이어 가기",
  "session.recovery.abandon.hint":
    "마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.",
  "session.recovery.startFresh": RECOVERY_LABELS.ko.startFresh,
  "session.recovery.startFresh.hint": "이전 대화 문맥이 빠집니다.",
  "session.recovery.retryRestore": RECOVERY_LABELS.ko.retryRestore,
  "session.recovery.retryRestore.hint":
    "열 수 있는 가장 최근 저장에서 이어 갑니다. 원인을 고친 뒤에 누르세요.",
} as const;

export const sessionBlockedEn: Record<keyof typeof sessionBlockedKo, string> = {
  "session.blocked.contextGap":
    "A turn ran that no checkpoint covers, so the session waits for a recovery decision.",
  "session.blocked.catalogMismatch":
    "Its model connection or repository settings changed, so it cannot run.",
  "session.blocked.noWorkerImage":
    "Every worker image for this engine was withdrawn, so it cannot run.",
  "session.blocked.restoreFailed":
    "The session could not be restored from its checkpoint.",
  "session.blocked.remoteBaseRefused":
    "The session could not be restored because its repository cannot be reached. The changed files are still in the checkpoint.",
  "session.blocked.attachedBaseRefused":
    "The session could not be restored because {repository}, a repository attached to it, cannot be reached. The changed files are still in the checkpoint.",
  "session.blocked.startupFailed": "The work environment could not start.",
  "session.blocked.retrying": "It will try again shortly.",
  "session.blocked.reopening":
    "Reopening the work. Messages you sent wait in the queue.",
  "session.blocked.workerOutdated":
    "There is no worker image yet that can take this session on.",
  "session.blocked.waitsForWorker":
    "It goes on by itself once there is one. Messages you sent wait in the queue, and you can also stop the session or start over.",
  "session.blocked.needsDecision": "It waits for an owner's recovery decision.",
  "session.blocked.transcriptLimit":
    "The conversation record is over its limit, so no new turn is taken.",
  "session.blocked.sourceDeleted":
    "The Slack message it came from was deleted, so the session stopped.",
  "session.checkpointHeld.tooLarge":
    "The workspace is over the checkpoint storage limit, so it could not be saved. If it still cannot be saved, the work stops and the changes that were not saved are lost. Delete large files or move them out of the workspace to free it. Commits are saved only up to 256 MiB, so a commit that added a large file has to be undone too.",
  "session.checkpointHeld.failed":
    "The workspace could not be saved to a checkpoint. If it still cannot be saved, the work stops and the changes that were not saved are lost.",
  "session.recovery.unknown": "It is unclear how far the last work got",
  "session.recovery.unknown.hint":
    "The connection dropped while it ran. It is held so nothing is done twice. Check the result, then choose.",
  "session.recovery.abandon": "Leave it and go on",
  "session.recovery.abandon.hint":
    "What it did after the last checkpoint needs checking.",
  "session.recovery.startFresh": RECOVERY_LABELS.en.startFresh,
  "session.recovery.startFresh.hint":
    "The earlier conversation context is left out.",
  "session.recovery.retryRestore": RECOVERY_LABELS.en.retryRestore,
  "session.recovery.retryRestore.hint":
    "Goes on from the latest save that opens. Press it once the cause is fixed.",
};

export const sessionBlockedJa: Record<keyof typeof sessionBlockedKo, string> = {
  "session.blocked.contextGap":
    "保存ポイントが記録していないターンがあるため、復旧の判断を待っています。",
  "session.blocked.catalogMismatch":
    "モデル接続またはリポジトリ設定が変わったため、実行できません。",
  "session.blocked.noWorkerImage":
    "このエンジンのワーカーイメージがすべて取り下げられたため、実行できません。",
  "session.blocked.restoreFailed": "保存ポイントから復元できませんでした。",
  "session.blocked.remoteBaseRefused":
    "リポジトリにアクセスできないため復元できませんでした。変更したファイルは保存ポイントに残っています。",
  "session.blocked.attachedBaseRefused":
    "このセッションに追加したリポジトリ {repository} にアクセスできないため復元できませんでした。変更したファイルは保存ポイントに残っています。",
  "session.blocked.startupFailed": "作業環境を起動できませんでした。",
  "session.blocked.retrying": "しばらくしてから再試行します。",
  "session.blocked.reopening":
    "作業を開き直しています。送った入力はキューで待っています。",
  "session.blocked.workerOutdated":
    "このセッションを続けられる作業イメージがまだありません。",
  "session.blocked.waitsForWorker":
    "用意できると自動で続きます。送った入力はキューで待っています。セッションを止めることも、最初からやり直すこともできます。",
  "session.blocked.needsDecision": "オーナーの復旧の判断を待っています。",
  "session.blocked.transcriptLimit":
    "会話記録が上限を超えたため、新しいターンを受け付けません。",
  "session.blocked.sourceDeleted":
    "元の Slack メッセージが削除されたため、セッションは停止しました。",
  "session.checkpointHeld.tooLarge":
    "作業スペースが保存ポイントの容量上限を超えたため、保存できませんでした。このまま保存できないと作業を止め、保存できなかった変更は失われます。大きなファイルを削除するか作業スペースの外へ移すと解放されます。コミットは 256 MiB までしか保存されないため、大きなファイルをコミットした場合はそのコミットも取り消す必要があります。",
  "session.checkpointHeld.failed":
    "作業スペースの保存ポイントを残せませんでした。このまま保存できないと作業を止め、保存できなかった変更は失われます。",
  "session.recovery.unknown": "最後の作業がどこまで進んだか分かりません",
  "session.recovery.unknown.hint":
    "実行中に接続が切れました。同じ作業を二度しないように止めています。結果を確認してから選んでください。",
  "session.recovery.abandon": "その作業は置いて続ける",
  "session.recovery.abandon.hint":
    "最後の保存ポイントより後に行ったことは確認が必要です。",
  "session.recovery.startFresh": RECOVERY_LABELS.ja.startFresh,
  "session.recovery.startFresh.hint":
    "これまでの会話の文脈は引き継がれません。",
  "session.recovery.retryRestore": RECOVERY_LABELS.ja.retryRestore,
  "session.recovery.retryRestore.hint":
    "開ける最新の保存から続けます。原因を直してから押してください。",
};
