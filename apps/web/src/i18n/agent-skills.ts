export const agentSkillsKo = {
  "agentSkills.title": "스킬",
  "agentSkills.description":
    "이 에이전트의 세션이 쓰는 스킬입니다. 워크스페이스가 준 것은 여기서 바꿀 수 없고, 이 에이전트에 더하거나 좁힐 수 있습니다.",
  "agentSkills.empty": "이 에이전트에 닿는 스킬이 없습니다.",
  "agentSkills.fromWorkspace": "워크스페이스",
  "agentSkills.fromAgent": "이 에이전트",
  "agentSkills.locked": "워크스페이스가 준 지정이라 바꿀 수 없습니다.",
  "agentSkills.noVersion": "현재 버전 없음",
  "agentSkills.remove": "빼기",
  "agentSkills.removeFor": "{name} 빼기",
  "agentSkills.removed": "{name}을(를) 뺐습니다.",
  "agentSkills.add": "스킬 지정",
  "agentSkills.skill": "스킬",
  "agentSkills.version": "버전",
  "agentSkills.mode": "모드",
  "agentSkills.pick": "고르세요",
  "agentSkills.noApproved": "승인된 버전이 있는 스킬이 없습니다.",
  "agentSkills.noRequiredVersion":
    "필수로 쓸 수 있는 승인된 버전이 아직 없습니다. 금지로만 지정할 수 있습니다.",
  "agentSkills.save": "지정",
  "agentSkills.saving": "지정하는 중…",
  "agentSkills.saved": "{name}을(를) 지정했습니다.",
  "agentSkills.hidden": "관리자가 숨김",
  "agentSkills.hiddenNote":
    "이 스킬은 워크스페이스 설정에서 꺼져 있습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
  "agentSkills.withdrawn": "회수됨",
  "agentSkills.withdrawnNote":
    "이 스킬의 저장소가 제거되었습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
  "agentSkills.unsupported": "지원 안 됨",
  "newSession.skillRequiredUnsupported":
    "이 에이전트의 엔진은 스킬을 받지 않는데 {name} 스킬이 필수로 지정되어 있습니다. 에이전트나 워크스페이스의 스킬 지정에서 {name}을(를) 빼야 세션을 시작할 수 있습니다.",
  "newSession.skillRefused":
    "{name} 스킬을 이 세션에 줄 수 없어 시작할 수 없습니다. 에이전트의 접근 탭에서 지정을 확인하세요.",
  "newSession.skillsUnsupported":
    "이 에이전트의 실행 환경은 스킬을 지원하지 않습니다. 에이전트나 워크스페이스의 스킬 지정을 확인하세요.",
  "newSession.skillToolMissing":
    "{name} 스킬을 쓰려면 릴리스의 도구에 Skill이 있어야 합니다. 에이전트 카드의 도구에 Skill을 더해 새 릴리스를 만들거나 에이전트의 스킬 지정에서 이 스킬을 빼세요.",
} as const;

export const agentSkillsEn = {
  "agentSkills.title": "Skills",
  "agentSkills.description":
    "The skills this agent's sessions use. What the workspace gives cannot be changed here; you can add to it or narrow it for this agent.",
  "agentSkills.empty": "No skill reaches this agent.",
  "agentSkills.fromWorkspace": "Workspace",
  "agentSkills.fromAgent": "This agent",
  "agentSkills.locked": "Set by the workspace; it cannot be changed here.",
  "agentSkills.noVersion": "No current version",
  "agentSkills.remove": "Remove",
  "agentSkills.removeFor": "Remove {name}",
  "agentSkills.removed": "Removed {name}.",
  "agentSkills.add": "Attach a skill",
  "agentSkills.skill": "Skill",
  "agentSkills.version": "Version",
  "agentSkills.mode": "Mode",
  "agentSkills.pick": "Choose",
  "agentSkills.noApproved": "No skill has an approved version.",
  "agentSkills.noRequiredVersion":
    "No approved version can be required yet. This skill can only be forbidden.",
  "agentSkills.save": "Attach",
  "agentSkills.saving": "Attaching…",
  "agentSkills.saved": "Attached {name}.",
  "agentSkills.hidden": "Hidden by an admin",
  "agentSkills.hiddenNote":
    "This skill is off in the workspace settings. Sessions run without it from their next turn.",
  "agentSkills.withdrawn": "Withdrawn",
  "agentSkills.withdrawnNote":
    "This skill's repository was removed. Sessions run without it from their next turn.",
  "agentSkills.unsupported": "Not supported",
  "newSession.skillRequiredUnsupported":
    "This agent's engine takes no skills, but {name} is attached as required. Remove {name} from the agent's or the workspace's skill attachments to start a session.",
  "newSession.skillRefused":
    "The session cannot start because the {name} skill cannot be given to it. Check its attachment on the agent's Access tab.",
  "newSession.skillsUnsupported":
    "This agent's runtime does not support skills. Check the agent's and the workspace's skill attachments.",
  "newSession.skillToolMissing":
    "The {name} skill needs the Skill tool in the release's tools. Add Skill to the agent card's tools and make a new release, or remove the skill from the agent's skill attachments.",
} as const satisfies Record<keyof typeof agentSkillsKo, string>;

export const agentSkillsJa = {
  "agentSkills.title": "スキル",
  "agentSkills.description":
    "このエージェントのセッションが使うスキルです。ワークスペースが渡したものはここでは変えられず、このエージェントで追加したり絞ったりできます。",
  "agentSkills.empty": "このエージェントに届くスキルはありません。",
  "agentSkills.fromWorkspace": "ワークスペース",
  "agentSkills.fromAgent": "このエージェント",
  "agentSkills.locked": "ワークスペースの指定のため変更できません。",
  "agentSkills.noVersion": "現在のバージョンなし",
  "agentSkills.remove": "外す",
  "agentSkills.removeFor": "{name} を外す",
  "agentSkills.removed": "{name} を外しました。",
  "agentSkills.add": "スキルを指定",
  "agentSkills.skill": "スキル",
  "agentSkills.version": "バージョン",
  "agentSkills.mode": "モード",
  "agentSkills.pick": "選択してください",
  "agentSkills.noApproved": "承認済みのバージョンがあるスキルはありません。",
  "agentSkills.noRequiredVersion":
    "必須として使える承認済みのバージョンはまだありません。禁止としてのみ指定できます。",
  "agentSkills.save": "指定",
  "agentSkills.saving": "指定しています…",
  "agentSkills.saved": "{name} を指定しました。",
  "agentSkills.hidden": "管理者が非表示",
  "agentSkills.hiddenNote":
    "このスキルはワークスペースの設定でオフになっています。セッションは次のターンからこのスキルなしで動きます。",
  "agentSkills.withdrawn": "回収済み",
  "agentSkills.withdrawnNote":
    "このスキルのリポジトリは削除されました。セッションは次のターンからこのスキルなしで動きます。",
  "agentSkills.unsupported": "非対応",
  "newSession.skillRequiredUnsupported":
    "このエージェントのエンジンはスキルを受け取りませんが、{name} が必須に指定されています。セッションを始めるには、エージェントかワークスペースのスキル指定から {name} を外してください。",
  "newSession.skillRefused":
    "{name} スキルをこのセッションに渡せないため、開始できません。エージェントのアクセスタブで指定を確認してください。",
  "newSession.skillsUnsupported":
    "このエージェントの実行環境はスキルに対応していません。エージェントとワークスペースのスキル指定を確認してください。",
  "newSession.skillToolMissing":
    "{name} スキルを使うには、リリースのツールに Skill が必要です。エージェントカードのツールに Skill を加えて新しいリリースを作るか、エージェントのスキル指定からこのスキルを外してください。",
} as const satisfies Record<keyof typeof agentSkillsKo, string>;
