/**
 * The session rules of the workspace's settings. The words of each row are in
 * execution-limits-rows.ts and those of the isolation checks in
 * isolation-checks.ts, spread here so the page reads as one set.
 */
import * as rows from "./execution-limits-rows.ts";
import * as checks from "./isolation-checks.ts";

export const executionLimitsKo = {
  "limits.description": "이 서버의 모든 워크스페이스에 적용됩니다.",
  "limits.sections": "목차",
  "limits.section.time": "기다리는 시간과 일하는 시간",
  "limits.section.cost": "비용",
  "limits.section.share": "먼저 내주는 기준",
  "limits.section.share.description":
    "자리가 모두 찼을 때 누가 먼저 양보할지 정합니다.",
  "limits.isolation.title": "최소 격리 수준",
  "limits.isolation.hint": "설치 설정에서만 바꿉니다.",
  "limits.section.keep": "작업 공간과 저장본",
  "limits.section.keep.description":
    "작업 공간을 비워도 저장본에서 되살립니다.",
  "limits.section.history": "오래된 기록 옮기기",
  "limits.section.clean": "세션 정리",
  "limits.section.advanced": "고급",
  "limits.section.advanced.description": "서버 운영자가 점검할 때만 바꿉니다.",
  "limits.section.server": "서버 점검과 연결",
  "limits.section.trace": "동작 기록(트레이스)",
  "limits.section.trace.description":
    "문제를 살필 때 쓰는 수집기로 보내는 기록입니다.",
  "limits.running": "지금 도는 것",
  "limits.packages.title": "세션에서 쓸 수 있는 도구",
  "limits.change": "변경",
  "limits.changeOf": "{name} 변경",
  "limits.save": "저장",
  "limits.saving": "저장하는 중",
  "limits.saved": "'{name}' 값을 저장했습니다.",
  "limits.unitOf": "{name}의 단위",
  "limits.useDefault": "기본값으로",
  "limits.defaultApplies": "저장한 값이 없어 기본값({value})을 씁니다.",
  "limits.defaultIs": "기본값은 {value}입니다.",
  "limits.range":
    "{min}부터 {max}까지 적으세요. {step} 단위까지 적을 수 있습니다.",
  "limits.rangeOrZero":
    "0({zero}) 또는 {min}부터 {max}까지 적으세요. {step} 단위까지 적을 수 있습니다.",
  "limits.rangeAbove": "{min}보다 크고 {max}보다 크지 않은 값을 적으세요.",
  "limits.none": "없음",
  "limits.unusable": "쓸 수 없는 값",
  "limits.unusableRows":
    "저장된 값을 쓸 수 없는 항목이 있습니다: {names}. 그 줄에서 값을 새로 저장하세요.",
  "limits.blocked":
    "쓸 수 있는 값이 없습니다. 업그레이드 때 환경 변수 {env}의 값이 범위를 벗어나 옮겨 오지 못했거나, 저장된 값이 이 버전의 범위를 벗어났습니다. 값을 저장할 때까지 {refused} 환경 변수가 남아 있으면 저장한 뒤 지우세요.",
  "limits.blockedSaved":
    "쓸 수 있는 값이 없습니다. 저장된 값이 이 버전의 범위를 벗어났습니다. 값을 저장할 때까지 {refused}",
  "limits.unit.sec": "{value}초",
  "limits.unit.min": "{value}분",
  "limits.unit.hour": "{value}시간",
  "limits.unit.day": "{value}일",
  "limits.unit.byte": "{value} 바이트",
  "limits.unit.kb": "{value} KB",
  "limits.unit.mb": "{value} MB",
  "limits.unit.gb": "{value} GB",
  "limits.unit.percent": "{value}%",
  "limits.unit.times": "{value}번",
  "limits.unit.usd": "{value} USD",
  "limits.unit.token": "{value} 토큰",
  "limits.unit.seat": "{value}개",
  "limits.unit.hosts": "주소 {value}개",
  "limits.switch.on": "켜짐",
  "limits.switch.off": "꺼짐",
  "limits.noDiskQuota":
    "작업 공간의 용량이 강제로 막히지 않습니다. 세션 하나가 정한 용량을 잠깐 넘어 디스크를 채울 수 있습니다. 서버 운영자가 디스크를 준비하면 이 안내가 사라집니다.",
  "limits.noDiskQuota.test":
    "시험용 설치라 작업 공간의 용량이 강제로 막히지 않습니다. 운영에는 쓰지 마세요.",
  "limits.noDiskQuota.guide": "준비하는 법",
  "limits.archive.unavailable.object_store_disabled":
    "파일 저장소가 꺼져 있어(CHECKPOINT_OBJECT_STORE=disabled) 지금은 기록을 옮기지 않습니다. 값은 저장해 둘 수 있고, 옮길 수 있게 된 뒤의 실행부터 씁니다.",
  "limits.archive.unavailable.unversioned":
    "파일 저장소가 옛 버전을 지켜 주지 않아(CHECKPOINT_OBJECT_PROTECTION=unversioned) 지금은 기록을 옮기지 않습니다. 값은 저장해 둘 수 있고, 옮길 수 있게 된 뒤의 실행부터 씁니다.",
  "limits.cleanup.offCount":
    "이미 삭제 예정인 세션 {count}개는 취소하지 않으면 정해진 날에 삭제됩니다.",
  "limits.cleanup.offPlain":
    "이미 삭제 예정인 세션은 취소하지 않으면 정해진 날에 삭제됩니다.",
  "limits.cleanup.offLink": "삭제 예정인 세션 보기",
  "limits.cleanup.confirmTitle": "안 쓰는 세션 삭제를 켤까요?",
  "limits.cleanup.confirmShorter": "안 쓰는 세션을 더 일찍 삭제할까요?",
  "limits.cleanup.dueCounting": "곧바로 삭제 예정이 될 세션을 세는 중입니다.",
  "limits.cleanup.dueUnknown":
    "곧바로 삭제 예정이 될 세션의 수를 세지 못했습니다.",
  "limits.cleanup.dueNone": "곧바로 삭제 예정이 될 세션은 없습니다.",
  "limits.cleanup.due":
    "지금 세션 {count}개가 {days}일 넘게 쓰이지 않았습니다. 저장하면 하루 안에 삭제 예정이 됩니다.",
  "limits.cleanup.dueMore":
    "지금 세션 {count}개 이상이 {days}일 넘게 쓰이지 않았습니다. 저장하면 하루 안에 삭제 예정이 됩니다.",
  "limits.cleanup.confirmDelete":
    "{days}일 동안 쓰지 않은 세션은 삭제 예정이 되고, 그때 Slack 스레드와 숨긴 대화 목록으로 알립니다.",
  "limits.cleanup.confirmRestore":
    "7일 안에 그 스레드에 글을 쓰거나, 삭제를 취소하거나, 대화를 숨기면 남습니다. 그 뒤 하루 안에 세션의 기록과 파일이 지워지고 되돌릴 수 없습니다.",
  "limits.cleanup.confirmKeep":
    "지금까지 나눈 글, 비용 기록, 감사 기록, PR 목록과 밖에 남긴 결과(PR·commit·Slack 글)는 남습니다.",
  "limits.cleanup.confirmSpared":
    "숨긴 대화의 세션, 답을 기다리거나 지금 일하는 세션은 삭제 예정이 되지 않습니다.",
  "limits.cleanup.confirm": "켜기",
  ...rows.ko,
  ...checks.ko,
};

export const executionLimitsEn: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.description": "Applies to every workspace on this server.",
    "limits.sections": "On this page",
    "limits.section.time": "Waiting and working time",
    "limits.section.cost": "Cost",
    "limits.section.share": "Who gives way first",
    "limits.section.share.description":
      "Decides who gives way when every seat is taken.",
    "limits.isolation.title": "Minimum isolation level",
    "limits.isolation.hint":
      "Only the installation's deployment setting changes it.",
    "limits.section.keep": "Workspaces and saved copies",
    "limits.section.keep.description":
      "A cleared workspace is restored from its saved copy.",
    "limits.section.history": "Moving old history",
    "limits.section.clean": "Session cleanup",
    "limits.section.advanced": "Advanced",
    "limits.section.advanced.description":
      "Change these only while operating the server.",
    "limits.section.server": "Maintenance and connections",
    "limits.section.trace": "Traces",
    "limits.section.trace.description":
      "Records sent to the collector used for troubleshooting.",
    "limits.running": "Running now",
    "limits.packages.title": "Tools sessions can use",
    "limits.change": "Change",
    "limits.changeOf": "Change: {name}",
    "limits.save": "Save",
    "limits.saving": "Saving",
    "limits.saved": "Saved “{name}”.",
    "limits.unitOf": "Unit of {name}",
    "limits.useDefault": "Use the default",
    "limits.defaultApplies":
      "Nothing is saved, so the default of {value} applies.",
    "limits.defaultIs": "The default is {value}.",
    "limits.range":
      "Enter a value from {min} to {max}. The smallest step is {step}.",
    "limits.rangeOrZero":
      "Enter 0 ({zero}) or a value from {min} to {max}. The smallest step is {step}.",
    "limits.rangeAbove": "Enter a value above {min} and no greater than {max}.",
    "limits.none": "None",
    "limits.unusable": "Unusable value",
    "limits.unusableRows":
      "Some saved values cannot be used: {names}. Save a new value in each of those rows.",
    "limits.blocked":
      "No usable value. At the upgrade, the environment variable {env} was out of range and was not carried in, or the saved value is out of this version's range. Until a value is saved, {refused} If the variable is still set, remove it after saving.",
    "limits.blockedSaved":
      "No usable value. The saved value is out of this version's range. Until a value is saved, {refused}",
    "limits.unit.sec": "{value} sec",
    "limits.unit.min": "{value} min",
    "limits.unit.hour": "{value} h",
    "limits.unit.day": "{value} d",
    "limits.unit.byte": "{value} bytes",
    "limits.unit.kb": "{value} KB",
    "limits.unit.mb": "{value} MB",
    "limits.unit.gb": "{value} GB",
    "limits.unit.percent": "{value}%",
    "limits.unit.times": "{value}",
    "limits.unit.usd": "{value} USD",
    "limits.unit.token": "{value} tokens",
    "limits.unit.seat": "{value}",
    "limits.unit.hosts": "Addresses: {value}",
    "limits.switch.on": "On",
    "limits.switch.off": "Off",
    "limits.noDiskQuota":
      "Workspace size is not enforced. A session can go over its size for a while and fill the disk. This notice goes away once the server operator prepares the disk.",
    "limits.noDiskQuota.test":
      "This is a test installation, so workspace size is not enforced. Do not use it in production.",
    "limits.noDiskQuota.guide": "How to prepare it",
    "limits.archive.unavailable.object_store_disabled":
      "File storage is off (CHECKPOINT_OBJECT_STORE=disabled), so no history is moved now. The values can still be saved, and apply from the first run after moving becomes possible.",
    "limits.archive.unavailable.unversioned":
      "File storage does not protect older versions (CHECKPOINT_OBJECT_PROTECTION=unversioned), so no history is moved now. The values can still be saved, and apply from the first run after moving becomes possible.",
    "limits.cleanup.offCount":
      "The {count} sessions already going to be deleted are still deleted on their set dates unless cancelled.",
    "limits.cleanup.offPlain":
      "Sessions already going to be deleted are still deleted on their set dates unless cancelled.",
    "limits.cleanup.offLink": "See sessions going to be deleted",
    "limits.cleanup.confirmTitle": "Turn on deleting unused sessions?",
    "limits.cleanup.confirmShorter": "Delete unused sessions sooner?",
    "limits.cleanup.dueCounting":
      "Counting the sessions this affects right away.",
    "limits.cleanup.dueUnknown":
      "The sessions this affects right away could not be counted.",
    "limits.cleanup.dueNone": "No session is affected right away.",
    "limits.cleanup.due":
      "{count} sessions have gone unused for more than {days} days. Once saved, they are set to be deleted within a day.",
    "limits.cleanup.dueMore":
      "At least {count} sessions have gone unused for more than {days} days. Once saved, they are set to be deleted within a day.",
    "limits.cleanup.confirmDelete":
      "A session unused for {days} days is set to be deleted. The Slack thread and the list of hidden conversations say so then.",
    "limits.cleanup.confirmRestore":
      "It stays if someone writes in the thread, cancels the deletion or hides the conversation within 7 days. Within a day after that, its record and files are deleted, and this cannot be undone.",
    "limits.cleanup.confirmKeep":
      "The messages exchanged so far, cost records, the audit log, the pull request list and what it left outside (pull requests, commits, Slack posts) stay.",
    "limits.cleanup.confirmSpared":
      "Sessions of a hidden conversation, waiting for an answer or working now are left alone.",
    "limits.cleanup.confirm": "Turn on",
    ...rows.en,
    ...checks.en,
  };

export const executionLimitsJa: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.description":
      "このサーバーのすべてのワークスペースに適用されます。",
    "limits.sections": "目次",
    "limits.section.time": "待ち時間と作業時間",
    "limits.section.cost": "コスト",
    "limits.section.share": "先に譲る基準",
    "limits.section.share.description":
      "枠がすべて埋まったときに誰が先に譲るかを決めます。",
    "limits.isolation.title": "最低の分離レベル",
    "limits.isolation.hint": "インストールの設定でのみ変更できます。",
    "limits.section.keep": "作業領域と保存データ",
    "limits.section.keep.description":
      "作業領域を消しても、保存データから復元します。",
    "limits.section.history": "古い記録の移動",
    "limits.section.clean": "セッションの整理",
    "limits.section.advanced": "詳細設定",
    "limits.section.advanced.description":
      "サーバーを運用するときだけ変更します。",
    "limits.section.server": "保守と接続",
    "limits.section.trace": "トレース",
    "limits.section.trace.description":
      "問題の調査に使う収集先へ送る記録です。",
    "limits.running": "現在の稼働",
    "limits.packages.title": "セッションで使えるツール",
    "limits.change": "変更",
    "limits.changeOf": "{name}を変更",
    "limits.save": "保存",
    "limits.saving": "保存しています",
    "limits.saved": "「{name}」を保存しました。",
    "limits.unitOf": "{name}の単位",
    "limits.useDefault": "既定に戻す",
    "limits.defaultApplies":
      "保存した値がないため、既定 ({value}) を使います。",
    "limits.defaultIs": "既定は {value} です。",
    "limits.range":
      "{min} から {max} までを入力してください。{step}単位まで入力できます。",
    "limits.rangeOrZero":
      "0 ({zero}) か、{min} から {max} までを入力してください。{step}単位まで入力できます。",
    "limits.rangeAbove":
      "{min} より大きく {max} を超えない値を入力してください。",
    "limits.none": "なし",
    "limits.unusable": "使えない値",
    "limits.unusableRows":
      "保存された値が使えない項目があります: {names}。その行で値を保存し直してください。",
    "limits.blocked":
      "使える値がありません。アップグレード時に環境変数 {env} の値が範囲外で移せなかったか、保存された値がこのバージョンの範囲外です。値を保存するまで、{refused} 環境変数が残っていれば、保存したあと削除してください。",
    "limits.blockedSaved":
      "使える値がありません。保存された値がこのバージョンの範囲外です。値を保存するまで、{refused}",
    "limits.unit.sec": "{value}秒",
    "limits.unit.min": "{value}分",
    "limits.unit.hour": "{value}時間",
    "limits.unit.day": "{value}日",
    "limits.unit.byte": "{value} バイト",
    "limits.unit.kb": "{value} KB",
    "limits.unit.mb": "{value} MB",
    "limits.unit.gb": "{value} GB",
    "limits.unit.percent": "{value}%",
    "limits.unit.times": "{value}回",
    "limits.unit.usd": "{value} USD",
    "limits.unit.token": "{value} トークン",
    "limits.unit.seat": "{value}個",
    "limits.unit.hosts": "アドレス {value}件",
    "limits.switch.on": "オン",
    "limits.switch.off": "オフ",
    "limits.noDiskQuota":
      "作業領域の容量が強制されていません。セッションが一時的に容量を超え、ディスクを埋めることがあります。サーバーの運用者がディスクを準備すると、この案内は消えます。",
    "limits.noDiskQuota.test":
      "試験用のインストールのため、作業領域の容量が強制されていません。運用には使わないでください。",
    "limits.noDiskQuota.guide": "準備の方法",
    "limits.archive.unavailable.object_store_disabled":
      "ファイル保存先がオフ (CHECKPOINT_OBJECT_STORE=disabled) のため、今は記録を移しません。値は保存しておけ、移せるようになったあとの実行から使います。",
    "limits.archive.unavailable.unversioned":
      "ファイル保存先が古い版を守らない (CHECKPOINT_OBJECT_PROTECTION=unversioned) ため、今は記録を移しません。値は保存しておけ、移せるようになったあとの実行から使います。",
    "limits.cleanup.offCount":
      "すでに削除予定のセッション{count}件は、取り消さなければ決められた日に削除されます。",
    "limits.cleanup.offPlain":
      "すでに削除予定のセッションは、取り消さなければ決められた日に削除されます。",
    "limits.cleanup.offLink": "削除予定のセッションを見る",
    "limits.cleanup.confirmTitle":
      "使っていないセッションの削除をオンにしますか？",
    "limits.cleanup.confirmShorter":
      "使っていないセッションをもっと早く削除しますか？",
    "limits.cleanup.dueCounting":
      "すぐに削除予定になるセッションを数えています。",
    "limits.cleanup.dueUnknown":
      "すぐに削除予定になるセッションの数を数えられませんでした。",
    "limits.cleanup.dueNone": "すぐに削除予定になるセッションはありません。",
    "limits.cleanup.due":
      "今、セッション{count}件が{days}日を超えて使われていません。保存すると 1 日以内に削除予定になります。",
    "limits.cleanup.dueMore":
      "今、セッション{count}件以上が{days}日を超えて使われていません。保存すると 1 日以内に削除予定になります。",
    "limits.cleanup.confirmDelete":
      "{days}日間使われていないセッションは削除予定になり、そのときに Slack スレッドと非表示の会話の一覧でお知らせします。",
    "limits.cleanup.confirmRestore":
      "7日以内にそのスレッドに書き込むか、削除を取り消すか、会話を非表示にすると残ります。その後 1 日以内にセッションの記録とファイルが削除され、元に戻せません。",
    "limits.cleanup.confirmKeep":
      "これまでのメッセージ、コストの記録、監査記録、PR の一覧、外に残した結果 (PR・コミット・Slack の投稿) は残ります。",
    "limits.cleanup.confirmSpared":
      "非表示の会話のセッション、返答を待つセッション、いま作業しているセッションは削除予定になりません。",
    "limits.cleanup.confirm": "オンにする",
    ...rows.ja,
    ...checks.ja,
  };
