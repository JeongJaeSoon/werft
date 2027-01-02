/**
 * The session rules, and what the rows of the installation's settings say on
 * every screen they stand on. The words of each setting are in setting-rows.ts
 * and those of the isolation checks in isolation-checks.ts.
 */
import * as checks from "./isolation-checks.ts";

export const executionLimitsKo = {
  "limits.description":
    "따로 적힌 설정이 아니면 이 서버의 모든 워크스페이스에 적용됩니다.",
  "limits.sections": "목차",
  "limits.section.cost": "시간과 비용",
  "limits.section.keep": "보관과 삭제",
  "limits.isolation.title": "최소 격리 수준",
  "limits.isolation.hint": "설치 설정에서만 바꿉니다.",
  "limits.group.retry": "대기와 재시도",
  "limits.group.slots": "실행 자리",
  "limits.group.slots.description":
    "세션 하나가 일하는 동안 자리 하나를 씁니다.",
  "limits.group.workspaces": "작업 공간",
  "limits.group.records": "기록",
  "limits.group.server": "서버 운영",
  "limits.group.checks": "대기와 확인",
  "limits.running": "실행 현황",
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
  "limits.rangeFrom": "{min} 이상을 적으세요.",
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
  "limits.unit.oneDay": "{value}일",
  "limits.unit.byte": "{value} 바이트",
  "limits.unit.kb": "{value} KB",
  "limits.unit.mb": "{value} MB",
  "limits.unit.gb": "{value} GB",
  "limits.unit.percent": "{value}%",
  "limits.unit.times": "{value}번",
  "limits.unit.usd": "{value} USD",
  "limits.unit.token": "{value} 토큰",
  "limits.unit.seat": "{value}개",
  "limits.unit.turn": "{value}턴",
  "limits.unit.post": "{value}개",
  "limits.unit.item": "{value}개",
  "limits.unit.perMinute": "1분에 {value}개",
  "limits.unit.hosts": "주소 {value}개",
  "limits.switch.on": "켬",
  "limits.switch.off": "끔",
  "limits.noDiskQuota":
    "작업 공간의 용량이 강제로 막히지 않습니다. 세션 하나가 정한 용량을 잠깐 넘어 디스크를 채울 수 있습니다. 서버 운영자가 디스크를 준비하면 이 안내가 사라집니다.",
  "limits.noDiskQuota.test":
    "시험용 설치라 작업 공간의 용량이 강제로 막히지 않습니다. 운영에는 쓰지 마세요.",
  "limits.noDiskQuota.guide": "준비하는 법",
  "limits.disk.title": "남은 디스크",
  "limits.disk.hint": "세션의 작업 공간이 있는 디스크입니다.",
  "limits.disk.little": "얼마 남지 않음",
  "limits.disk.low":
    "디스크가 얼마 남지 않았습니다. 남은 양은 전체 {total} 중 {free}입니다. 다 차면 세션이 파일을 쓰지 못하고, Werft 전체가 멈출 수 있습니다.",
  "limits.disk.unknown": "재지 못함",
  "limits.disk.unreadable":
    "남은 디스크를 재지 못했습니다. 서버에서 직접 확인하세요.",
  "limits.disk.notMeasured": "재지 않음",
  "limits.disk.cluster": "Werft가 재지 않습니다. 클러스터에서 확인하세요.",
  "limits.disk.guide": "확인하는 법",
  "limits.archive.unavailable.object_store_disabled":
    "파일 저장소가 꺼져 있어(CHECKPOINT_OBJECT_STORE=disabled) 지금은 기록을 옮기지 않습니다. 값은 저장해 둘 수 있고, 옮길 수 있게 된 뒤의 실행부터 씁니다.",
  "limits.archive.unavailable.unversioned":
    "파일 저장소가 옛 버전을 지켜 주지 않아(CHECKPOINT_OBJECT_PROTECTION=unversioned) 지금은 기록을 옮기지 않습니다. 값은 저장해 둘 수 있고, 옮길 수 있게 된 뒤의 실행부터 씁니다.",
  "limits.cleanup.offCount":
    "저장하면 삭제 예정인 세션 {count}개의 예정이 한 시간 안에 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.",
  "limits.cleanup.offPlain":
    "저장하면 삭제 예정인 세션의 예정이 한 시간 안에 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.",
  "limits.cleanup.longer":
    "저장하면 삭제 예정인 세션 가운데 새 기간으로는 삭제할 때가 아닌 것의 예정이 한 시간 안에 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.",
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
  "limits.conversationTurns.title": "동시 대화 수",
  "limits.conversationTurns.hint": "응답 서버가 메모리에 맞춰 정합니다.",
  "limits.conversationTurns.value": "{turns}개",
  "limits.conversationTurns.runtimes":
    "응답 서버 {runtimes}개가 함께 돌리는 수를 모두 더했습니다.",
  "limits.conversationTurns.unknown":
    "아직 모릅니다. 응답 서버가 일을 받아 가기 시작하면 보입니다.",
  "limits.conversationTurns.reportedAt": "{at}에 마지막으로 알린 값입니다.",
  ...checks.ko,
};

export const executionLimitsEn: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.description":
      "Applies to every workspace on this server unless a setting says otherwise.",
    "limits.sections": "On this page",
    "limits.section.cost": "Time and cost",
    "limits.section.keep": "Retention and deletion",
    "limits.isolation.title": "Minimum isolation level",
    "limits.isolation.hint":
      "Only the installation's deployment setting changes it.",
    "limits.group.retry": "Waiting and retries",
    "limits.group.slots": "Execution slots",
    "limits.group.slots.description": "A session uses one slot while it works.",
    "limits.group.workspaces": "Session workspaces",
    "limits.group.records": "Records",
    "limits.group.server": "Server operation",
    "limits.group.checks": "Waiting and checks",
    "limits.running": "Running now",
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
    "limits.rangeFrom": "Enter {min} or more.",
    "limits.none": "None",
    "limits.unusable": "Unusable",
    "limits.unusableRows":
      "Some saved values cannot be used: {names}. Save a new value in each of those rows.",
    "limits.blocked":
      "No usable value. At the upgrade, the environment variable {env} was out of range and was not carried in, or the saved value is out of this version's range. Until a value is saved, {refused} If the variable is still set, remove it after saving.",
    "limits.blockedSaved":
      "No usable value. The saved value is out of this version's range. Until a value is saved, {refused}",
    "limits.unit.sec": "{value} sec",
    "limits.unit.min": "{value} min",
    "limits.unit.hour": "{value} h",
    "limits.unit.day": "{value} days",
    "limits.unit.oneDay": "{value} day",
    "limits.unit.byte": "{value} bytes",
    "limits.unit.kb": "{value} KB",
    "limits.unit.mb": "{value} MB",
    "limits.unit.gb": "{value} GB",
    "limits.unit.percent": "{value}%",
    "limits.unit.times": "{value}",
    "limits.unit.usd": "{value} USD",
    "limits.unit.token": "{value} tokens",
    "limits.unit.seat": "{value}",
    "limits.unit.turn": "{value} turns",
    "limits.unit.post": "{value} posts",
    "limits.unit.item": "{value}",
    "limits.unit.perMinute": "{value} per min",
    "limits.unit.hosts": "Addresses: {value}",
    "limits.switch.on": "On",
    "limits.switch.off": "Off",
    "limits.noDiskQuota":
      "Workspace size is not enforced. A session can go over its size for a while and fill the disk. This notice goes away once the server operator prepares the disk.",
    "limits.noDiskQuota.test":
      "This is a test installation, so workspace size is not enforced. Do not use it in production.",
    "limits.noDiskQuota.guide": "How to prepare it",
    "limits.disk.title": "Free disk space",
    "limits.disk.hint": "The disk that holds the sessions' workspaces.",
    "limits.disk.little": "running low",
    "limits.disk.low":
      "Little disk space is left: {free} of {total}. On a full disk, sessions cannot write files and all of Werft can stop.",
    "limits.disk.unknown": "Not known",
    "limits.disk.unreadable":
      "The free disk space could not be measured. Check it on the server.",
    "limits.disk.notMeasured": "Not measured",
    "limits.disk.cluster":
      "Werft does not measure this. Check it in the cluster.",
    "limits.disk.guide": "How to check",
    "limits.archive.unavailable.object_store_disabled":
      "File storage is off (CHECKPOINT_OBJECT_STORE=disabled), so no history is moved now. The values can still be saved, and apply from the first run after moving becomes possible.",
    "limits.archive.unavailable.unversioned":
      "File storage does not protect older versions (CHECKPOINT_OBJECT_PROTECTION=unversioned), so no history is moved now. The values can still be saved, and apply from the first run after moving becomes possible.",
    "limits.cleanup.offCount":
      "Within an hour of saving, the {count} sessions set to be deleted are kept after all. A session whose deletion has begun cannot be brought back.",
    "limits.cleanup.offPlain":
      "Within an hour of saving, sessions set to be deleted are kept after all. A session whose deletion has begun cannot be brought back.",
    "limits.cleanup.longer":
      "Within an hour of saving, sessions set to be deleted that are not due under the new period are kept after all. A session whose deletion has begun cannot be brought back.",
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
    "limits.conversationTurns.title": "Concurrent conversations",
    "limits.conversationTurns.hint":
      "The response server sets this from its memory.",
    "limits.conversationTurns.value": "{turns}",
    "limits.conversationTurns.runtimes":
      "The sum over {runtimes} response servers.",
    "limits.conversationTurns.unknown":
      "Not known yet. It shows once a response server starts taking work.",
    "limits.conversationTurns.reportedAt": "Last reported {at}.",
    ...checks.en,
  };

export const executionLimitsJa: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.description":
      "個別に記載のある設定を除き、このサーバーのすべてのワークスペースに適用されます。",
    "limits.sections": "目次",
    "limits.section.cost": "時間とコスト",
    "limits.section.keep": "保管と削除",
    "limits.isolation.title": "最低の分離レベル",
    "limits.isolation.hint": "インストールの設定でのみ変更できます。",
    "limits.group.retry": "待機と再試行",
    "limits.group.slots": "実行枠",
    "limits.group.slots.description":
      "セッションは動いているあいだ枠を1つ使います。",
    "limits.group.workspaces": "作業スペース",
    "limits.group.records": "記録",
    "limits.group.server": "サーバーの運用",
    "limits.group.checks": "待機と確認",
    "limits.running": "稼働状況",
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
    "limits.rangeFrom": "{min} 以上を入力してください。",
    "limits.none": "なし",
    "limits.unusable": "使用不可",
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
    "limits.unit.oneDay": "{value}日",
    "limits.unit.byte": "{value} バイト",
    "limits.unit.kb": "{value} KB",
    "limits.unit.mb": "{value} MB",
    "limits.unit.gb": "{value} GB",
    "limits.unit.percent": "{value}%",
    "limits.unit.times": "{value}回",
    "limits.unit.usd": "{value} USD",
    "limits.unit.token": "{value} トークン",
    "limits.unit.seat": "{value}個",
    "limits.unit.turn": "{value}ターン",
    "limits.unit.post": "{value}件",
    "limits.unit.item": "{value}件",
    "limits.unit.perMinute": "1分あたり{value}件",
    "limits.unit.hosts": "アドレス {value}件",
    "limits.switch.on": "オン",
    "limits.switch.off": "オフ",
    "limits.noDiskQuota":
      "作業スペースの容量が強制されていません。セッションが一時的に容量を超え、ディスクを埋めることがあります。サーバーの運用者がディスクを準備すると、この案内は消えます。",
    "limits.noDiskQuota.test":
      "試験用のインストールのため、作業スペースの容量が強制されていません。運用には使わないでください。",
    "limits.noDiskQuota.guide": "準備の方法",
    "limits.disk.title": "ディスクの残り",
    "limits.disk.hint": "セッションの作業スペースがあるディスクです。",
    "limits.disk.little": "残りわずか",
    "limits.disk.low":
      "ディスクの残りが少なくなっています。全体 {total} のうち残りは {free} です。いっぱいになるとセッションがファイルを書けず、Werft 全体が止まることがあります。",
    "limits.disk.unknown": "不明",
    "limits.disk.unreadable":
      "ディスクの残りを測れませんでした。サーバーで確認してください。",
    "limits.disk.notMeasured": "測定なし",
    "limits.disk.cluster": "Werft は測りません。クラスターで確認してください。",
    "limits.disk.guide": "確認の方法",
    "limits.archive.unavailable.object_store_disabled":
      "ファイル保存先がオフ (CHECKPOINT_OBJECT_STORE=disabled) のため、今は記録を移しません。値は保存しておけ、移せるようになったあとの実行から使います。",
    "limits.archive.unavailable.unversioned":
      "ファイル保存先が古い版を守らない (CHECKPOINT_OBJECT_PROTECTION=unversioned) ため、今は記録を移しません。値は保存しておけ、移せるようになったあとの実行から使います。",
    "limits.cleanup.offCount":
      "保存すると、削除予定のセッション{count}件の予定が1時間以内に取り消されます。削除が始まったセッションは元に戻せません。",
    "limits.cleanup.offPlain":
      "保存すると、削除予定のセッションの予定が1時間以内に取り消されます。削除が始まったセッションは元に戻せません。",
    "limits.cleanup.longer":
      "保存すると、削除予定のセッションのうち、新しい期間ではまだ削除の時期でないものの予定が1時間以内に取り消されます。削除が始まったセッションは元に戻せません。",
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
    "limits.conversationTurns.title": "同時会話数",
    "limits.conversationTurns.hint": "応答サーバーがメモリに応じて決めます。",
    "limits.conversationTurns.value": "{turns}件",
    "limits.conversationTurns.runtimes":
      "応答サーバー {runtimes} 台が同時に動かす数の合計です。",
    "limits.conversationTurns.unknown":
      "まだわかりません。応答サーバーが仕事を受け取り始めると表示されます。",
    "limits.conversationTurns.reportedAt": "{at} に最後に報告された値です。",
    ...checks.ja,
  };
