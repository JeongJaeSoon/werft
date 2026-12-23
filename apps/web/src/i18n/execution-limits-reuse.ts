export const ko = {
  "limits.workspaceReuse.title": "쉬었다 돌아온 세션의 작업 폴더",
  "limits.workspaceReuse.hint":
    "켜면 남아 있는 작업 폴더가 저장본과 같을 때 지우지 않고 그대로 씁니다.",
  "limits.workspaceReuse.detail":
    "그대로 쓰면 git이 무시하는 파일(node_modules, 빌드 캐시)이 남습니다. 끄면 이미 표시해 둔 폴더도 쓰지 않고 저장본에서 다시 세웁니다. 사용자가 멈춘 세션, 긴급 정지와 복구 뒤에는 늘 다시 세웁니다.",
  "limits.workspaceReuse.label": "남은 작업 폴더를 그대로 쓰기",
  "limits.workspaceReuse.refused": "작업 폴더를 그대로 쓰지 않습니다.",
  "limits.workspaceReuse.applies":
    "저장하면 10초 안에 다음 작업자부터 적용됩니다.",
  "limits.workspaceReuse.saved": "작업 폴더 설정을 저장했습니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.workspaceReuse.title": "Work folder of a session that rested",
  "limits.workspaceReuse.hint":
    "When on, a work folder still matching its checkpoint is used as it is instead of being emptied.",
  "limits.workspaceReuse.detail":
    "A folder used as it is keeps what git ignores, such as node_modules and build caches. When off, folders already marked are not used either and are restored from the checkpoint. A session a person stopped, and one after an emergency stop or a recovery, is always restored.",
  "limits.workspaceReuse.label": "Reuse the work folder left behind",
  "limits.workspaceReuse.refused": "no work folder is reused.",
  "limits.workspaceReuse.applies":
    "A save applies within 10 seconds, from the next worker on.",
  "limits.workspaceReuse.saved": "Saved the work folder setting.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.workspaceReuse.title": "休んで戻ったセッションの作業フォルダー",
  "limits.workspaceReuse.hint":
    "オンにすると、残っている作業フォルダーがチェックポイントと同じなら、消さずにそのまま使います。",
  "limits.workspaceReuse.detail":
    "そのまま使うと git が無視するファイル(node_modules、ビルドキャッシュ)が残ります。オフにすると印を付けたフォルダーも使わず、チェックポイントから作り直します。ユーザーが止めたセッション、緊急停止と復旧のあとは常に作り直します。",
  "limits.workspaceReuse.label": "残った作業フォルダーをそのまま使う",
  "limits.workspaceReuse.refused": "作業フォルダーは再利用しません。",
  "limits.workspaceReuse.applies":
    "保存すると 10 秒以内に次の worker から適用されます。",
  "limits.workspaceReuse.saved": "作業フォルダーの設定を保存しました。",
};
