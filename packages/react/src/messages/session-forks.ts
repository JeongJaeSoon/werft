/**
 * A session's forks both ways, its details tab and its rename. `{title}` is
 * where a link to the session stands.
 */
export const sessionForksKo = {
  "session.tabs.info": "상세",
  "session.fork.headFrom": "{title}에서 갈라짐",
  "session.fork.headFromHidden": "볼 수 없는 세션에서 갈라짐",
  "session.fork.hidden": "볼 수 없는 세션",
  "session.fork.checkpoint": "체크포인트 #{revision}",
  "session.fork.fromCheckpoint": "체크포인트 #{revision}에서",
  "session.fork.from": "갈라져 나온 곳",
  "session.fork.hiddenWhy":
    "볼 수 있는 권한이 없어 이름과 링크를 보이지 않습니다.",
  "session.fork.kids": "여기서 갈라진 세션",
  "session.fork.kidsOne": "여기서 갈라진 세션 {title}",
  "session.fork.kidsCount": "여기서 갈라진 세션 {count}개",
  "session.fork.kidsCountAtLeast": "여기서 갈라진 세션 {count}개 이상",
  "session.fork.kidMeta": "{time} · 체크포인트 #{revision}에서",
  "session.fork.pending":
    "비공개 채널 확인이 아직 끝나지 않아, 이 목록에 빠진 세션이 있을 수 있습니다.",
  "session.rename": "이름 바꾸기",
  "session.rename.label": "세션 제목",
  "session.rename.save": "저장",
  "session.rename.cancel": "취소",
  "session.rename.failed":
    "이름을 바꾸지 못해 원래 이름으로 돌렸습니다. 다시 시도해 주세요.",
} as const;

export const sessionForksEn: Record<keyof typeof sessionForksKo, string> = {
  "session.tabs.info": "Details",
  "session.fork.headFrom": "Forked from {title}",
  "session.fork.headFromHidden": "Forked from a session you cannot see",
  "session.fork.hidden": "A session you cannot see",
  "session.fork.checkpoint": "Checkpoint #{revision}",
  "session.fork.fromCheckpoint": "From checkpoint #{revision}",
  "session.fork.from": "Forked from",
  "session.fork.hiddenWhy":
    "You do not have access to it, so its name and link are not shown.",
  "session.fork.kids": "Forked from here",
  "session.fork.kidsOne": "Forked from here: {title}",
  "session.fork.kidsCount": "{count} sessions forked from here",
  "session.fork.kidsCountAtLeast": "{count} or more sessions forked from here",
  "session.fork.kidMeta": "{time} · from checkpoint #{revision}",
  "session.fork.pending":
    "Private channel checks are not done yet, so this list may miss some sessions.",
  "session.rename": "Rename",
  "session.rename.label": "Session title",
  "session.rename.save": "Save",
  "session.rename.cancel": "Cancel",
  "session.rename.failed":
    "The session could not be renamed, so its name is back as it was. Try again.",
};

export const sessionForksJa: Record<keyof typeof sessionForksKo, string> = {
  "session.tabs.info": "詳細",
  "session.fork.headFrom": "{title} から分岐",
  "session.fork.headFromHidden": "閲覧できないセッションから分岐",
  "session.fork.hidden": "閲覧できないセッション",
  "session.fork.checkpoint": "チェックポイント #{revision}",
  "session.fork.fromCheckpoint": "チェックポイント #{revision} から",
  "session.fork.from": "分岐元",
  "session.fork.hiddenWhy": "閲覧権限がないため、名前とリンクは表示しません。",
  "session.fork.kids": "ここから分岐したセッション",
  "session.fork.kidsOne": "ここから分岐したセッション {title}",
  "session.fork.kidsCount": "ここから分岐したセッション {count}件",
  "session.fork.kidsCountAtLeast": "ここから分岐したセッション {count}件以上",
  "session.fork.kidMeta": "{time} · チェックポイント #{revision} から",
  "session.fork.pending":
    "非公開チャンネルの確認が終わっていないため、この一覧に漏れがあるかもしれません。",
  "session.rename": "名前を変更",
  "session.rename.label": "セッションのタイトル",
  "session.rename.save": "保存",
  "session.rename.cancel": "キャンセル",
  "session.rename.failed":
    "名前を変更できなかったため、元の名前に戻しました。もう一度お試しください。",
};
