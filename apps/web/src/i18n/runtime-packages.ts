/**
 * Settings > Runtime > Packages: what this installation's worker images can
 * run, as each image announced it.
 */
export const runtimePackagesKo = {
  "runtimePackages.group": "실행 환경",
  "runtimePackages.nav": "패키지",
  "runtimePackages.title": "패키지",
  "runtimePackages.description":
    "이 설치의 worker 이미지가 알린 패키지 목록입니다. 에이전트가 세션에서 쓸 수 있는 Python 패키지, 시스템 패키지, 명령을 이미지별로 보여 줍니다. 모든 워크스페이스가 같은 목록을 봅니다.",
  "runtimePackages.image": "이미지",
  "runtimePackages.imageOption": "{digest} · {at}",
  "runtimePackages.imageLatest": "{digest} · {at} · 가장 최근",
  "runtimePackages.reportedAt": "처음 보고된 때 {at}",
  "runtimePackages.digest": "목록 digest {digest}",
  "runtimePackages.search": "이름으로 찾기",
  "runtimePackages.python": "Python 패키지",
  "runtimePackages.system": "시스템 패키지",
  "runtimePackages.commands": "명령",
  "runtimePackages.name": "이름",
  "runtimePackages.version": "버전",
  "runtimePackages.count": "{count}개",
  "runtimePackages.none": "이 이미지에는 없습니다.",
  "runtimePackages.noMatch": "찾는 이름이 없습니다.",
  "runtimePackages.empty": "아직 보고된 목록이 없습니다",
  "runtimePackages.emptyHint":
    "worker가 세션을 처음 받을 때 이미지의 패키지 목록을 알립니다. worker가 뜬 뒤에 여기에 보입니다.",
} as const;

export const runtimePackagesEn: Record<keyof typeof runtimePackagesKo, string> =
  {
    "runtimePackages.group": "Runtime",
    "runtimePackages.nav": "Packages",
    "runtimePackages.title": "Packages",
    "runtimePackages.description":
      "The package lists this installation's worker images announced: the Python packages, system packages and commands agents can use in a session, by image. Every workspace sees the same lists.",
    "runtimePackages.image": "Image",
    "runtimePackages.imageOption": "{digest} · {at}",
    "runtimePackages.imageLatest": "{digest} · {at} · latest",
    "runtimePackages.reportedAt": "First reported {at}",
    "runtimePackages.digest": "List digest {digest}",
    "runtimePackages.search": "Find by name",
    "runtimePackages.python": "Python packages",
    "runtimePackages.system": "System packages",
    "runtimePackages.commands": "Commands",
    "runtimePackages.name": "Name",
    "runtimePackages.version": "Version",
    "runtimePackages.count": "{count}",
    "runtimePackages.none": "This image has none.",
    "runtimePackages.noMatch": "No name matches.",
    "runtimePackages.empty": "No list reported yet",
    "runtimePackages.emptyHint":
      "A worker announces its image's package list when it first takes a session. The list shows here once a worker has started.",
  };

export const runtimePackagesJa: Record<keyof typeof runtimePackagesKo, string> =
  {
    "runtimePackages.group": "実行環境",
    "runtimePackages.nav": "パッケージ",
    "runtimePackages.title": "パッケージ",
    "runtimePackages.description":
      "このインストールの worker イメージが知らせたパッケージ一覧です。エージェントがセッションで使える Python パッケージ、システムパッケージ、コマンドをイメージごとに表示します。すべてのワークスペースで同じ一覧が表示されます。",
    "runtimePackages.image": "イメージ",
    "runtimePackages.imageOption": "{digest} · {at}",
    "runtimePackages.imageLatest": "{digest} · {at} · 最新",
    "runtimePackages.reportedAt": "最初に報告された日時 {at}",
    "runtimePackages.digest": "一覧の digest {digest}",
    "runtimePackages.search": "名前で検索",
    "runtimePackages.python": "Python パッケージ",
    "runtimePackages.system": "システムパッケージ",
    "runtimePackages.commands": "コマンド",
    "runtimePackages.name": "名前",
    "runtimePackages.version": "バージョン",
    "runtimePackages.count": "{count} 件",
    "runtimePackages.none": "このイメージにはありません。",
    "runtimePackages.noMatch": "一致する名前はありません。",
    "runtimePackages.empty": "まだ報告された一覧はありません",
    "runtimePackages.emptyHint":
      "worker は最初にセッションを受け取るときにイメージのパッケージ一覧を知らせます。worker が起動した後にここに表示されます。",
  };
