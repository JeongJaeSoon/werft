export const memoryAccessKo = {
  "memoryAccess.value.off": "끄기",
  "memoryAccess.value.read_only": "읽기 전용",
  "memoryAccess.value.read_write": "읽고 쓰기",
  "memoryAccess.help.off": "세션에 기억 폴더를 펴지 않습니다.",
  "memoryAccess.help.read_only":
    "기억 폴더를 펴지만, 턴이 끝나면 바뀐 것을 버립니다.",
  "memoryAccess.help.read_write":
    "기억 폴더를 펴고, 턴이 끝나면 바뀐 파일을 거둡니다.",
  "memoryAccess.save": "저장",
  "memoryAccess.loading": "기억 설정을 불러오는 중",
  "memoryAccess.ceiling.title": "에이전트 기억",
  "memoryAccess.ceiling.hint":
    "에이전트마다 정한 기억 설정은 여기서 고른 범위를 넘지 않습니다. 범위를 좁혀도 저장해 둔 설정은 남습니다. 바꾸면 다음 턴부터 적용됩니다.",
  "memoryAccess.ceiling.row": "기억을 어디까지 쓰나",
  "memoryAccess.ceiling.does.off":
    "끄기: 어느 에이전트도 기억을 읽거나 남기지 않습니다.",
  "memoryAccess.ceiling.does.read_only":
    "읽기 전용: 지난 일을 읽기만 하고, 새로 남기지 않습니다.",
  "memoryAccess.ceiling.does.read_write":
    "읽고 쓰기: 지난 일을 읽고, 새로 알게 된 것을 남깁니다.",
  "memoryAccess.agent.title": "기억 설정",
  "memoryAccess.agent.hint":
    "워크스페이스에서 정한 범위를 넘지 않습니다. 담당 팀 밖 사람이 시킨 턴과 회사 밖 사람이 볼 수 있는 채널의 턴은 기억을 읽지도 저장하지도 않습니다.",
  "memoryAccess.agent.offIsNotErase":
    "끄기는 지우기가 아닙니다. 끄면 세션에 기억 폴더를 펴지 않을 뿐, 쌓인 기억은 그대로 남습니다.",
  "memoryAccess.agent.aboveCeiling":
    "워크스페이스에서 정한 범위({ceiling})를 넘어 고를 수 없습니다.",
  "memoryAccess.agent.capped.off":
    "워크스페이스에서 끄기로 정해 지금은 끄기로 동작합니다.",
  "memoryAccess.agent.capped.read_only":
    "워크스페이스에서 읽기 전용으로 정해 지금은 읽기 전용으로 동작합니다.",
  "memoryAccess.agent.restore.read_only":
    "범위를 다시 넓히면 저장해 둔 설정인 읽기 전용으로 돌아갑니다.",
  "memoryAccess.agent.restore.read_write":
    "범위를 다시 넓히면 저장해 둔 설정인 읽고 쓰기로 돌아갑니다.",
  "memoryAccess.agent.ceilingMoved":
    "그사이 워크스페이스에서 정한 범위가 좁아져 저장하지 못했습니다. 지금 범위 안에서 고르세요.",
} as const;

export const memoryAccessEn: Record<keyof typeof memoryAccessKo, string> = {
  "memoryAccess.value.off": "Off",
  "memoryAccess.value.read_only": "Read only",
  "memoryAccess.value.read_write": "Read and write",
  "memoryAccess.help.off": "Sessions get no memory folder.",
  "memoryAccess.help.read_only":
    "Sessions get the memory folder, and what a turn changed is dropped when it ends.",
  "memoryAccess.help.read_write":
    "Sessions get the memory folder, and the files a turn changed are kept when it ends.",
  "memoryAccess.save": "Save",
  "memoryAccess.loading": "Loading the memory setting",
  "memoryAccess.ceiling.title": "Agent memory",
  "memoryAccess.ceiling.hint":
    "No agent's memory setting goes beyond what you pick here. Narrowing it keeps each agent's saved setting. A change applies from the next turn.",
  "memoryAccess.ceiling.row": "How far memory can go",
  "memoryAccess.ceiling.does.off":
    "Off: no agent reads its memory or saves to it.",
  "memoryAccess.ceiling.does.read_only":
    "Read only: agents read what they kept and save nothing new.",
  "memoryAccess.ceiling.does.read_write":
    "Read and write: agents read what they kept and save what they learn.",
  "memoryAccess.agent.title": "Memory setting",
  "memoryAccess.agent.hint":
    "It never goes beyond what the workspace allows. Turns asked by people outside the managing team, and turns in channels people outside the company can see, neither read memory nor save to it.",
  "memoryAccess.agent.offIsNotErase":
    "Turning memory off does not erase it. Sessions just get no memory folder; what is stored stays.",
  "memoryAccess.agent.aboveCeiling":
    "Goes beyond what the workspace allows ({ceiling}), so it cannot be picked.",
  "memoryAccess.agent.capped.off":
    "The workspace set memory to Off, so it works as Off for now.",
  "memoryAccess.agent.capped.read_only":
    "The workspace set memory to Read only, so it works as Read only for now.",
  "memoryAccess.agent.restore.read_only":
    "If the workspace allows more again, it goes back to its saved setting, Read only.",
  "memoryAccess.agent.restore.read_write":
    "If the workspace allows more again, it goes back to its saved setting, Read and write.",
  "memoryAccess.agent.ceilingMoved":
    "The workspace now allows less than you picked, so nothing was saved. Pick within what it allows now.",
};

export const memoryAccessJa: Record<keyof typeof memoryAccessKo, string> = {
  "memoryAccess.value.off": "オフ",
  "memoryAccess.value.read_only": "読み取りのみ",
  "memoryAccess.value.read_write": "読み書き",
  "memoryAccess.help.off": "セッションにメモリフォルダを置きません。",
  "memoryAccess.help.read_only":
    "メモリフォルダを置きますが、ターンが終わると変更を捨てます。",
  "memoryAccess.help.read_write":
    "メモリフォルダを置き、ターンが終わると変更したファイルを取り込みます。",
  "memoryAccess.save": "保存",
  "memoryAccess.loading": "メモリ設定を読み込み中",
  "memoryAccess.ceiling.title": "エージェントのメモリ",
  "memoryAccess.ceiling.hint":
    "各エージェントのメモリ設定は、ここで選んだ範囲を超えません。範囲を狭めても、保存した設定は残ります。変更は次のターンから反映されます。",
  "memoryAccess.ceiling.row": "メモリをどこまで使うか",
  "memoryAccess.ceiling.does.off":
    "オフ: どのエージェントもメモリを読まず、保存もしません。",
  "memoryAccess.ceiling.does.read_only":
    "読み取りのみ: 残した内容を読むだけで、新しくは保存しません。",
  "memoryAccess.ceiling.does.read_write":
    "読み書き: 残した内容を読み、新しく分かったことを保存します。",
  "memoryAccess.agent.title": "メモリ設定",
  "memoryAccess.agent.hint":
    "ワークスペースで決めた範囲を超えません。担当チーム外の人が依頼したターンと、社外の人が見られるチャンネルのターンは、メモリを読むことも保存することもありません。",
  "memoryAccess.agent.offIsNotErase":
    "オフは削除ではありません。オフにするとセッションにメモリフォルダを置かないだけで、蓄えたメモリはそのまま残ります。",
  "memoryAccess.agent.aboveCeiling":
    "ワークスペースで決めた範囲({ceiling})を超えるため選べません。",
  "memoryAccess.agent.capped.off":
    "ワークスペースでオフに決めているため、今はオフとして動きます。",
  "memoryAccess.agent.capped.read_only":
    "ワークスペースで読み取りのみに決めているため、今は読み取りのみとして動きます。",
  "memoryAccess.agent.restore.read_only":
    "範囲を広げると、保存した設定の読み取りのみに戻ります。",
  "memoryAccess.agent.restore.read_write":
    "範囲を広げると、保存した設定の読み書きに戻ります。",
  "memoryAccess.agent.ceilingMoved":
    "その間にワークスペースで決めた範囲が狭くなったため保存できませんでした。今の範囲の中で選んでください。",
};
