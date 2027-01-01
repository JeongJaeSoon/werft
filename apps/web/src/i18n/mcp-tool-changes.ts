/** What changed among an MCP server's tools, wherever a connection shows it. */
export const mcpToolChangesKo = {
  "mcpToolChanges.title": "도구 {count}개가 바뀌었습니다",
  "mcpToolChanges.titleOff": "꺼져 있는 도구 {count}개",
  "mcpToolChanges.new.off": "새 도구 {count}개: {names}. 꺼져 있습니다.",
  "mcpToolChanges.new.on": "새 도구 {count}개: {names}",
  "mcpToolChanges.now_writes.off":
    "쓰기로 바뀐 도구 {count}개: {names}. 읽기만 허용한 서버라 껐습니다.",
  "mcpToolChanges.now_writes.on": "쓰기로 바뀐 도구 {count}개: {names}",
  "mcpToolChanges.now_reads.off":
    "읽기로 바뀐 도구 {count}개: {names}. 켤 때까지 꺼져 있습니다.",
  "mcpToolChanges.now_reads.on": "읽기로 바뀐 도구 {count}개: {names}",
  "mcpToolChanges.removed": "없어진 도구 {count}개: {names}",
  "mcpToolChanges.unread": "이 서버의 도구가 바뀌었습니다",
  "mcpToolChanges.unreadBody": "다시 읽으면 어떤 도구인지 보입니다.",
  "mcpToolChanges.unread.added": "새 도구 {count}개",
  "mcpToolChanges.unread.now_writes": "쓰기로 바뀐 도구 {count}개",
  "mcpToolChanges.unread.now_reads": "읽기로 바뀐 도구 {count}개",
  "mcpToolChanges.unread.removed": "없어진 도구 {count}개",
  "mcpToolChanges.unread.sum": "도구 {count}개 바뀜",
  "mcpToolChanges.turnOn": "켜기",
  "mcpToolChanges.turnOnFor": "{names} 켜기",
  "mcpToolChanges.turnedOn": "도구를 켰습니다: {names}",
  "mcpToolChanges.ownerTurnsOn": "워크스페이스 오너가 켤 수 있습니다.",
  "mcpToolChanges.turnOnInSettings": "MCP 서버 설정에서 켜기",
  "mcpToolChanges.ownerAllows":
    "켜기가 없는 도구는 워크스페이스 오너가 허용해야 쓸 수 있습니다.",
  "mcpToolChanges.off": "꺼짐",
  "mcpToolChanges.read":
    "{name}의 도구를 다시 읽었습니다. 도구 {count}개가 바뀌었습니다.",
  "mcpToolChanges.readSame":
    "{name}의 도구를 다시 읽었습니다. 바뀐 도구가 없습니다.",
  "mcpToolChanges.unfinished":
    "{name}의 도구 목록을 끝까지 읽지 못해 전에 읽은 목록을 그대로 둡니다. 잠시 뒤 다시 읽어 주세요.",
  "mcpToolChanges.unfinishedNone":
    "{name}의 도구 목록을 끝까지 읽지 못했습니다. 끝까지 읽을 때까지 이 계정의 도구는 쓸 수 없습니다. 잠시 뒤 다시 읽어 주세요.",
};

export const mcpToolChangesEn: Record<keyof typeof mcpToolChangesKo, string> = {
  "mcpToolChanges.title": "Tools changed: {count}",
  "mcpToolChanges.titleOff": "Tools that are off: {count}",
  "mcpToolChanges.new.off": "New tools ({count}): {names}. Off for now.",
  "mcpToolChanges.new.on": "New tools ({count}): {names}",
  "mcpToolChanges.now_writes.off":
    "Tools that now write ({count}): {names}. Turned off, because this server is allowed to read only.",
  "mcpToolChanges.now_writes.on": "Tools that now write ({count}): {names}",
  "mcpToolChanges.now_reads.off":
    "Tools that now only read ({count}): {names}. Off until turned on.",
  "mcpToolChanges.now_reads.on": "Tools that now only read ({count}): {names}",
  "mcpToolChanges.removed": "Removed tools ({count}): {names}",
  "mcpToolChanges.unread": "This server's tools have changed",
  "mcpToolChanges.unreadBody": "Read them again to see which ones.",
  "mcpToolChanges.unread.added": "New tools: {count}",
  "mcpToolChanges.unread.now_writes": "Now write: {count}",
  "mcpToolChanges.unread.now_reads": "Now only read: {count}",
  "mcpToolChanges.unread.removed": "Removed tools: {count}",
  "mcpToolChanges.unread.sum": "Tools changed: {count}",
  "mcpToolChanges.turnOn": "Turn on",
  "mcpToolChanges.turnOnFor": "Turn on {names}",
  "mcpToolChanges.turnedOn": "Turned on: {names}",
  "mcpToolChanges.ownerTurnsOn": "A workspace owner can turn them on.",
  "mcpToolChanges.turnOnInSettings": "Turn on in MCP server settings",
  "mcpToolChanges.ownerAllows":
    "A tool without a Turn on button needs a workspace owner to allow it first.",
  "mcpToolChanges.off": "Off",
  "mcpToolChanges.read":
    "Read the tools of {name} again. Tools changed: {count}.",
  "mcpToolChanges.readSame":
    "Read the tools of {name} again. Nothing has changed.",
  "mcpToolChanges.unfinished":
    "Could not read all the tools of {name}, so the list read before stays. Try again in a moment.",
  "mcpToolChanges.unfinishedNone":
    "Could not read all the tools of {name}. This account's tools cannot be used until all of them are read. Try again in a moment.",
};

export const mcpToolChangesJa: Record<keyof typeof mcpToolChangesKo, string> = {
  "mcpToolChanges.title": "ツール {count} 個が変わりました",
  "mcpToolChanges.titleOff": "オフのツール {count} 個",
  "mcpToolChanges.new.off": "新しいツール {count} 個: {names}。オフです。",
  "mcpToolChanges.new.on": "新しいツール {count} 個: {names}",
  "mcpToolChanges.now_writes.off":
    "書き込みに変わったツール {count} 個: {names}。読み取りだけを許可したサーバーなのでオフにしました。",
  "mcpToolChanges.now_writes.on":
    "書き込みに変わったツール {count} 個: {names}",
  "mcpToolChanges.now_reads.off":
    "読み取りに変わったツール {count} 個: {names}。オンにするまでオフのままです。",
  "mcpToolChanges.now_reads.on": "読み取りに変わったツール {count} 個: {names}",
  "mcpToolChanges.removed": "なくなったツール {count} 個: {names}",
  "mcpToolChanges.unread": "このサーバーのツールが変わりました",
  "mcpToolChanges.unreadBody": "再読み込みすると、どのツールか確認できます。",
  "mcpToolChanges.unread.added": "新しいツール {count} 個",
  "mcpToolChanges.unread.now_writes": "書き込みに変わったツール {count} 個",
  "mcpToolChanges.unread.now_reads": "読み取りに変わったツール {count} 個",
  "mcpToolChanges.unread.removed": "なくなったツール {count} 個",
  "mcpToolChanges.unread.sum": "変わったツール {count} 個",
  "mcpToolChanges.turnOn": "オンにする",
  "mcpToolChanges.turnOnFor": "{names} をオンにする",
  "mcpToolChanges.turnedOn": "ツールをオンにしました: {names}",
  "mcpToolChanges.ownerTurnsOn": "ワークスペースのオーナーがオンにできます。",
  "mcpToolChanges.turnOnInSettings": "MCP サーバーの設定でオンにする",
  "mcpToolChanges.ownerAllows":
    "「オンにする」がないツールは、ワークスペースのオーナーが許可すると使えます。",
  "mcpToolChanges.off": "オフ",
  "mcpToolChanges.read":
    "{name} のツールを再読み込みしました。ツール {count} 個が変わりました。",
  "mcpToolChanges.readSame":
    "{name} のツールを再読み込みしました。変わったツールはありません。",
  "mcpToolChanges.unfinished":
    "{name} のツール一覧を最後まで読み取れなかったため、前に読み取った一覧をそのまま使います。しばらくしてからもう一度読み込んでください。",
  "mcpToolChanges.unfinishedNone":
    "{name} のツール一覧を最後まで読み取れませんでした。最後まで読み取るまで、このアカウントのツールは使えません。しばらくしてからもう一度読み込んでください。",
};
