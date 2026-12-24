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
  "memoryAccess.ceiling.title": "에이전트 기억 상한",
  "memoryAccess.ceiling.hint":
    "어느 에이전트의 기억 설정도 이 상한보다 높게 동작하지 않습니다. 어드민이 바꿀 수 있습니다.",
  "memoryAccess.ceiling.keep":
    "상한을 낮춰도 에이전트마다 저장한 설정은 지우지 않습니다. 다시 높이면 저장한 설정대로 돌아갑니다.",
  "memoryAccess.ceiling.lower.off":
    "저장하면 다음 턴부터 어느 에이전트도 기억 폴더를 펴지 않습니다.",
  "memoryAccess.ceiling.lower.read_only":
    "저장하면 다음 턴부터 어느 에이전트도 기억에 쓰지 못하고 읽기만 합니다.",
  "memoryAccess.agent.title": "기억 설정",
  "memoryAccess.agent.hint":
    "턴은 이 설정, 워크스페이스 상한, 그 턴의 판정 가운데 가장 낮은 것으로 동작합니다. 담당 팀 밖 사람이 시킨 턴과 회사 밖 사람이 볼 수 있는 채널의 턴은 기억을 읽지도 저장하지도 않습니다.",
  "memoryAccess.agent.offIsNotErase":
    "끄기는 지우기가 아닙니다. 끄면 세션에 기억 폴더를 펴지 않을 뿐, 쌓인 기억은 그대로 남습니다.",
  "memoryAccess.agent.aboveCeiling":
    "워크스페이스 상한({ceiling})보다 높아 고를 수 없습니다.",
  "memoryAccess.agent.capped.off":
    "워크스페이스 상한 때문에 지금은 끄기로 동작합니다.",
  "memoryAccess.agent.capped.read_only":
    "워크스페이스 상한 때문에 지금은 읽기 전용으로 동작합니다.",
  "memoryAccess.agent.restore.read_only":
    "상한을 다시 높이면 저장한 설정인 읽기 전용으로 돌아갑니다.",
  "memoryAccess.agent.restore.read_write":
    "상한을 다시 높이면 저장한 설정인 읽고 쓰기로 돌아갑니다.",
  "memoryAccess.agent.ceilingMoved":
    "그사이 워크스페이스 상한이 낮아져 저장하지 못했습니다. 다시 읽은 상한 안에서 고르세요.",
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
  "memoryAccess.ceiling.title": "Agent memory ceiling",
  "memoryAccess.ceiling.hint":
    "No agent's memory works above this ceiling. Admins can change it.",
  "memoryAccess.ceiling.keep":
    "Lowering the ceiling erases no agent's own setting. Raise it again and each agent works by its saved setting.",
  "memoryAccess.ceiling.lower.off":
    "Once saved, no agent gets a memory folder from its next turn.",
  "memoryAccess.ceiling.lower.read_only":
    "Once saved, every agent only reads its memory from its next turn and keeps nothing.",
  "memoryAccess.agent.title": "Memory setting",
  "memoryAccess.agent.hint":
    "A turn works by the lowest of this setting, the workspace ceiling and what the turn itself is allowed. Turns asked by people outside the managing team, and turns in channels people outside the company can see, neither read memory nor save to it.",
  "memoryAccess.agent.offIsNotErase":
    "Turning memory off does not erase it. Sessions just get no memory folder; what is stored stays.",
  "memoryAccess.agent.aboveCeiling":
    "Above the workspace ceiling ({ceiling}), so it cannot be picked.",
  "memoryAccess.agent.capped.off":
    "Because of the workspace ceiling, it works as Off for now.",
  "memoryAccess.agent.capped.read_only":
    "Because of the workspace ceiling, it works as Read only for now.",
  "memoryAccess.agent.restore.read_only":
    "Raise the ceiling again and it goes back to its saved setting, Read only.",
  "memoryAccess.agent.restore.read_write":
    "Raise the ceiling again and it goes back to its saved setting, Read and write.",
  "memoryAccess.agent.ceilingMoved":
    "The workspace ceiling was lowered meanwhile, so nothing was saved. Pick within the ceiling read again.",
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
  "memoryAccess.ceiling.title": "エージェントのメモリ上限",
  "memoryAccess.ceiling.hint":
    "どのエージェントのメモリ設定も、この上限より高くは動きません。管理者が変更できます。",
  "memoryAccess.ceiling.keep":
    "上限を下げても、エージェントごとに保存した設定は消しません。上限を戻すと保存した設定どおりに戻ります。",
  "memoryAccess.ceiling.lower.off":
    "保存すると、次のターンからどのエージェントもメモリフォルダを置きません。",
  "memoryAccess.ceiling.lower.read_only":
    "保存すると、次のターンからどのエージェントもメモリを読むだけで、書き込めません。",
  "memoryAccess.agent.title": "メモリ設定",
  "memoryAccess.agent.hint":
    "ターンは、この設定・ワークスペースの上限・そのターンの判定のうち最も低いもので動きます。担当チーム外の人が依頼したターンと、社外の人が見られるチャンネルのターンは、メモリを読むことも保存することもありません。",
  "memoryAccess.agent.offIsNotErase":
    "オフは削除ではありません。オフにするとセッションにメモリフォルダを置かないだけで、蓄えたメモリはそのまま残ります。",
  "memoryAccess.agent.aboveCeiling":
    "ワークスペースの上限({ceiling})より高いため選べません。",
  "memoryAccess.agent.capped.off":
    "ワークスペースの上限のため、今はオフとして動きます。",
  "memoryAccess.agent.capped.read_only":
    "ワークスペースの上限のため、今は読み取りのみとして動きます。",
  "memoryAccess.agent.restore.read_only":
    "上限を戻すと、保存した設定の読み取りのみに戻ります。",
  "memoryAccess.agent.restore.read_write":
    "上限を戻すと、保存した設定の読み書きに戻ります。",
  "memoryAccess.agent.ceilingMoved":
    "その間にワークスペースの上限が下がったため保存できませんでした。読み直した上限の範囲で選んでください。",
};
