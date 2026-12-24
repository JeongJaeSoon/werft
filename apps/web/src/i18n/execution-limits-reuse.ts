export const ko = {
  "limits.workspaceReuse.title": "남은 작업 디스크 그대로 쓰기",
  "limits.workspaceReuse.hint":
    "다시 일할 때 디스크가 남아 있으면 저장본을 되살리지 않고 이어서 씁니다.",
  "limits.workspaceReuse.detail":
    "저장본과 같은 디스크만 이어서 쓰며, git이 무시하는 파일(node_modules, 빌드 캐시)이 남습니다. 끄면 이미 표시해 둔 디스크도 쓰지 않고 저장본에서 다시 세웁니다. 사용자가 멈춘 세션, 긴급 정지와 복구 뒤에는 늘 다시 세웁니다.",
  "limits.workspaceReuse.label": "남은 작업 디스크 그대로 쓰기",
  "limits.workspaceReuse.refused": "작업 디스크를 그대로 쓰지 않습니다.",
  "limits.workspaceReuse.applies":
    "저장하면 10초 안에 다음 작업자부터 적용됩니다.",
  "limits.workspaceReuse.saved": "작업 디스크 설정을 저장했습니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.workspaceReuse.title": "Reuse the disk left from before",
  "limits.workspaceReuse.hint":
    "When the disk is still there, work carries on from it without restoring a copy.",
  "limits.workspaceReuse.detail":
    "Only a disk that still matches its saved copy is used, and it keeps what git ignores, such as node_modules and build caches. When off, disks already marked are not used either and are restored from the saved copy. A session a person stopped, and one after an emergency stop or a recovery, is always restored.",
  "limits.workspaceReuse.label": "Reuse the disk left from before",
  "limits.workspaceReuse.refused": "no work disk is reused.",
  "limits.workspaceReuse.applies":
    "A save applies within 10 seconds, from the next worker on.",
  "limits.workspaceReuse.saved": "Saved the work disk setting.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.workspaceReuse.title": "残っている作業ディスクをそのまま使う",
  "limits.workspaceReuse.hint":
    "ディスクが残っていれば、保存データを復元せずに続きを行います。",
  "limits.workspaceReuse.detail":
    "保存データと同じディスクだけを使い、git が無視するファイル(node_modules、ビルドキャッシュ)が残ります。オフにすると印を付けたディスクも使わず、保存データから作り直します。ユーザーが止めたセッション、緊急停止と復旧のあとは常に作り直します。",
  "limits.workspaceReuse.label": "残っている作業ディスクをそのまま使う",
  "limits.workspaceReuse.refused": "作業ディスクは再利用しません。",
  "limits.workspaceReuse.applies":
    "保存すると 10 秒以内に次の worker から適用されます。",
  "limits.workspaceReuse.saved": "作業ディスクの設定を保存しました。",
};
