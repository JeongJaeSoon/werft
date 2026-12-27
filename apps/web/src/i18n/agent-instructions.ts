export const agentInstructionsKo = {
  "agent.instructions.title": "에이전트 지침",
  "agent.instructions.intro":
    "에이전트 자체만 씁니다: 누구인지, 역할, 말투, 맡는 일, 하지 말 것. 저장소를 쓰는 에이전트라면 빌드·테스트·코딩 규칙은 저장소의 AGENTS.md에 둡니다.",
  "agent.instructions.empty": "아직 지침이 없습니다.",
  "agent.instructions.source": "지침",
  "agent.instructions.from": "어디서",
  "agent.instructions.changed": "마지막 변경",
  "agent.instructions.console": "콘솔 지침",
  "agent.instructions.here": "이 화면",
  "agent.instructions.edit": "변경",
  "agent.instructions.field": "지침 (Markdown)",
  "agent.instructions.size": "{bytes} / {max}바이트",
  "agent.instructions.tooBig":
    "{max}바이트를 넘어 저장할 수 없습니다. {over}바이트를 줄이세요.",
  "agent.instructions.long":
    "{warn}자를 넘는 지침입니다. 저장은 되지만 이 에이전트의 모든 실행이 그만큼 더 읽습니다.",
  "agent.instructions.pastConversation":
    "대화 턴에 싣기에는 긴 지침입니다. 작업은 이 지침을 다 읽지만, 대화에서는 지침 없이 답합니다.",
  "agent.instructions.secret":
    "비밀처럼 보이는 줄이 있습니다({lines}번째 줄). 비밀은 연결 설정에 넣으세요.",
  "agent.instructions.reflect":
    "열린 세션에도 다음 턴부터 반영됩니다. 도구와 모델도 같습니다.",
  "agent.instructions.current": "지금 지침",
  "agent.instructions.draft": "초안",
  "agent.instructions.history": "변경 이력에서 지난 지침 보기",
};

export const agentInstructionsEn: Record<
  keyof typeof agentInstructionsKo,
  string
> = {
  "agent.instructions.title": "Agent instructions",
  "agent.instructions.intro":
    "Write only about the agent itself: who it is, its role and tone, the work it takes on and what it must not do. If the agent works in a repository, keep build, test and coding rules in that repository's AGENTS.md.",
  "agent.instructions.empty": "No instructions yet.",
  "agent.instructions.source": "Instruction",
  "agent.instructions.from": "From",
  "agent.instructions.changed": "Last changed",
  "agent.instructions.console": "Console instructions",
  "agent.instructions.here": "This screen",
  "agent.instructions.edit": "Change",
  "agent.instructions.field": "Instructions (Markdown)",
  "agent.instructions.size": "{bytes} / {max} bytes",
  "agent.instructions.tooBig":
    "Over {max} bytes by {over}, so it cannot be saved. Shorten it.",
  "agent.instructions.long":
    "These instructions are over {warn} characters. They can be saved, but every run of this agent reads that much more.",
  "agent.instructions.pastConversation":
    "These instructions are too long for a conversation turn. Tasks read them whole, but the agent answers in conversations without them.",
  "agent.instructions.secret":
    "Some lines look like secrets (line {lines}). Put secrets in a connection's settings.",
  "agent.instructions.reflect":
    "Open sessions use them from their next turn, tools and model included.",
  "agent.instructions.current": "Current",
  "agent.instructions.draft": "Draft",
  "agent.instructions.history": "See earlier instructions in Change history",
};

export const agentInstructionsJa: Record<
  keyof typeof agentInstructionsKo,
  string
> = {
  "agent.instructions.title": "エージェントへの指示",
  "agent.instructions.intro":
    "エージェント自身のことだけを書きます：誰か、役割、口調、引き受ける仕事、してはいけないこと。リポジトリを使うエージェントなら、ビルド・テスト・コーディングのルールはリポジトリの AGENTS.md に置きます。",
  "agent.instructions.empty": "まだ指示がありません。",
  "agent.instructions.source": "指示",
  "agent.instructions.from": "場所",
  "agent.instructions.changed": "最終変更",
  "agent.instructions.console": "コンソールの指示",
  "agent.instructions.here": "この画面",
  "agent.instructions.edit": "変更",
  "agent.instructions.field": "指示（Markdown）",
  "agent.instructions.size": "{bytes} / {max} バイト",
  "agent.instructions.tooBig":
    "{max} バイトを超えているため保存できません。{over} バイト減らしてください。",
  "agent.instructions.long":
    "{warn} 文字を超える指示です。保存はできますが、このエージェントのすべての実行がその分多く読みます。",
  "agent.instructions.pastConversation":
    "会話のターンに載せるには長すぎる指示です。タスクは指示をすべて読みますが、会話では指示なしで答えます。",
  "agent.instructions.secret":
    "シークレットのように見える行があります（{lines} 行目）。シークレットは接続の設定に入れてください。",
  "agent.instructions.reflect":
    "開いているセッションにも次のターンから反映されます。ツールとモデルも同じです。",
  "agent.instructions.current": "現在の指示",
  "agent.instructions.draft": "下書き",
  "agent.instructions.history": "変更履歴で以前の指示を見る",
};
