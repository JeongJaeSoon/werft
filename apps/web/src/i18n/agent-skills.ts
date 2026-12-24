export const agentSkillsKo = {
  "agentSkills.title": "스킬",
  "agentSkills.description":
    "스킬 라이브러리에서 승인된 스킬 가운데 이 에이전트가 쓸 것을 고릅니다. 바꾼 것은 다음 메시지부터 적용됩니다.",
  "agentSkills.empty": "이 에이전트가 쓰는 스킬이 없습니다.",
  "agentSkills.library": "스킬 라이브러리",
  "agentSkills.fromWorkspace": "워크스페이스",
  "agentSkills.locked": "워크스페이스가 정한 것이라 여기서 바꿀 수 없습니다.",
  "agentSkills.noVersion": "현재 버전 없음",
  "agentSkills.what": "하는 일",
  "agentSkills.use": "사용",
  "agentSkills.useOf": "{name} 사용",
  "agentSkills.versionOf": "{name} 버전",
  "agentSkills.actions": "더 보기",
  "agentSkills.menu": "{name} 메뉴",
  "agentSkills.remove": "빼기",
  "agentSkills.removeTitle": "{name}을(를) 이 에이전트에서 뺄까요?",
  "agentSkills.removeConsequence":
    "목록에서 사라지고 고른 버전도 남지 않습니다. 잠깐 쓰지 않으려면 빼지 말고 스위치를 끄세요. 끈 스킬은 목록에 남아 다시 켤 수 있고, 이 에이전트가 쓰지 못하게 막아 둡니다.",
  "agentSkills.removed": "{name}을(를) 뺐습니다.",
  "agentSkills.add": "스킬 추가",
  "agentSkills.addDescription":
    "추가하면 바로 켜지고 다음 메시지부터 쓸 수 있습니다.",
  "agentSkills.noneToAdd":
    "추가할 수 있는 스킬이 없습니다. 승인된 버전이 있는 스킬만 추가할 수 있습니다.",
  "agentSkills.skill": "스킬",
  "agentSkills.version": "버전",
  "agentSkills.mode": "모드",
  "agentSkills.pick": "고르세요",
  "agentSkills.save": "지정",
  "agentSkills.saving": "지정하는 중…",
  "agentSkills.saved": "{name}을(를) 지정했습니다.",
  "agentSkills.addSubmit": "추가",
  "agentSkills.adding": "추가하는 중…",
  "agentSkills.added": "{name}을(를) 추가했습니다.",
  "agentSkills.changed": "{name} 설정을 저장했습니다.",
  "agentSkills.gone":
    "{name}은(는) 그사이 이 에이전트에서 빠져 바꾸지 않았습니다. 쓰려면 다시 추가하세요.",
  "agentSkills.followOff":
    "{name}은(는) 꺼져 있어 바꾸지 않았습니다. 켠 뒤 현재 버전을 따라가게 하세요.",
  "agentSkills.hidden": "관리자가 숨김",
  "agentSkills.hiddenNote":
    "이 스킬은 워크스페이스 설정에서 꺼져 있습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
  "agentSkills.withdrawn": "회수됨",
  "agentSkills.withdrawnNote":
    "이 스킬의 저장소가 제거되었습니다. 세션은 다음 턴부터 이 스킬 없이 돕니다.",
  "newSession.skillRequiredUnsupported":
    "이 에이전트의 엔진은 스킬을 받지 않는데 {name} 스킬이 필수로 지정되어 있습니다. 에이전트나 워크스페이스의 스킬 지정에서 {name}을(를) 빼야 세션을 시작할 수 있습니다.",
  "newSession.skillRefused":
    "{name} 스킬을 이 세션에 줄 수 없어 시작할 수 없습니다. 에이전트의 설정 탭에서 지정을 확인하세요.",
  "newSession.skillsUnsupported":
    "이 에이전트의 실행 환경은 스킬을 지원하지 않습니다. 에이전트나 워크스페이스의 스킬 지정을 확인하세요.",
  "newSession.skillToolMissing":
    "{name} 스킬을 쓰려면 지금 설정의 도구에 Skill이 있어야 합니다. 에이전트 카드의 도구에 Skill을 더해 저장하거나 에이전트의 스킬 지정에서 이 스킬을 빼세요.",
} as const;

export const agentSkillsEn = {
  "agentSkills.title": "Skills",
  "agentSkills.description":
    "Choose which approved skills from the Skill library this agent uses. A change applies from the next message.",
  "agentSkills.empty": "This agent uses no skills.",
  "agentSkills.library": "Skill library",
  "agentSkills.fromWorkspace": "Workspace",
  "agentSkills.locked": "Set by the workspace, so it cannot be changed here.",
  "agentSkills.noVersion": "No current version",
  "agentSkills.what": "What it does",
  "agentSkills.use": "Use",
  "agentSkills.useOf": "Use {name}",
  "agentSkills.versionOf": "{name} version",
  "agentSkills.actions": "More",
  "agentSkills.menu": "{name} menu",
  "agentSkills.remove": "Remove",
  "agentSkills.removeTitle": "Remove {name} from this agent?",
  "agentSkills.removeConsequence":
    "It leaves the list, and the version you picked is not kept. To stop using it for a while, turn its switch off instead. A skill that is off stays in the list, can be turned on again, and is kept from this agent.",
  "agentSkills.removed": "Removed {name}.",
  "agentSkills.add": "Add skill",
  "agentSkills.addDescription":
    "It is on as soon as you add it and can be used from the next message.",
  "agentSkills.noneToAdd":
    "There is no skill to add. Only skills with an approved version can be added.",
  "agentSkills.skill": "Skill",
  "agentSkills.version": "Version",
  "agentSkills.mode": "Mode",
  "agentSkills.pick": "Choose",
  "agentSkills.save": "Attach",
  "agentSkills.saving": "Attaching…",
  "agentSkills.saved": "Attached {name}.",
  "agentSkills.addSubmit": "Add",
  "agentSkills.adding": "Adding…",
  "agentSkills.added": "Added {name}.",
  "agentSkills.changed": "Saved the settings of {name}.",
  "agentSkills.gone":
    "{name} was removed from this agent in the meantime, so nothing changed. Add it again to use it.",
  "agentSkills.followOff":
    "{name} is off, so nothing changed. Turn it on, then have it follow the current version.",
  "agentSkills.hidden": "Hidden by an admin",
  "agentSkills.hiddenNote":
    "This skill is off in the workspace settings. Sessions run without it from their next turn.",
  "agentSkills.withdrawn": "Withdrawn",
  "agentSkills.withdrawnNote":
    "This skill's repository was removed. Sessions run without it from their next turn.",
  "newSession.skillRequiredUnsupported":
    "This agent's engine takes no skills, but {name} is attached as required. Remove {name} from the agent's or the workspace's skill attachments to start a session.",
  "newSession.skillRefused":
    "The session cannot start because the {name} skill cannot be given to it. Check its attachment on the agent's Settings tab.",
  "newSession.skillsUnsupported":
    "This agent's runtime does not support skills. Check the agent's and the workspace's skill attachments.",
  "newSession.skillToolMissing":
    "The {name} skill needs the Skill tool in the current settings' tools. Add Skill to the agent card's tools and save, or remove the skill from the agent's skill attachments.",
} as const satisfies Record<keyof typeof agentSkillsKo, string>;

export const agentSkillsJa = {
  "agentSkills.title": "スキル",
  "agentSkills.description":
    "スキルライブラリで承認されたスキルのうち、このエージェントが使うものを選びます。変更は次のメッセージから適用されます。",
  "agentSkills.empty": "このエージェントが使うスキルはありません。",
  "agentSkills.library": "スキルライブラリ",
  "agentSkills.fromWorkspace": "ワークスペース",
  "agentSkills.locked":
    "ワークスペースで決めているため、ここでは変更できません。",
  "agentSkills.noVersion": "現在のバージョンなし",
  "agentSkills.what": "内容",
  "agentSkills.use": "使用",
  "agentSkills.useOf": "{name} を使用",
  "agentSkills.versionOf": "{name} のバージョン",
  "agentSkills.actions": "その他",
  "agentSkills.menu": "{name} のメニュー",
  "agentSkills.remove": "外す",
  "agentSkills.removeTitle": "{name} をこのエージェントから外しますか?",
  "agentSkills.removeConsequence":
    "一覧から消え、選んだバージョンも残りません。しばらく使わないだけなら、外さずにスイッチをオフにしてください。オフにしたスキルは一覧に残って再びオンにでき、このエージェントが使えないようにします。",
  "agentSkills.removed": "{name} を外しました。",
  "agentSkills.add": "スキルを追加",
  "agentSkills.addDescription":
    "追加するとすぐにオンになり、次のメッセージから使えます。",
  "agentSkills.noneToAdd":
    "追加できるスキルがありません。承認済みのバージョンがあるスキルだけを追加できます。",
  "agentSkills.skill": "スキル",
  "agentSkills.version": "バージョン",
  "agentSkills.mode": "モード",
  "agentSkills.pick": "選択してください",
  "agentSkills.save": "指定",
  "agentSkills.saving": "指定しています…",
  "agentSkills.saved": "{name} を指定しました。",
  "agentSkills.addSubmit": "追加",
  "agentSkills.adding": "追加しています…",
  "agentSkills.added": "{name} を追加しました。",
  "agentSkills.changed": "{name} の設定を保存しました。",
  "agentSkills.gone":
    "{name} はその間にこのエージェントから外されたため、変更していません。使うにはもう一度追加してください。",
  "agentSkills.followOff":
    "{name} はオフのため、変更していません。オンにしてから現在のバージョンに従わせてください。",
  "agentSkills.hidden": "管理者が非表示",
  "agentSkills.hiddenNote":
    "このスキルはワークスペースの設定でオフになっています。セッションは次のターンからこのスキルなしで動きます。",
  "agentSkills.withdrawn": "回収済み",
  "agentSkills.withdrawnNote":
    "このスキルのリポジトリは削除されました。セッションは次のターンからこのスキルなしで動きます。",
  "newSession.skillRequiredUnsupported":
    "このエージェントのエンジンはスキルを受け取りませんが、{name} が必須に指定されています。セッションを始めるには、エージェントかワークスペースのスキル指定から {name} を外してください。",
  "newSession.skillRefused":
    "{name} スキルをこのセッションに渡せないため、開始できません。エージェントの設定タブで指定を確認してください。",
  "newSession.skillsUnsupported":
    "このエージェントの実行環境はスキルに対応していません。エージェントとワークスペースのスキル指定を確認してください。",
  "newSession.skillToolMissing":
    "{name} スキルを使うには、現在の設定のツールに Skill が必要です。エージェントカードのツールに Skill を加えて保存するか、エージェントのスキル指定からこのスキルを外してください。",
} as const satisfies Record<keyof typeof agentSkillsKo, string>;
