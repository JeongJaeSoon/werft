import type { Locale } from "./i18n";

/**
 * Who may do what a page describes, by its path. A page without an entry is for
 * everyone who can open it. The tables of `roles-and-permissions` decide when
 * they differ.
 */
export const pageRoles: Record<string, Record<Locale, string>> = {
  "agents/assistant": {
    ko: "비서를 켜고 바꾸는 것은 오너가 할 수 있다.",
    en: "Owners turn the assistant on and change it.",
    ja: "アシスタントをオンにして変更できるのはオーナーです。",
  },
  "autonomy/routines": {
    ko: "팀 멤버도 만들 수 있다. 고치는 것은 만든 사람, 에이전트 관리자, 오너가 한다.",
    en: "Team members can create routines too. The creator, agent managers and owners change them.",
    ja: "チームメンバーも作成できます。変更できるのは、作成した人、エージェント管理者、オーナーです。",
  },
  "autonomy/proposals": {
    ko: "켜고 끄는 것은 에이전트 관리자와 오너가 할 수 있다.",
    en: "Agent managers and owners turn proposals on and off.",
    ja: "オン・オフを切り替えられるのは、エージェント管理者とオーナーです。",
  },
  "getting-started/first-agent": {
    ko: "오너가 할 수 있다. 멤버는 월 예산과 Slack 토큰만 오너에게 부탁한다.",
    en: "Owners can do all of it. Members ask an owner only for the monthly budget and the Slack token.",
    ja: "オーナーが行えます。メンバーは、月間予算と Slack トークンだけをオーナーに依頼します。",
  },
  "agents/create": {
    ko: "팀에 속한 멤버와 오너가 만들 수 있다. 고치고 삭제하는 것은 에이전트 관리자와 오너가 한다.",
    en: "Owners, and members who belong to a team, can create agents. Agent managers and owners change and delete them.",
    ja: "チームに所属するメンバーとオーナーが作成できます。変更と削除は、エージェント管理者とオーナーが行います。",
  },
  "agents/instructions-and-roles": {
    ko: "에이전트 관리자와 오너가 할 수 있다.",
    en: "Agent managers and owners can do this.",
    ja: "エージェント管理者とオーナーが行えます。",
  },
  "agents/managers": {
    ko: "에이전트 관리자와 오너가 할 수 있다.",
    en: "Agent managers and owners can do this.",
    ja: "エージェント管理者とオーナーが行えます。",
  },
  "agents/skills": {
    ko: "에이전트 관리자와 오너가 할 수 있다. 새 스킬의 등록과 승인은 오너만 한다.",
    en: "Agent managers and owners can do this. Only owners add and approve new skills.",
    ja: "エージェント管理者とオーナーが行えます。新しいスキルの登録と承認はオーナーだけが行います。",
  },
  "agents/memory": {
    ko: "기억의 범위는 에이전트 관리자와 오너가 정한다. 나에 관한 기억은 본인만 고친다.",
    en: "Agent managers and owners set what memory covers. Only you change the memory about you.",
    ja: "メモリの範囲は、エージェント管理者とオーナーが決めます。自分に関するメモリは本人だけが変更します。",
  },
  "agents/mcp-servers": {
    ko: "등록은 오너가 한다. 에이전트마다 켜고 끄는 것은 에이전트 관리자도 할 수 있다.",
    en: "Owners register servers. Agent managers can also turn them on and off for each agent.",
    ja: "登録はオーナーが行います。エージェントごとのオン・オフは、エージェント管理者も行えます。",
  },
  "agents/web-reading": {
    ko: "오너가 할 수 있다. 에이전트의 패키지 받기는 에이전트 관리자도 켜고 끈다.",
    en: "Owners can do this. Agent managers can also turn an agent's package downloads on and off.",
    ja: "オーナーが行えます。エージェントのパッケージ取得は、エージェント管理者もオン・オフできます。",
  },
  "agents/secrets": {
    ko: "에이전트 관리자와 오너가 할 수 있다. 워크스페이스의 값은 오너만 바꾼다.",
    en: "Agent managers and owners can do this. Only owners change workspace values.",
    ja: "エージェント管理者とオーナーが行えます。ワークスペースの値はオーナーだけが変更します。",
  },
  "agents/permissions": {
    ko: "에이전트 관리자와 오너가 할 수 있다.",
    en: "Agent managers and owners can do this.",
    ja: "エージェント管理者とオーナーが行えます。",
  },
  "agents/network-access": {
    ko: "허용은 오너가 한다. 에이전트 관리자와 주소가 막힌 일을 시킨 사람은 요청할 수 있다.",
    en: "Owners allow addresses. Agent managers, and whoever asked for the work that was blocked, can request one.",
    ja: "許可はオーナーが行います。エージェント管理者と、アドレスがブロックされた仕事を依頼した人は、リクエストできます。",
  },
  "integrations/github": {
    ko: "연결은 오너가 한다. 에이전트의 저장소는 에이전트 관리자도 고를 수 있다.",
    en: "Owners connect GitHub. Agent managers can also choose an agent's repositories.",
    ja: "接続はオーナーが行います。エージェントのリポジトリは、エージェント管理者も選べます。",
  },
  "integrations/slack": {
    ko: "에이전트 관리자와 오너가 할 수 있다. 토큰 등록과 채널 읽기 범위는 오너만 바꾼다. 비공개 채널은 에이전트 관리자만 승인한다.",
    en: "Agent managers and owners can do this. Only owners register tokens and change which channels are read. Only agent managers approve private channels.",
    ja: "エージェント管理者とオーナーが行えます。トークンの登録とチャンネルの読み取り範囲は、オーナーだけが変更します。非公開チャンネルを承認できるのはエージェント管理者だけです。",
  },
  "integrations/google-drive": {
    ko: "등록은 오너가 한다. 내 계정은 본인이 연결한다.",
    en: "Owners register it. Each person connects their own account.",
    ja: "登録はオーナーが行います。自分のアカウントは本人が接続します。",
  },
  members: {
    ko: "오너가 할 수 있다. 팀의 사람과 이름은 팀 관리자도 바꾼다.",
    en: "Owners can do this. Team managers also change their team's people and name.",
    ja: "オーナーが行えます。チームの人と名前は、チーム管理者も変更します。",
  },
  "usage-and-limits": {
    ko: "예산은 오너가 정한다. 에이전트 관리자와 팀 멤버는 맡은 에이전트의 사용량을 볼 수 있다.",
    en: "Owners set budgets. Agent managers and team members can see the usage of their agents.",
    ja: "予算はオーナーが決めます。エージェント管理者とチームメンバーは、担当するエージェントの使用量を見られます。",
  },
  achievements: {
    ko: "규칙은 오너가 바꾼다. 성과의 확인은 에이전트 관리자와 팀 멤버도 할 수 있다.",
    en: "Owners change the rules. Agent managers and team members can also review achievements.",
    ja: "ルールはオーナーが変更します。成果の確認は、エージェント管理者とチームメンバーも行えます。",
  },
  audit: {
    ko: "오너가 할 수 있다. 감사 보기와 보존 기간은 프라이머리 오너만 한다.",
    en: "Owners can do this. Only the primary owner uses the audit view and changes the retention period.",
    ja: "オーナーが行えます。監査閲覧と保存期間の変更は、プライマリーオーナーだけが行います。",
  },
  "hidden-conversations": {
    ko: "자기 개인 대화는 본인이 숨긴다. 그 밖의 대화를 숨기는 것과 삭제는 오너가 한다.",
    en: "People hide their own one-to-one conversations. Owners hide the others, and only they delete.",
    ja: "自分の個人会話は本人が非表示にします。ほかの会話の非表示と削除は、オーナーが行います。",
  },
  "run-server/self-hosting/model-connections": {
    ko: "오너가 할 수 있다.",
    en: "Owners can do this.",
    ja: "オーナーが行えます。",
  },
  "run-server/self-hosting/incident-response": {
    ko: "오너가 할 수 있다. 에이전트의 긴급 정지는 에이전트 관리자와 팀 멤버도 한다.",
    en: "Owners can do this. Agent managers and team members can also use an agent's emergency stop.",
    ja: "オーナーが行えます。エージェントの緊急停止は、エージェント管理者とチームメンバーも行えます。",
  },
  "run-server/self-hosting/sso": {
    ko: "프라이머리 오너가 할 수 있다. 다른 오너는 보기만 한다.",
    en: "The primary owner can do this. Other owners can only look.",
    ja: "プライマリーオーナーが行えます。ほかのオーナーは閲覧だけできます。",
  },
  "run-server/self-hosting/reference/sso-providers": {
    ko: "프라이머리 오너가 할 수 있다. 다른 오너는 보기만 한다.",
    en: "The primary owner can do this. Other owners can only look.",
    ja: "プライマリーオーナーが行えます。ほかのオーナーは閲覧だけできます。",
  },
  "run-server/self-hosting/explanation/isolation": {
    ko: "수준은 에이전트 관리자와 오너가 고른다. 가장 낮은 수준은 서버를 설치한 사람이 정한다.",
    en: "Agent managers and owners choose the level. Whoever installs the server sets the lowest one.",
    ja: "レベルはエージェント管理者とオーナーが選びます。最も低いレベルは、サーバーを設置した人が決めます。",
  },
  "run-server/self-hosting/explanation/outbound-traffic": {
    ko: "허용 주소는 오너가 바꾼다.",
    en: "Owners change the allowed addresses.",
    ja: "許可アドレスはオーナーが変更します。",
  },
};
