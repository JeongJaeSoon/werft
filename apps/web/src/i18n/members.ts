export const membersKo = {
  "members.title": "구성원",
  "members.empty": "아직 구성원이 없습니다.",
  "members.search": "이름이나 이메일로 찾기",
  "members.noMatch": "검색어에 맞는 구성원이 없습니다",
  "members.noMatchHint": "다른 이름이나 이메일로 찾아 보세요.",
  "members.clearSearch": "검색어 지우기",
  "members.column.name": "이름",
  "members.column.email": "이메일",
  "members.column.status": "상태",
  "members.column.role": "역할",
  "members.column.actions": "관리",
  "members.tableLabel": "구성원 표",
  "members.you": "나",
  "members.state.active": "활성",
  "members.state.suspended": "정지됨",
  "members.menuFor": "{name} 메뉴",
  "members.roleChanged":
    "{name}의 역할을 바꿨습니다. 지금 역할은 {role}입니다.",
  "members.edit.result": "바꾸면 {name}의 역할은 {role}입니다.",
  "members.roleChangeConsequence":
    "바꾸는 즉시 이 사람이 할 수 있는 일이 새 역할에 맞게 바뀝니다.",
  "members.roleChangeConfirm": "역할 바꾸기",
  "members.disableSelf": "자기 자신은 비활성화할 수 없습니다.",
  "members.primaryOwnerKept": "먼저 프라이머리 오너를 넘기세요.",
  "members.disableLastAdmin":
    "하나뿐인 어드민은 비활성화할 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
  "members.roleSelf": "자기 자신의 역할은 바꿀 수 없습니다.",
  "members.roleLastAdmin":
    "하나뿐인 어드민의 역할은 바꿀 수 없습니다 — 다른 사람을 먼저 어드민으로 정하세요.",
  "members.roleAccountDisabled":
    "계정이 정지된 사람의 역할은 바꿀 수 없습니다 — 계정 정지를 먼저 풀어야 합니다.",
  "members.enableAccountDisabled":
    "계정이 정지된 사람은 여기서 다시 활성화할 수 없습니다 — 계정 정지를 먼저 풀어야 합니다.",
  "members.disable": "비활성화",
  "members.disableTitle": "{name} 계정을 비활성화할까요?",
  "members.disableStops":
    "이 사람의 웹 로그인과 개인 API 키가 바로 끊기고, 돌던 턴이 멈춥니다.",
  "members.disableFreezes": '"나만 보기" 세션은 얼어서 더 실행되지 않습니다.',
  "members.disableShared": "공유한 세션은 다른 구성원이 이어 씁니다.",
  "members.disableUndo":
    "다시 활성화하면 얼린 세션이 풀립니다. 끊긴 로그인과 키, 멈춘 턴은 돌아오지 않습니다. 그 전에는 구성원 줄의 '얼린 세션'에서 내용을 열지 않고 끝낼 수 있습니다.",
  "members.frozen.title": "얼린 세션",
  "members.frozen.intro":
    "이 구성원의 비공개 세션 가운데 얼어 있는 것입니다. 끝낸 세션은 열린 PR이 남아 있는 동안만 보입니다. 제목과 글은 여기에 나오지 않습니다. 다시 활성화하면 풀립니다.",
  "members.frozen.empty": "얼린 세션이 없습니다.",
  "members.frozen.truncated":
    "얼린 세션이 많아 가장 오래 얼어 있던 200개 안에서만 보여 줍니다. 처리하면 나머지가 나옵니다.",
  "members.frozen.column.session": "세션",
  "members.frozen.column.agent": "에이전트",
  "members.frozen.column.status": "상태",
  "members.frozen.column.created": "만든 때",
  "members.frozen.column.pullRequests": "열린 PR",
  "members.frozen.state": "얼림",
  "members.frozen.ended": "끝남",
  "members.frozen.end": "세션 끝내기",
  "members.frozen.endFor": "{id} 세션 끝내기",
  "members.frozen.close": "PR 닫기",
  "members.frozen.closeFor": "{id}의 PR 닫기",
  "members.frozen.audit": "감사 보기로 읽기",
  "members.frozen.endTitle": "얼린 세션 끝내기: {id}",
  "members.frozen.closeTitle": "PR 닫기: {id}",
  "members.frozen.noRead": "내용은 열리지 않습니다. 감사 기록에 남습니다.",
  "members.frozen.endStops":
    "이 세션을 끝냅니다. 기다리던 승인과 질문은 취소되고, 다시 활성화해도 이어지지 않습니다. 열린 PR은 그대로 남으므로 따로 닫습니다.",
  "members.frozen.closeOnly":
    "GitHub에서 이 세션의 열린 PR을 닫기만 합니다. 브랜치와 커밋은 그대로 남습니다.",
  "members.frozen.reason": "사유",
  "members.frozen.reasonHint": "감사 기록에 남습니다. {max}자까지.",
  "members.frozen.reasonRequired": "사유를 적어 주세요.",
  "members.frozen.reasonTooLong": "사유는 {max}자까지입니다.",
  "members.frozen.result.closed": "닫힘",
  "members.frozen.result.merged": "이미 병합됨",
  "members.frozen.result.open": "닫지 못함",
  "members.frozen.result.none": "닫을 pull request가 없습니다.",
  "members.frozen.newTab": "(새 탭에서 열림)",
  "members.frozen.retry": "실패한 것 다시 시도",
  "members.frozen.done": "닫기",
  "members.disabled": "{name} 계정을 비활성화했습니다.",
  "members.disabledLeftWithoutAdmin":
    "{name} 계정을 비활성화했습니다. 이제 관리자가 없어 승인 요청을 받을 사람이 없는 에이전트: {agents}. 담당 팀에 활성 구성원을 추가하세요.",
  "members.enable": "다시 활성화",
  "members.enabled":
    "{name} 계정을 다시 활성화했습니다. 이제 다시 로그인할 수 있습니다.",
  "members.invite.title": "초대",
  "members.invite.email": "이메일",
  "members.invite.role": "역할",
  "members.invite.submit": "초대 링크 만들기",
  "members.invite.submitting": "만드는 중…",
  "members.invite.alreadyMember":
    "이미 이 워크스페이스의 구성원인 주소입니다. 초대하지 않아도 됩니다.",
  "members.invite.disabledHint":
    "{name}님은 비활성 상태의 구성원입니다. 다시 초대하지 말고 목록에서 다시 활성화하세요. SSO로만 로그인하던 계정은 비밀번호가 없어 초대를 수락할 수 없습니다.",
  "members.invite.link": "초대 링크",
  "members.invite.linkOnce":
    "이 링크는 지금 한 번만 보입니다. {expires}까지 쓸 수 있습니다.",
  "members.invite.copy": "링크 복사",
  "members.invite.copied": "초대 링크를 복사했습니다.",
  "members.invite.copyFailed":
    "초대 링크를 복사하지 못했습니다 — 링크 칸을 눌러 직접 복사하세요.",
  "members.invite.description":
    "받는 사람의 이메일과 역할을 정하면 한 번만 보이는 초대 링크를 만듭니다.",
  "members.invite.created": "초대 링크를 만들었습니다",
  "members.invite.createdDescription":
    "링크를 복사해 초대할 사람에게 직접 전하세요.",
  "members.invite.again": "다른 사람 초대",
  "members.invite.close": "닫기",
  "members.invite.leave.title": "링크를 복사하지 않고 나갈까요?",
  "members.invite.leave.consequence":
    "이 초대 링크는 다시 볼 수 없습니다. 나중에 링크가 필요하면 대기 중인 초대를 회수하고 새로 만들어야 합니다.",
  "members.invite.leave.confirm": "복사하지 않고 나가기",
  "members.invite.leave.cancel": "링크로 돌아가기",
  "members.invites.state.expired": "만료",
  "members.invites.state.pending": "초대 중",
  "members.invites.expiredAt": "{expires}에 만료됨",
  "members.invites.expires": "{expires}에 만료",
  "members.invites.expiryFor": "{email} 초대의 만료 시각",
  "members.invites.revoke": "회수",
  "members.invites.revokeTitle": "{email} 초대를 회수할까요?",
  "members.invites.revokeConsequence":
    "보낸 링크로는 더 가입할 수 없습니다. 다시 초대하려면 새 링크를 만들어 보내야 합니다.",
  "members.invites.revoked": "{email} 초대를 회수했습니다.",
  "members.withheld": "구성원 초대와 관리는 워크스페이스 어드민이 합니다.",
  "members.description": "워크스페이스에 속한 사람과 역할입니다.",
  "members.keys.open": "개인 API 키",
  "members.keys.title": "개인 API 키",
  "members.keys.intro":
    "{name} 님이 만든 키입니다. 키 값은 여기에 나오지 않습니다.",
  "members.keys.column.name": "이름",
  "members.keys.column.created": "만든 때",
  "members.keys.column.lastUsed": "마지막 사용",
  "members.keys.neverUsed": "없음",
  "members.keys.empty": "개인 API 키가 없습니다.",
  "members.keys.revokeTitle": "키 폐기: {key}",
  "members.keys.revokeStops": "이 키로 돌던 자동화가 바로 멈춥니다.",
  "members.keys.revokeUndo":
    "되돌릴 수 없습니다. 다시 쓰려면 새 키를 만들어야 합니다.",
  "members.keys.revokeShown": "키 주인의 API 키 화면에 까닭과 함께 표시됩니다.",
  "members.keys.revokeKeeps": "{name} 님의 로그인과 다른 키는 그대로입니다.",
  "members.keys.revokeConfirm": "키 폐기",
  "members.keys.reason": "이유",
  "members.keys.reasonHint":
    "감사 기록에 남고 키 주인에게도 보입니다. {max}자까지.",
  "members.keys.reasonRequired": "이유를 적으세요.",
  "members.keys.reasonTooLong": "{max}자까지 적을 수 있습니다.",
  "members.keys.revokeFailed":
    "폐기됐는지 확인하지 못했습니다. 목록을 다시 불러와 확인하세요.",
  "members.keys.revoked": "{key} 키를 폐기했습니다.",
  "members.edit.title": "구성원 편집",
  "members.edit.disabledNote":
    "비활성 구성원의 역할은 다시 활성화한 뒤 바꿀 수 있습니다.",
  "members.roleHelp.admin":
    "워크스페이스 설정과 구성원·팀·초대를 모두 관리합니다.",
  "members.roleHelp.member": "자기 세션과 맡은 에이전트만 다룹니다.",
  "members.invite.open": "구성원 초대",
  "members.tabs": "구성원 보기",
  "members.tab.members": "구성원",
  "members.tab.teams": "팀",
  "members.filter.label": "역할로 보기",
  "members.filter.all": "전체",
  "members.filter.empty": "{role} 역할인 사람이 없습니다.",
};

export const membersEn: Record<keyof typeof membersKo, string> = {
  "members.title": "Members",
  "members.empty": "No members yet.",
  "members.search": "Find by name or email",
  "members.noMatch": "No members match",
  "members.noMatchHint": "Try another name or email.",
  "members.clearSearch": "Clear search",
  "members.column.name": "Name",
  "members.column.email": "Email",
  "members.column.status": "Status",
  "members.column.role": "Role",
  "members.column.actions": "Manage",
  "members.tableLabel": "Members table",
  "members.you": "You",
  "members.state.active": "Active",
  "members.state.suspended": "Suspended",
  "members.menuFor": "Menu for {name}",
  "members.roleChanged": "{name} is now {role}.",
  "members.edit.result": "If you change it, {name}'s role is {role}.",
  "members.roleChangeConsequence":
    "What they can do changes to match the new role as soon as you confirm.",
  "members.roleChangeConfirm": "Change role",
  "members.disableSelf": "You cannot disable yourself.",
  "members.primaryOwnerKept": "Transfer primary owner first.",
  "members.disableLastAdmin":
    "The only admin cannot be disabled — make someone else an admin first.",
  "members.roleSelf": "You cannot change your own role.",
  "members.roleLastAdmin":
    "The only admin's role cannot change — make someone else an admin first.",
  "members.roleAccountDisabled":
    "A suspended account's role cannot change — lift the suspension first.",
  "members.enableAccountDisabled":
    "A suspended account cannot be re-enabled here — lift the suspension first.",
  "members.disable": "Disable",
  "members.disableTitle": "Disable {name}?",
  "members.disableStops":
    "Their web logins and personal API keys stop working right away, and their running turns stop.",
  "members.disableFreezes":
    'Their "Only me" sessions freeze and do not run again.',
  "members.disableShared": "Sessions they shared stay usable by other members.",
  "members.disableUndo":
    "Re-enabling them releases the frozen sessions. It does not restore logins, keys or stopped turns. Until then, you can end them from Frozen sessions on their row without opening their content.",
  "members.frozen.title": "Frozen sessions",
  "members.frozen.intro":
    "This member's private sessions that are frozen. An ended one stays only while a pull request of it is open. No titles or text appear here. Re-enabling the member releases them.",
  "members.frozen.empty": "No frozen sessions.",
  "members.frozen.truncated":
    "There are many frozen sessions, so only the 200 frozen longest are searched. More appear as these are handled.",
  "members.frozen.column.session": "Session",
  "members.frozen.column.agent": "Agent",
  "members.frozen.column.status": "Status",
  "members.frozen.column.created": "Created",
  "members.frozen.column.pullRequests": "Open PRs",
  "members.frozen.state": "Frozen",
  "members.frozen.ended": "Ended",
  "members.frozen.end": "End session",
  "members.frozen.endFor": "End session {id}",
  "members.frozen.close": "Close PRs",
  "members.frozen.closeFor": "Close the pull requests of {id}",
  "members.frozen.audit": "Read in Audit view",
  "members.frozen.endTitle": "End the frozen session: {id}",
  "members.frozen.closeTitle": "Close pull requests: {id}",
  "members.frozen.noRead":
    "Its content is not opened. This is kept in the audit log.",
  "members.frozen.endStops":
    "Ends this session. Pending approvals and questions are cancelled, and it does not go on even if the member is re-enabled. Open pull requests stay open, so close them separately.",
  "members.frozen.closeOnly":
    "Only closes this session's open pull requests on GitHub. Branches and commits stay.",
  "members.frozen.reason": "Reason",
  "members.frozen.reasonHint": "Kept in the audit log. Up to {max} characters.",
  "members.frozen.reasonRequired": "Enter a reason.",
  "members.frozen.reasonTooLong": "Keep the reason to {max} characters.",
  "members.frozen.result.closed": "Closed",
  "members.frozen.result.merged": "Already merged",
  "members.frozen.result.open": "Could not close",
  "members.frozen.result.none": "There was no pull request to close.",
  "members.frozen.newTab": "(opens in a new tab)",
  "members.frozen.retry": "Retry the failed ones",
  "members.frozen.done": "Done",
  "members.disabled": "{name} is disabled.",
  "members.disabledLeftWithoutAdmin":
    "{name} is disabled. These agents now have no admin, so no one can answer their approval requests: {agents}. Add an active member to their responsible team.",
  "members.enable": "Re-enable",
  "members.enabled": "{name} is re-enabled and can log in again.",
  "members.invite.title": "Invite",
  "members.invite.email": "Email",
  "members.invite.role": "Role",
  "members.invite.submit": "Create invite link",
  "members.invite.submitting": "Creating…",
  "members.invite.alreadyMember":
    "This address already belongs to a member of this workspace. No invite is needed.",
  "members.invite.disabledHint":
    "{name} is a disabled member. Re-enable them in the list instead of inviting again: an account that only logs in with SSO has no password and cannot accept an invite.",
  "members.invite.link": "Invite link",
  "members.invite.linkOnce":
    "This link is shown only now and works until {expires}.",
  "members.invite.copy": "Copy link",
  "members.invite.copied": "Invite link copied.",
  "members.invite.copyFailed":
    "Could not copy the invite link — select the link field and copy it yourself.",
  "members.invite.description":
    "Choose the email and role, and a link that is shown only once is made for them.",
  "members.invite.created": "Invite link created",
  "members.invite.createdDescription":
    "Copy the link and send it to the person yourself.",
  "members.invite.again": "Invite someone else",
  "members.invite.close": "Close",
  "members.invite.leave.title": "Leave without copying the link?",
  "members.invite.leave.consequence":
    "This invite link can't be shown again. If you need it later, revoke the pending invite and create a new one.",
  "members.invite.leave.confirm": "Leave without copying",
  "members.invite.leave.cancel": "Back to the link",
  "members.invites.state.expired": "Expired",
  "members.invites.state.pending": "Invited",
  "members.invites.expiredAt": "Expired {expires}",
  "members.invites.expires": "Expires {expires}",
  "members.invites.expiryFor": "Expiry of the invite for {email}",
  "members.invites.revoke": "Revoke",
  "members.invites.revokeTitle": "Revoke the invite for {email}?",
  "members.invites.revokeConsequence":
    "The link you sent stops working. To invite them again, create and send a new link.",
  "members.invites.revoked": "The invite for {email} is revoked.",
  "members.withheld": "Workspace admins invite and manage members.",
  "members.description": "The people in this workspace and their roles.",
  "members.keys.open": "Personal API keys",
  "members.keys.title": "Personal API keys",
  "members.keys.intro": "Keys {name} created. Key values are not shown here.",
  "members.keys.column.name": "Name",
  "members.keys.column.created": "Created",
  "members.keys.column.lastUsed": "Last used",
  "members.keys.neverUsed": "Never",
  "members.keys.empty": "No personal API keys.",
  "members.keys.revokeTitle": "Revoke key: {key}",
  "members.keys.revokeStops":
    "Automations running on this key stop immediately.",
  "members.keys.revokeUndo":
    "This cannot be undone. A new key has to be created to replace it.",
  "members.keys.revokeShown":
    "The key's owner sees it, with your reason, on their API keys screen.",
  "members.keys.revokeKeeps": "{name}'s sign-in and other keys keep working.",
  "members.keys.revokeConfirm": "Revoke key",
  "members.keys.reason": "Reason",
  "members.keys.reasonHint":
    "Kept in the audit log and shown to the key's owner. Up to {max} characters.",
  "members.keys.reasonRequired": "Enter a reason.",
  "members.keys.reasonTooLong": "Use {max} characters or fewer.",
  "members.keys.revokeFailed":
    "Could not confirm whether the key was revoked. Reload the list and check.",
  "members.keys.revoked": "Revoked the key {key}.",
  "members.edit.title": "Edit member",
  "members.edit.disabledNote":
    "Re-enable this member before changing their role.",
  "members.roleHelp.admin":
    "Manages workspace settings, members, teams and invites.",
  "members.roleHelp.member":
    "Works with their own sessions and the agents they manage.",
  "members.invite.open": "Invite member",
  "members.tabs": "Members views",
  "members.tab.members": "Members",
  "members.tab.teams": "Teams",
  "members.filter.label": "Show by role",
  "members.filter.all": "All",
  "members.filter.empty": "No members with the {role} role.",
};

export const membersJa: Record<keyof typeof membersKo, string> = {
  "members.title": "メンバー",
  "members.empty": "メンバーはまだいません。",
  "members.search": "名前やメールで探す",
  "members.noMatch": "検索語に合うメンバーはいません",
  "members.noMatchHint": "別の名前やメールで探してみてください。",
  "members.clearSearch": "検索語をクリア",
  "members.column.name": "名前",
  "members.column.email": "メール",
  "members.column.status": "状態",
  "members.column.role": "ロール",
  "members.column.actions": "管理",
  "members.tableLabel": "メンバー一覧表",
  "members.you": "自分",
  "members.state.active": "有効",
  "members.state.suspended": "停止中",
  "members.menuFor": "{name}のメニュー",
  "members.roleChanged": "{name}のロールを{role}に変更しました。",
  "members.edit.result": "変更すると、{name}のロールは{role}になります。",
  "members.roleChangeConsequence":
    "変更するとすぐに、この人ができる操作が新しいロールに合わせて変わります。",
  "members.roleChangeConfirm": "ロールを変更",
  "members.disableSelf": "自分自身は無効化できません。",
  "members.primaryOwnerKept": "先にプライマリーオーナーを移してください。",
  "members.disableLastAdmin":
    "唯一の管理者は無効化できません。先にほかの人を管理者にしてください。",
  "members.roleSelf": "自分自身のロールは変更できません。",
  "members.roleLastAdmin":
    "唯一の管理者のロールは変更できません。先にほかの人を管理者にしてください。",
  "members.roleAccountDisabled":
    "アカウントが停止中のユーザーのロールは変更できません。先にアカウントの停止を解除してください。",
  "members.enableAccountDisabled":
    "アカウントが停止中のユーザーはここでは再有効化できません。先にアカウントの停止を解除してください。",
  "members.disable": "無効化",
  "members.disableTitle": "{name}のアカウントを無効化しますか？",
  "members.disableStops":
    "この人の Web ログインと個人 API キーはすぐに使えなくなり、実行中のターンは停止します。",
  "members.disableFreezes":
    "「自分だけ」のセッションは凍結され、それ以上実行されません。",
  "members.disableShared":
    "共有したセッションは他のメンバーが引き続き使えます。",
  "members.disableUndo":
    "再有効化すると凍結は解除されます。ログイン、キー、停止したターンは元に戻りません。それまでは、メンバーの行の「凍結セッション」から内容を開かずに終了できます。",
  "members.frozen.title": "凍結セッション",
  "members.frozen.intro":
    "このメンバーの非公開セッションのうち、凍結されているものです。終了したセッションは、オープン中の PR がある間だけ表示されます。タイトルと本文はここには表示されません。再有効化すると解除されます。",
  "members.frozen.empty": "凍結セッションはありません。",
  "members.frozen.truncated":
    "凍結セッションが多いため、凍結が古い 200 件の中だけを表示しています。処理すると残りが表示されます。",
  "members.frozen.column.session": "セッション",
  "members.frozen.column.agent": "エージェント",
  "members.frozen.column.status": "状態",
  "members.frozen.column.created": "作成日時",
  "members.frozen.column.pullRequests": "オープン中の PR",
  "members.frozen.state": "凍結",
  "members.frozen.ended": "終了",
  "members.frozen.end": "セッションを終了",
  "members.frozen.endFor": "セッション {id} を終了",
  "members.frozen.close": "PR をクローズ",
  "members.frozen.closeFor": "{id} の PR をクローズ",
  "members.frozen.audit": "監査閲覧で読む",
  "members.frozen.endTitle": "凍結セッションを終了: {id}",
  "members.frozen.closeTitle": "PR をクローズ: {id}",
  "members.frozen.noRead": "内容は開かれません。監査ログに残ります。",
  "members.frozen.endStops":
    "このセッションを終了します。待っていた承認と質問は取り消され、再有効化しても続きません。オープン中の PR はそのまま残るため、別途クローズします。",
  "members.frozen.closeOnly":
    "このセッションのオープン中の PR を GitHub でクローズするだけです。ブランチとコミットは残ります。",
  "members.frozen.reason": "理由",
  "members.frozen.reasonHint": "監査ログに残ります。{max} 文字まで。",
  "members.frozen.reasonRequired": "理由を入力してください。",
  "members.frozen.reasonTooLong": "理由は {max} 文字までです。",
  "members.frozen.result.closed": "クローズ済み",
  "members.frozen.result.merged": "マージ済み",
  "members.frozen.result.open": "クローズできませんでした",
  "members.frozen.result.none": "クローズする pull request はありません。",
  "members.frozen.newTab": "(新しいタブで開きます)",
  "members.frozen.retry": "失敗したものを再試行",
  "members.frozen.done": "閉じる",
  "members.disabled": "{name}のアカウントを無効化しました。",
  "members.disabledLeftWithoutAdmin":
    "{name}のアカウントを無効化しました。次のエージェントは管理者がいなくなり、承認リクエストに答える人がいません: {agents}。担当チームに有効なメンバーを追加してください。",
  "members.enable": "再有効化",
  "members.enabled":
    "{name}のアカウントを再有効化しました。再びログインできます。",
  "members.invite.title": "招待",
  "members.invite.email": "メールアドレス",
  "members.invite.role": "ロール",
  "members.invite.submit": "招待リンクを作成",
  "members.invite.submitting": "作成中…",
  "members.invite.alreadyMember":
    "このアドレスはすでにこのワークスペースのメンバーです。招待は不要です。",
  "members.invite.disabledHint":
    "{name}さんは無効化されたメンバーです。招待し直さずに、一覧から再有効化してください。SSO ログインのみで利用していたアカウントにはパスワードがないため、招待を承諾できません。",
  "members.invite.link": "招待リンク",
  "members.invite.linkOnce":
    "このリンクは今回のみ表示されます。{expires}まで使えます。",
  "members.invite.copy": "リンクをコピー",
  "members.invite.copied": "招待リンクをコピーしました。",
  "members.invite.copyFailed":
    "招待リンクをコピーできませんでした。リンク欄を選択して手動でコピーしてください。",
  "members.invite.description":
    "招待する人のメールアドレスとロールを指定すると、一度だけ表示される招待リンクを作成します。",
  "members.invite.created": "招待リンクを作成しました",
  "members.invite.createdDescription":
    "リンクをコピーして、招待する人に直接伝えてください。",
  "members.invite.again": "ほかの人を招待",
  "members.invite.close": "閉じる",
  "members.invite.leave.title": "リンクをコピーせずに閉じますか？",
  "members.invite.leave.consequence":
    "この招待リンクは再表示できません。あとでリンクが必要になった場合は、保留中の招待を取り消して新しく作成してください。",
  "members.invite.leave.confirm": "コピーせずに閉じる",
  "members.invite.leave.cancel": "リンクに戻る",
  "members.invites.state.expired": "期限切れ",
  "members.invites.state.pending": "招待中",
  "members.invites.expiredAt": "{expires}に期限切れ",
  "members.invites.expires": "有効期限 {expires}",
  "members.invites.expiryFor": "{email} への招待の有効期限",
  "members.invites.revoke": "取り消し",
  "members.invites.revokeTitle": "{email}への招待を取り消しますか？",
  "members.invites.revokeConsequence":
    "送信したリンクからは参加できなくなります。再度招待するには、新しいリンクを作成して送ってください。",
  "members.invites.revoked": "{email}への招待を取り消しました。",
  "members.withheld":
    "メンバーの招待と管理は、ワークスペースの管理者が行います。",
  "members.description": "このワークスペースに所属する人とロールです。",
  "members.keys.open": "個人 API キー",
  "members.keys.title": "個人 API キー",
  "members.keys.intro":
    "{name}さんが作成したキーです。キーの値はここには表示されません。",
  "members.keys.column.name": "名前",
  "members.keys.column.created": "作成日時",
  "members.keys.column.lastUsed": "最終使用",
  "members.keys.neverUsed": "なし",
  "members.keys.empty": "個人 API キーはありません。",
  "members.keys.revokeTitle": "キーの失効: {key}",
  "members.keys.revokeStops":
    "このキーで動いている自動処理はすぐに止まります。",
  "members.keys.revokeUndo":
    "元に戻せません。使い続けるには新しいキーを作成する必要があります。",
  "members.keys.revokeShown":
    "キーの持ち主の API キー画面に、理由とともに表示されます。",
  "members.keys.revokeKeeps": "{name}さんのログインと他のキーはそのままです。",
  "members.keys.revokeConfirm": "キーを失効",
  "members.keys.reason": "理由",
  "members.keys.reasonHint":
    "監査ログに残り、キーの持ち主にも表示されます。{max}文字まで。",
  "members.keys.reasonRequired": "理由を入力してください。",
  "members.keys.reasonTooLong": "{max}文字以内で入力してください。",
  "members.keys.revokeFailed":
    "失効できたか確認できませんでした。一覧を読み込み直して確認してください。",
  "members.keys.revoked": "{key}を失効させました。",
  "members.edit.title": "メンバーを編集",
  "members.edit.disabledNote":
    "無効のメンバーのロールは、再有効化してから変更できます。",
  "members.roleHelp.admin":
    "ワークスペース設定とメンバー・チーム・招待をすべて管理します。",
  "members.roleHelp.member":
    "自分のセッションと管理するエージェントだけを扱います。",
  "members.invite.open": "メンバーを招待",
  "members.tabs": "メンバーの表示",
  "members.tab.members": "メンバー",
  "members.tab.teams": "チーム",
  "members.filter.label": "ロールで表示",
  "members.filter.all": "すべて",
  "members.filter.empty": "{role}ロールのメンバーはいません。",
};
