/** MCP servers > Google Drive, and the windows that connect an account to it. */
export const googleDriveKo = {
  "drive.about":
    "파일을 찾고 읽고 올리고, 문서와 시트와 슬라이드를 만들고 고칩니다.",
  "drive.kinds": "파일, 문서, 시트, 슬라이드",
  "drive.newFiles": "새 파일",
  "drive.folder": "기본 저장 폴더",
  "drive.folder.about":
    "공개 채널에서 부탁한 표, 문서, 발표 자료를 여기에 만듭니다. 누가 볼 수 있는지는 Google Drive에서 정합니다.",
  "drive.folder.none":
    "정하지 않았습니다. 표나 발표 자료를 부탁하면 파일로 줍니다.",
  "drive.folder.on":
    "{name}. 공개 채널에서 부탁한 표, 문서, 발표 자료를 여기에 만듭니다.",
  "drive.folder.closed":
    "{name}. 이 계정으로는 이 폴더에 만들 수 없어 파일로 줍니다. 다른 폴더를 고르세요.",
  "drive.folder.reading": "폴더를 읽는 중…",
  "drive.folder.pick": "폴더 고르기",
  "drive.folder.change": "변경",
  "drive.folder.no": "정하지 않음",
  "drive.folder.noBody": "부탁한 표나 발표 자료를 파일로 줍니다.",
  "drive.folder.search": "폴더 이름으로 찾기",
  "drive.folder.sharedDrive": "공유 드라이브",
  "drive.folder.readers": "볼 수 있는 사람: {who}",
  "drive.folder.anyone": "링크가 있는 누구나",
  "drive.folder.domain": "{name} 모두",
  "drive.folder.group": "{name} 그룹",
  "drive.folder.people": "따로 추가한 {count}명(이 계정 포함)",
  "drive.folder.unread": "누가 볼 수 있는지 읽지 못했습니다.",
  "drive.folder.noChoice":
    "이 계정으로 새 파일을 만들 수 있는 폴더가 없습니다. Google Drive에서 폴더에 이 계정을 추가한 뒤 다시 여세요.",
  "drive.folder.noMatch": "이 이름으로 새 파일을 만들 수 있는 폴더가 없습니다.",
  "drive.folder.more": "폴더가 더 있습니다. 이름으로 찾으세요.",
  "drive.folder.saved": "{name} 폴더를 기본 저장 폴더로 정했습니다.",
  "drive.folder.savedNone":
    "기본 저장 폴더를 정하지 않음으로 바꿨습니다. 부탁한 표나 발표 자료는 파일로 줍니다.",
  "drive.slides": "발표 자료를 쓰려면",
  "drive.slides.body":
    "이 계정에서 Google Slides 도구를 읽지 못했습니다. Google Cloud에서 Google Slides API와 Google Slides MCP API를 켠 뒤 도구를 다시 읽으세요. 지금 쓰는 도구는 그대로 됩니다.",
  "drive.accounts": "계정",
  "drive.accounts.body":
    "에이전트 계정을 켠 채널과 그 채널의 루틴에서는 에이전트 계정을, 다른 채널에서는 워크스페이스 계정을 씁니다. 개인 대화에서는 내 계정을 먼저 씁니다.",
  "drive.workspace.none":
    "모든 에이전트가 함께 씁니다. 누가 봐도 되는 폴더만 공유하세요.",
  "drive.workspace.again":
    "오너가 다시 연결할 때까지 이 계정을 쓰던 채널에서 Drive를 쓰지 못합니다.",
  "drive.agent": "그 에이전트만 볼 폴더가 있을 때 따로 연결합니다.",
  "drive.agent.pick":
    "계정은 에이전트의 MCP 서버 화면에서 연결합니다. 에이전트를 고르세요.",
  "drive.person.ready":
    "멤버가 {menu.account}의 ‘{menu.linkedAccounts}’에서 연결합니다.",
  "drive.person.notReady":
    "Google 로그인을 준비하면 멤버가 직접 연결할 수 있습니다.",
  "drive.layerOff": "연결을 받지 않도록 껐습니다.",
  "drive.connect": "계정 연결",
  "drive.connect.workspace": "워크스페이스 계정 연결",
  "drive.connect.agent": "에이전트 계정 연결",
  "drive.google": "Google로 로그인",
  "drive.google.workspace":
    "회사에서 함께 쓰려고 만든 Google 계정으로 로그인합니다.",
  "drive.google.prepare":
    "먼저 준비가 필요합니다. 회사에서 함께 쓰려고 만든 Google 계정으로 로그인합니다.",
  "drive.google.agent": "이 에이전트가 쓸 Google 계정으로 로그인합니다.",
  "drive.google.blocked":
    "오너가 MCP 서버 화면에서 Google 로그인을 먼저 준비해야 합니다.",
  "drive.key": "서비스 계정",
  "drive.key.body":
    "로그인하는 사람 없이, 이 계정에 공유한 폴더만 봅니다. 새 파일은 공유 드라이브에만 만들 수 있습니다.",
  "drive.key.title": "서비스 계정 연결",
  "drive.key.about":
    "Google Cloud 프로젝트에서 서비스 계정을 만들고 그 키 파일을 올립니다.",
  "drive.apis":
    "Google Drive, 문서, 스프레드시트, 슬라이드에 필요한 API를 켭니다",
  "drive.apis.body": "모두 8개이고 한 화면에서 함께 켭니다.",
  "drive.apis.open": "API 켜기",
  "drive.key.make": "서비스 계정을 만들고 JSON 키를 내려받습니다",
  "drive.key.makeBody":
    "회사 정책으로 키를 만들 수 없으면 Google Cloud 관리자에게 요청하거나 ‘Google로 로그인’을 쓰세요.",
  "drive.key.open": "서비스 계정 열기",
  "drive.key.upload": "키 파일을 올립니다",
  "drive.key.uploadBody": "저장한 뒤에는 다시 보이지 않습니다.",
  "drive.key.pick": "파일 고르기",
  "drive.key.pickAgain": "다른 파일 고르기",
  "drive.key.picked": "고른 파일: {name}",
  "drive.key.tooLarge": "서비스 계정의 키 파일이 아닙니다. 너무 큽니다.",
  "drive.key.next": "다음",
  "drive.key.checking": "연결을 확인하는 중…",
  "drive.share": "폴더 공유",
  "drive.share.body":
    "Google Drive에서 에이전트에게 보일 폴더에 이 주소를 추가하세요. 읽기만 할 폴더는 뷰어로, 고칠 폴더는 편집자로 추가합니다. 공유 드라이브에서는 편집자 대신 콘텐츠 관리자를 고릅니다.",
  "drive.share.copy": "주소 복사",
  "drive.share.copied": "복사됨",
  "drive.share.newFiles": "새 파일을 만들려면 공유 드라이브에 추가하세요.",
  "drive.share.newFilesBody":
    "서비스 계정에는 저장 공간이 없어, 내 드라이브의 폴더에서는 읽고 고치기만 됩니다. 주소가 추가되지 않으면 회사의 외부 공유 설정을 확인하세요.",
  "drive.share.wait": "공유한 폴더가 보이기까지 1분쯤 걸릴 수 있습니다.",
  "drive.share.folders": "보이는 폴더",
  "drive.share.none":
    "아직 보이는 폴더가 없습니다. 연결은 되었으니, 공유한 뒤 다시 확인하세요.",
  "drive.share.more": "이 밖에 더 있습니다.",
  "drive.share.check": "다시 확인",
  "drive.share.checking": "확인하는 중…",
  "drive.done": "완료",
  "drive.connected": "{email} 계정을 연결했습니다.",
  "drive.details.email": "계정",
  "drive.details.noEmail": "Google이 이메일을 알려 주지 않음",
  "drive.details.kind": "연결 방법",
  "drive.details.google": "Google 로그인",
  "drive.details.folders": "폴더 확인",
  "drive.details.again": "계정 바꾸기",
  "drive.disconnect":
    "저장한 로그인이나 키를 지우고, Google 로그인은 철회도 요청합니다. 에이전트 계정과 각자 연결한 계정은 그대로입니다. 다시 쓰려면 계정을 다시 연결하세요.",
  "drive.agentAccount.connected": "에이전트 계정으로 연결됨",
  "drive.agentAccount.connectedBody":
    "에이전트 계정을 켠 채널과 그 채널의 루틴에서 씁니다.",
  "drive.agentAccount.google":
    "Google 로그인 · 이 계정이 볼 수 있는 폴더와 파일만 봅니다. 에이전트 계정을 켠 채널과 그 채널의 루틴에서 씁니다.",
  "drive.agentAccount.key":
    "서비스 계정 · 공유받은 폴더만 봅니다. 에이전트 계정을 켠 채널과 그 채널의 루틴에서 씁니다.",
  "drive.agentAccount.again": "Google 계정의 연결이 끊겼습니다",
  "drive.agentAccount.againBody":
    "에이전트 관리자나 오너가 다시 연결할 때까지 에이전트 계정을 켠 채널과 그 채널의 루틴에서 Drive를 쓰지 못합니다.",
  "drive.agentAccount.workspace": "워크스페이스 계정을 쓰는 중",
  "drive.agentAccount.workspaceBody":
    "이 에이전트만 볼 폴더가 있으면 계정을 따로 연결하세요.",
  "drive.agentAccount.none": "연결한 계정이 없습니다",
  "drive.agentAccount.noneBody":
    "오너가 워크스페이스 계정을 연결하거나, 이 에이전트의 계정을 따로 연결하세요.",
  "drive.agentAccount.disconnect":
    "저장한 로그인이나 키를 지우고, Google 로그인은 철회도 요청합니다. 워크스페이스 계정은 그대로입니다. 다시 쓰려면 계정을 다시 연결하세요.",
  "drive.signIn": "Google 로그인",
  "drive.signIn.ready": "준비됨",
  "drive.signIn.notReady": "준비 안 됨",
  "drive.signIn.notReadyBody":
    "Google 계정으로 로그인하려면 처음 한 번 준비합니다. 서비스 계정만 쓰면 하지 않아도 됩니다.",
  "drive.signIn.prepare": "준비하기",
  "drive.signIn.change": "변경",
  "drive.setup": "Google 로그인 준비",
  "drive.setup.body":
    "처음 한 번만 합니다. Google Cloud 설정 권한이 필요합니다.",
  "drive.setup.cloud": "1. Google Cloud에서 준비",
  "drive.setup.project": "프로젝트를 고르거나 새로 만듭니다",
  "drive.setup.projectBody": "이미 쓰는 프로젝트가 있으면 그것으로 됩니다.",
  "drive.setup.projectOpen": "프로젝트 열기",
  "drive.setup.audience": "OAuth 동의 화면의 대상을 ‘내부’로 정합니다",
  "drive.setup.audienceBody":
    "회사 사람만 로그인할 수 있고, Google의 심사를 받지 않아도 됩니다. Google Workspace를 쓰는 회사의 프로젝트에서 고를 수 있습니다.",
  "drive.setup.audienceOpen": "동의 화면 열기",
  "drive.setup.scope": "권한 범위를 추가합니다",
  "drive.setup.scopeCopy": "권한 범위 복사",
  "drive.setup.client": "OAuth 클라이언트 ID를 만듭니다",
  "drive.setup.clientBody":
    "유형은 ‘웹 애플리케이션’을 고르고 ‘Use this client for an AI-powered agent’를 켭니다. 켜지 않으면 Google이 연결을 거절합니다. ‘승인된 리디렉션 URI’에는 이 주소를 붙여 넣습니다.",
  "drive.setup.redirectCopy": "리디렉션 주소 복사",
  "drive.setup.values": "2. 클라이언트 정보 입력",
  "drive.setup.valuesBody":
    "5단계에서 만든 값을 붙여 넣습니다. 비밀번호는 저장한 뒤 다시 보이지 않습니다.",
  "drive.setup.replaces":
    "바꾸면 지금 Google 로그인으로 연결한 계정이 모두 끊깁니다. 다시 로그인해야 합니다.",
  "drive.setup.clientId": "클라이언트 ID",
  "drive.setup.clientSecret": "클라이언트 보안 비밀번호",
  "drive.setup.saved":
    "Google 로그인을 준비했습니다. 이제 계정을 연결할 수 있습니다.",
  "drive.step": "{number}단계",
  "drive.newTab": "새 탭",
  "drive.range": "허용 범위",
  "drive.range.body":
    "파일을 휴지통에 넣을 때는 늘 사람에게 묻습니다. 다른 사람과 공유된 파일을 고칠 때도 먼저 묻습니다.",
  "drive.range.read": "읽기만 허용",
  "drive.range.all": "모두 허용",
  "drive.range.each": "도구마다 따로 정하기",
  "drive.range.eachCount": "도구 {count}개",
  "drive.range.show": "도구 보기",
  "drive.range.hide": "접기",
  "mcpImpact.counts":
    "영향받는 곳: 에이전트 {agents}개, 채널 {channels}개, 루틴 {routines}개",
  "mcpImpact.channels": "영향받는 곳: 채널 {channels}개, 루틴 {routines}개",
  "mcpImpact.counting": "영향받는 곳을 세는 중…",
  "mcpImpact.failed":
    "영향받는 곳을 세지 못했습니다. 해제하면 이 계정을 쓰던 곳에서 도구를 쓰지 못합니다.",
  "mcpRegister.title": "MCP 서버 등록",
  "mcpRegister.description":
    "준비된 서비스를 고르거나, 서버의 주소로 등록합니다.",
  "mcpRegister.taken": "이미 등록했습니다.",
  "mcpRegister.address": "서버 주소로 등록",
  "mcpRegister.addressBody": "다른 MCP 서버의 주소를 입력합니다.",
  "mcpRegister.adding": "등록하는 중…",
} as const;

export const googleDriveEn: Record<keyof typeof googleDriveKo, string> = {
  "drive.about":
    "Finds, reads and uploads files, and makes and edits documents, spreadsheets and slides.",
  "drive.kinds": "Files, Docs, Sheets, Slides",
  "drive.newFiles": "New files",
  "drive.folder": "Default folder",
  "drive.folder.about":
    "Tables, documents and slides asked for in public channels are made here. Who can open them is decided in Google Drive.",
  "drive.folder.none": "Not set. Tables and slides are handed over as files.",
  "drive.folder.on":
    "{name}. Tables, documents and slides asked for in public channels are made here.",
  "drive.folder.closed":
    "{name}. This account cannot make files in this folder, so they are handed over as files. Pick another folder.",
  "drive.folder.reading": "Reading folders…",
  "drive.folder.pick": "Pick a folder",
  "drive.folder.change": "Change",
  "drive.folder.no": "No folder",
  "drive.folder.noBody": "Tables and slides are handed over as files.",
  "drive.folder.search": "Find a folder by name",
  "drive.folder.sharedDrive": "Shared drive",
  "drive.folder.readers": "Who can see it: {who}",
  "drive.folder.anyone": "anyone with the link",
  "drive.folder.domain": "everyone at {name}",
  "drive.folder.group": "the group {name}",
  "drive.folder.people": "{count} added one by one, this account included",
  "drive.folder.unread": "Could not read who can see it.",
  "drive.folder.noChoice":
    "There is no folder this account can make new files in. Add the account to a folder in Google Drive, then open this again.",
  "drive.folder.noMatch":
    "No folder with this name takes new files from this account.",
  "drive.folder.more": "There are more folders. Find one by its name.",
  "drive.folder.saved": "{name} is now the default folder.",
  "drive.folder.savedNone":
    "No default folder is set now. Tables and slides are handed over as files.",
  "drive.slides": "To use slides",
  "drive.slides.body":
    "No Google Slides tools were read with this account. Turn on the Google Slides API and the Google Slides MCP API in Google Cloud, then read the tools again. The tools in use now keep working.",
  "drive.accounts": "Accounts",
  "drive.accounts.body":
    "Channels with the agent account on, and their routines, use the agent's account. Other channels use the workspace account. Direct conversations use your own account first.",
  "drive.workspace.none":
    "Every agent shares it. Share only folders that anyone here may see.",
  "drive.workspace.again":
    "Channels that used this account cannot use Drive until an owner connects it again.",
  "drive.agent": "For folders only that agent should see.",
  "drive.agent.pick":
    "An agent's account is connected on its MCP servers page. Pick an agent.",
  "drive.person.ready":
    "Members connect theirs under {menu.linkedAccounts} in {menu.account}.",
  "drive.person.notReady":
    "Once Google sign-in is set up, members can connect their own.",
  "drive.layerOff": "Turned off. No account can be connected here.",
  "drive.connect": "Connect account",
  "drive.connect.workspace": "Connect the workspace account",
  "drive.connect.agent": "Connect the agent account",
  "drive.google": "Sign in with Google",
  "drive.google.workspace":
    "Sign in with a Google account your company made to share.",
  "drive.google.prepare":
    "Needs setting up first. Then sign in with a Google account your company made to share.",
  "drive.google.agent": "Sign in with the Google account this agent will use.",
  "drive.google.blocked":
    "An owner must first set up Google sign-in on the MCP servers page.",
  "drive.key": "Service account",
  "drive.key.body":
    "Nobody signs in. It sees only the folders shared with it, and can create new files only in shared drives.",
  "drive.key.title": "Connect a service account",
  "drive.key.about":
    "Make a service account in a Google Cloud project and upload its key file.",
  "drive.apis": "Turn on the APIs that Drive, Docs, Sheets and Slides need",
  "drive.apis.body": "There are 8, turned on together on one page.",
  "drive.apis.open": "Turn on APIs",
  "drive.key.make": "Make a service account and download its JSON key",
  "drive.key.makeBody":
    "If your company's policy blocks keys, ask whoever manages your Google Cloud or use “Sign in with Google”.",
  "drive.key.open": "Open service accounts",
  "drive.key.upload": "Upload the key file",
  "drive.key.uploadBody": "It is never shown again once saved.",
  "drive.key.pick": "Choose file",
  "drive.key.pickAgain": "Choose another file",
  "drive.key.picked": "Chosen file: {name}",
  "drive.key.tooLarge": "Not a service account's key file: it is too large.",
  "drive.key.next": "Next",
  "drive.key.checking": "Checking the connection…",
  "drive.share": "Share folders",
  "drive.share.body":
    "In Google Drive, add this address to the folders agents may see. Add it as a viewer to read only, or as an editor to make changes. In a shared drive, pick content manager instead of editor.",
  "drive.share.copy": "Copy address",
  "drive.share.copied": "Copied",
  "drive.share.newFiles": "To create new files, add it to a shared drive.",
  "drive.share.newFilesBody":
    "A service account has no storage of its own, so in a folder of someone's My Drive it can only read and edit. If the address cannot be added, check your company's external sharing settings.",
  "drive.share.wait": "A shared folder can take about a minute to show up.",
  "drive.share.folders": "Folders it sees",
  "drive.share.none":
    "It sees no folder yet. The account is connected, so share a folder and check again.",
  "drive.share.more": "There are more.",
  "drive.share.check": "Check again",
  "drive.share.checking": "Checking…",
  "drive.done": "Done",
  "drive.connected": "Connected {email}.",
  "drive.details.email": "Account",
  "drive.details.noEmail": "Google did not give its email",
  "drive.details.kind": "Connected with",
  "drive.details.google": "Google sign-in",
  "drive.details.folders": "Check folders",
  "drive.details.again": "Change account",
  "drive.disconnect":
    "Deletes the stored sign-in or key, and asks Google to revoke a sign-in. Agent accounts and people's own stay as they are. Connect an account again to go on using it.",
  "drive.agentAccount.connected": "Connected with the agent's account",
  "drive.agentAccount.connectedBody":
    "Used in channels with the agent account on, and in their routines.",
  "drive.agentAccount.google":
    "Google sign-in · It sees only the folders and files this account can. Used in channels with the agent account on, and in their routines.",
  "drive.agentAccount.key":
    "Service account · It sees only the folders shared with it. Used in channels with the agent account on, and in their routines.",
  "drive.agentAccount.again": "The Google account was disconnected",
  "drive.agentAccount.againBody":
    "Channels with the agent account on, and their routines, cannot use Drive until an agent manager or an owner connects it again.",
  "drive.agentAccount.workspace": "Using the workspace account",
  "drive.agentAccount.workspaceBody":
    "Connect an account apart if a folder is for this agent alone to see.",
  "drive.agentAccount.none": "No account is connected",
  "drive.agentAccount.noneBody":
    "An owner can connect the workspace account, or connect one for this agent.",
  "drive.agentAccount.disconnect":
    "Deletes the stored sign-in or key, and asks Google to revoke a sign-in. The workspace account stays as it is. Connect an account again to go on using it.",
  "drive.signIn": "Google sign-in",
  "drive.signIn.ready": "Set up",
  "drive.signIn.notReady": "Not set up",
  "drive.signIn.notReadyBody":
    "Signing in with a Google account needs setting up once. You can skip it if you use only service accounts.",
  "drive.signIn.prepare": "Set up",
  "drive.signIn.change": "Change",
  "drive.setup": "Set up Google sign-in",
  "drive.setup.body":
    "You do this once. It needs permission to change Google Cloud settings.",
  "drive.setup.cloud": "1. In Google Cloud",
  "drive.setup.project": "Pick a project or make a new one",
  "drive.setup.projectBody": "One you already use will do.",
  "drive.setup.projectOpen": "Open projects",
  "drive.setup.audience":
    "Set the OAuth consent screen's audience to “Internal”",
  "drive.setup.audienceBody":
    "Only people in your company can sign in, and Google needs no review. It can be picked in a project of a company that uses Google Workspace.",
  "drive.setup.audienceOpen": "Open consent screen",
  "drive.setup.scope": "Add the scope",
  "drive.setup.scopeCopy": "Copy scope",
  "drive.setup.client": "Create an OAuth client ID",
  "drive.setup.clientBody":
    "Pick “Web application” and turn on “Use this client for an AI-powered agent”. Google refuses the connection without it. Paste this address under “Authorized redirect URIs”.",
  "drive.setup.redirectCopy": "Copy redirect address",
  "drive.setup.values": "2. Enter the client",
  "drive.setup.valuesBody":
    "Paste the values made in step 5. The secret is never shown again once saved.",
  "drive.setup.replaces":
    "Changing it disconnects every account connected with Google sign-in. Each must sign in again.",
  "drive.setup.clientId": "Client ID",
  "drive.setup.clientSecret": "Client secret",
  "drive.setup.saved":
    "Google sign-in is set up. You can connect accounts now.",
  "drive.step": "Step {number}",
  "drive.newTab": "new tab",
  "drive.range": "What is allowed",
  "drive.range.body":
    "Moving a file to the trash always asks a person. So does editing a file shared with others.",
  "drive.range.read": "Read only",
  "drive.range.all": "Everything",
  "drive.range.each": "Decide tool by tool",
  "drive.range.eachCount": "{count} tools",
  "drive.range.show": "Show tools",
  "drive.range.hide": "Hide",
  "mcpImpact.counts":
    "Affected: agents {agents}, channels {channels}, routines {routines}",
  "mcpImpact.channels": "Affected: channels {channels}, routines {routines}",
  "mcpImpact.counting": "Counting what is affected…",
  "mcpImpact.failed":
    "Could not count what is affected. What used this account loses its tools once disconnected.",
  "mcpRegister.title": "Register an MCP server",
  "mcpRegister.description":
    "Pick a ready service, or register a server by its address.",
  "mcpRegister.taken": "Already registered.",
  "mcpRegister.address": "Register by address",
  "mcpRegister.addressBody": "Enter another MCP server's address.",
  "mcpRegister.adding": "Registering…",
};

export const googleDriveJa: Record<keyof typeof googleDriveKo, string> = {
  "drive.about":
    "ファイルを探して読み、アップロードし、ドキュメント、シート、スライドを作って編集します。",
  "drive.kinds": "ファイル、ドキュメント、シート、スライド",
  "drive.newFiles": "新しいファイル",
  "drive.folder": "既定の保存フォルダ",
  "drive.folder.about":
    "公開チャンネルで頼まれた表、文書、発表資料をここに作ります。誰が見られるかはGoogle Driveで決めます。",
  "drive.folder.none": "未設定です。表や発表資料を頼むと、ファイルで渡します。",
  "drive.folder.on":
    "{name}。公開チャンネルで頼まれた表、文書、発表資料をここに作ります。",
  "drive.folder.closed":
    "{name}。このアカウントではこのフォルダに作れないため、ファイルで渡します。別のフォルダを選んでください。",
  "drive.folder.reading": "フォルダを読んでいます…",
  "drive.folder.pick": "フォルダを選ぶ",
  "drive.folder.change": "変更",
  "drive.folder.no": "設定しない",
  "drive.folder.noBody": "頼まれた表や発表資料をファイルで渡します。",
  "drive.folder.search": "フォルダを名前で探す",
  "drive.folder.sharedDrive": "共有ドライブ",
  "drive.folder.readers": "見られる人: {who}",
  "drive.folder.anyone": "リンクを知っている全員",
  "drive.folder.domain": "{name}の全員",
  "drive.folder.group": "{name}グループ",
  "drive.folder.people": "個別に追加した{count}人（このアカウントを含む）",
  "drive.folder.unread": "誰が見られるかを読み取れませんでした。",
  "drive.folder.noChoice":
    "このアカウントで新しいファイルを作れるフォルダがありません。Google Driveでフォルダにこのアカウントを追加してから、もう一度開いてください。",
  "drive.folder.noMatch":
    "この名前で新しいファイルを作れるフォルダがありません。",
  "drive.folder.more": "フォルダはほかにもあります。名前で探してください。",
  "drive.folder.saved": "{name}を既定の保存フォルダにしました。",
  "drive.folder.savedNone":
    "既定の保存フォルダを設定しないようにしました。頼まれた表や発表資料はファイルで渡します。",
  "drive.slides": "発表資料を使うには",
  "drive.slides.body":
    "このアカウントではGoogle スライドのツールを読み取れませんでした。Google CloudでGoogle Slides APIとGoogle Slides MCP APIをオンにしてから、ツールを読み直してください。今使っているツールはそのまま使えます。",
  "drive.accounts": "アカウント",
  "drive.accounts.body":
    "エージェントアカウントをオンにしたチャンネルとそのルーティンではエージェントのアカウントを、ほかのチャンネルではワークスペースのアカウントを使います。個人の会話では自分のアカウントを先に使います。",
  "drive.workspace.none":
    "すべてのエージェントが一緒に使います。誰が見てもよいフォルダだけを共有してください。",
  "drive.workspace.again":
    "オーナーがもう一度接続するまで、このアカウントを使っていたチャンネルではDriveを使えません。",
  "drive.agent": "専用のフォルダがあるときに接続します。",
  "drive.agent.pick":
    "アカウントはエージェントの MCP サーバー画面で接続します。エージェントを選んでください。",
  "drive.person.ready":
    "メンバーが「{menu.account}」の「{menu.linkedAccounts}」で接続します。",
  "drive.person.notReady":
    "Googleログインを準備すると、メンバーが自分で接続できます。",
  "drive.layerOff": "接続を受け付けないようにオフにしています。",
  "drive.connect": "アカウントを接続",
  "drive.connect.workspace": "ワークスペースのアカウントを接続",
  "drive.connect.agent": "エージェントのアカウントを接続",
  "drive.google": "Googleでログイン",
  "drive.google.workspace":
    "会社で共用するために作ったGoogleアカウントでログインします。",
  "drive.google.prepare":
    "先に準備が必要です。会社で共用するために作ったGoogleアカウントでログインします。",
  "drive.google.agent":
    "このエージェントが使うGoogleアカウントでログインします。",
  "drive.google.blocked":
    "先にオーナーがMCPサーバー画面でGoogleログインを準備する必要があります。",
  "drive.key": "サービスアカウント",
  "drive.key.body":
    "ログインする人はいません。このアカウントに共有したフォルダだけを見ます。新しいファイルは共有ドライブにだけ作れます。",
  "drive.key.title": "サービスアカウントを接続",
  "drive.key.about":
    "Google Cloudのプロジェクトでサービスアカウントを作り、そのキーファイルをアップロードします。",
  "drive.apis":
    "Google Drive、ドキュメント、スプレッドシート、スライドに必要なAPIをオンにします",
  "drive.apis.body": "全部で8つあり、1つの画面でまとめてオンにします。",
  "drive.apis.open": "APIをオンにする",
  "drive.key.make": "サービスアカウントを作り、JSONキーをダウンロードします",
  "drive.key.makeBody":
    "会社のポリシーでキーを作れないときは、Google Cloudの管理者に依頼するか「Googleでログイン」を使ってください。",
  "drive.key.open": "サービスアカウントを開く",
  "drive.key.upload": "キーファイルをアップロードします",
  "drive.key.uploadBody": "保存した後はもう表示されません。",
  "drive.key.pick": "ファイルを選ぶ",
  "drive.key.pickAgain": "別のファイルを選ぶ",
  "drive.key.picked": "選んだファイル: {name}",
  "drive.key.tooLarge":
    "サービスアカウントのキーファイルではありません。大きすぎます。",
  "drive.key.next": "次へ",
  "drive.key.checking": "接続を確認しています…",
  "drive.share": "フォルダの共有",
  "drive.share.body":
    "Google Driveで、エージェントに見せるフォルダにこのアドレスを追加してください。読むだけのフォルダは閲覧者、編集するフォルダは編集者として追加します。共有ドライブでは編集者の代わりにコンテンツ管理者を選びます。",
  "drive.share.copy": "アドレスをコピー",
  "drive.share.copied": "コピーしました",
  "drive.share.newFiles":
    "新しいファイルを作るには共有ドライブに追加してください。",
  "drive.share.newFilesBody":
    "サービスアカウントには保存容量がないため、マイドライブのフォルダでは読むことと編集だけができます。アドレスを追加できないときは、会社の外部共有の設定を確認してください。",
  "drive.share.wait":
    "共有したフォルダが見えるまで1分ほどかかることがあります。",
  "drive.share.folders": "見えるフォルダ",
  "drive.share.none":
    "まだ見えるフォルダがありません。接続はできているので、共有してからもう一度確認してください。",
  "drive.share.more": "このほかにもあります。",
  "drive.share.check": "もう一度確認",
  "drive.share.checking": "確認しています…",
  "drive.done": "完了",
  "drive.connected": "{email}のアカウントを接続しました。",
  "drive.details.email": "アカウント",
  "drive.details.noEmail": "Googleがメールアドレスを知らせていません",
  "drive.details.kind": "接続方法",
  "drive.details.google": "Googleログイン",
  "drive.details.folders": "フォルダを確認",
  "drive.details.again": "アカウントを変更",
  "drive.disconnect":
    "保存したログイン情報やキーを削除し、Googleログインには取り消しも依頼します。エージェントのアカウントと各自が接続したアカウントはそのままです。また使うにはアカウントを接続し直してください。",
  "drive.agentAccount.connected": "エージェントのアカウントで接続済み",
  "drive.agentAccount.connectedBody":
    "エージェントアカウントをオンにしたチャンネルとそのルーティンで使います。",
  "drive.agentAccount.google":
    "Googleログイン · このアカウントが見られるフォルダとファイルだけを見ます。エージェントアカウントをオンにしたチャンネルとそのルーティンで使います。",
  "drive.agentAccount.key":
    "サービスアカウント · 共有されたフォルダだけを見ます。エージェントアカウントをオンにしたチャンネルとそのルーティンで使います。",
  "drive.agentAccount.again": "Googleアカウントの接続が切れました",
  "drive.agentAccount.againBody":
    "エージェント管理者かオーナーがもう一度接続するまで、エージェントアカウントをオンにしたチャンネルとそのルーティンではDriveを使えません。",
  "drive.agentAccount.workspace": "ワークスペースのアカウントを使用中",
  "drive.agentAccount.workspaceBody":
    "このエージェントだけが見るフォルダがあれば、アカウントを別に接続してください。",
  "drive.agentAccount.none": "接続したアカウントがありません",
  "drive.agentAccount.noneBody":
    "オーナーがワークスペースのアカウントを接続するか、このエージェントのアカウントを別に接続してください。",
  "drive.agentAccount.disconnect":
    "保存したログイン情報やキーを削除し、Googleログインには取り消しも依頼します。ワークスペースのアカウントはそのままです。また使うにはアカウントを接続し直してください。",
  "drive.signIn": "Googleログイン",
  "drive.signIn.ready": "準備済み",
  "drive.signIn.notReady": "準備していません",
  "drive.signIn.notReadyBody":
    "Googleアカウントでログインするには、最初に一度準備します。サービスアカウントだけを使うなら不要です。",
  "drive.signIn.prepare": "準備する",
  "drive.signIn.change": "変更",
  "drive.setup": "Googleログインの準備",
  "drive.setup.body":
    "最初に一度だけ行います。Google Cloudの設定権限が必要です。",
  "drive.setup.cloud": "1. Google Cloudでの準備",
  "drive.setup.project": "プロジェクトを選ぶか、新しく作ります",
  "drive.setup.projectBody":
    "すでに使っているプロジェクトがあれば、それで構いません。",
  "drive.setup.projectOpen": "プロジェクトを開く",
  "drive.setup.audience": "OAuth同意画面の対象を「内部」にします",
  "drive.setup.audienceBody":
    "会社の人だけがログインでき、Googleの審査を受ける必要もありません。Google Workspaceを使う会社のプロジェクトで選べます。",
  "drive.setup.audienceOpen": "同意画面を開く",
  "drive.setup.scope": "スコープを追加します",
  "drive.setup.scopeCopy": "スコープをコピー",
  "drive.setup.client": "OAuthクライアントIDを作ります",
  "drive.setup.clientBody":
    "種類は「ウェブ アプリケーション」を選び、「Use this client for an AI-powered agent」をオンにします。オンにしないとGoogleが接続を拒否します。「承認済みのリダイレクト URI」にはこのアドレスを貼り付けます。",
  "drive.setup.redirectCopy": "リダイレクト先をコピー",
  "drive.setup.values": "2. クライアント情報の入力",
  "drive.setup.valuesBody":
    "手順5で作った値を貼り付けます。シークレットは保存した後はもう表示されません。",
  "drive.setup.replaces":
    "変更すると、Googleログインで接続したアカウントがすべて切れます。もう一度ログインが必要です。",
  "drive.setup.clientId": "クライアントID",
  "drive.setup.clientSecret": "クライアント シークレット",
  "drive.setup.saved":
    "Googleログインを準備しました。アカウントを接続できます。",
  "drive.step": "手順{number}",
  "drive.newTab": "新しいタブ",
  "drive.range": "許可する範囲",
  "drive.range.body":
    "ファイルをゴミ箱に入れるときは必ず人に確認します。ほかの人と共有しているファイルを編集するときも先に確認します。",
  "drive.range.read": "読み取りのみ許可",
  "drive.range.all": "すべて許可",
  "drive.range.each": "ツールごとに決める",
  "drive.range.eachCount": "ツール{count}個",
  "drive.range.show": "ツールを見る",
  "drive.range.hide": "閉じる",
  "mcpImpact.counts":
    "影響を受けるところ: エージェント{agents}個、チャンネル{channels}個、ルーティン{routines}個",
  "mcpImpact.channels":
    "影響を受けるところ: チャンネル{channels}個、ルーティン{routines}個",
  "mcpImpact.counting": "影響を受けるところを数えています…",
  "mcpImpact.failed":
    "影響を受けるところを数えられませんでした。解除すると、このアカウントを使っていたところではツールを使えません。",
  "mcpRegister.title": "MCPサーバーの登録",
  "mcpRegister.description":
    "用意されたサービスを選ぶか、サーバーのアドレスで登録します。",
  "mcpRegister.taken": "登録済みです。",
  "mcpRegister.address": "サーバーのアドレスで登録",
  "mcpRegister.addressBody": "ほかのMCPサーバーのアドレスを入力します。",
  "mcpRegister.adding": "登録しています…",
};
