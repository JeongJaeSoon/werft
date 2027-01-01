/**
 * The sign-in settings: the providers the owner sets up, and what a test sign-in says when the provider sends the browser back.
 */
export const loginProvidersKo = {
  "loginProviders.detailTitle": "로그인 서비스",
  "loginProviders.sections": "목차",
  "loginProviders.services": "로그인 서비스",
  "loginProviders.servicesHint": "테스트 로그인이 통과해야 켤 수 있습니다.",
  "loginProviders.add": "로그인 서비스 추가",
  "loginProviders.empty": "등록한 로그인 서비스가 없습니다.",
  "loginProviders.noOrigin":
    "콘솔의 공개 주소(CONSOLE_ORIGIN)가 설정되지 않아 로그인 서비스를 만들 수 없습니다. 운영자에게 설정을 요청하세요.",
  "loginProviders.primaryOwnerOnly":
    "초대받은 사람만 들어오게 하기, 로그인 서비스, 비밀번호 로그인은 프라이머리 오너만 바꿀 수 있습니다",
  "loginProviders.join.section": "가입 방식",
  "loginProviders.join.title": "초대받은 사람만",
  "loginProviders.join.does.invited": "이미 있는 멤버는 그대로 로그인합니다.",
  "loginProviders.join.does.open":
    "아래 도메인의 사람은 초대 없이 멤버로 들어옵니다.",
  "loginProviders.join.does.mixed":
    "하나를 고르면 모든 로그인 서비스에 적용됩니다. 고르기 전에는 지금대로 둡니다.",
  "loginProviders.join.mixed":
    "로그인 서비스마다 초대 규칙이 다릅니다. 초대 없이 들어올 수 있는 곳: {open}. 초대가 필요한 곳: {invited}.",
  "loginProviders.join.invited": "초대받은 사람만",
  "loginProviders.join.open": "초대 없이 가입",
  "loginProviders.join.noDomains":
    "초대 없이 들어오게 하려면 먼저 로그인 서비스에 허용 도메인을 적으세요.",
  "loginProviders.join.domainsOf": "{name}의 허용 도메인",
  "loginProviders.join.staysInvited":
    "허용 도메인이 없어, 초대 없이도 들어오게 해도 이 서비스는 초대가 필요합니다.",
  "loginProviders.join.change": "변경",
  "loginProviders.join.changeDomains": "{name}의 허용 도메인 변경",
  "loginProviders.join.elsewhere": "모든 로그인 서비스를 한 번에 정합니다:",
  "loginProviders.column.name": "로그인 서비스",
  "loginProviders.column.state": "상태",
  "loginProviders.column.tested": "마지막 테스트",
  "loginProviders.state.draft": "초안",
  "loginProviders.state.needs_test": "테스트 필요",
  "loginProviders.state.ready": "켤 수 있음",
  "loginProviders.state.enabled": "켜짐",
  "loginProviders.state.enabled_secret_pending": "켜짐 · 새 secret 대기",
  "loginProviders.neverTested": "테스트한 적 없음",
  "loginProviders.addDescription":
    "만들 때 서버가 issuer의 설정 문서를 바로 확인합니다. issuer는 만든 뒤에 바꿀 수 없습니다.",
  "loginProviders.name": "이름",
  "loginProviders.nameHint": "로그인 화면의 버튼에 나옵니다.",
  "loginProviders.issuer": "Issuer",
  "loginProviders.issuerHint":
    "공급자가 알려 주는 주소입니다. 예: https://accounts.google.com",
  "loginProviders.problem.issuer_mismatch":
    "설정 문서의 issuer가 넣은 주소와 다릅니다. 공급자가 알려 준 주소를 글자 그대로 넣으세요. Entra ID는 tenant별 issuer를 씁니다.",
  "loginProviders.problem.invalid_document":
    "이 주소의 설정 문서를 읽을 수 없습니다. issuer 주소를 확인하세요.",
  "loginProviders.problem.insecure_endpoint":
    "https가 아닌 주소는 쓸 수 없습니다.",
  "loginProviders.problem.unsupported_flow":
    "이 공급자는 authorization code 흐름을 지원하지 않습니다.",
  "loginProviders.problem.unsupported_algorithm":
    "이 공급자의 서명 알고리즘을 지원하지 않습니다.",
  "loginProviders.problem.unsupported_client_auth":
    "이 공급자의 client 인증 방식을 지원하지 않습니다. client secret을 쓰는 방식이 필요합니다.",
  "loginProviders.problem.pkce_unsupported":
    "이 공급자는 PKCE S256을 지원하지 않습니다.",
  "loginProviders.problem.unreachable":
    "이 주소에서 응답을 받지 못했습니다. 주소와 서버의 네트워크를 확인하세요.",
  "loginProviders.problem.address_not_allowed":
    "서버가 요청을 보낼 수 없는 주소입니다.",
  "loginProviders.problem.verified_email_required":
    "Google 공급자는 검증된 이메일 요구를 끌 수 없습니다.",
  "loginProviders.problem.jit_requires_domains":
    "초대 없이 가입하는 공급자에는 허용 도메인이 하나 이상 있어야 합니다. 도메인을 적거나 “초대받은 사람만”을 켜세요.",
  "loginProviders.error.exists": "같은 issuer의 공급자가 이미 있습니다.",
  "loginProviders.error.enabled":
    "켜진 공급자에서는 할 수 없습니다. 먼저 끄세요.",
  "loginProviders.error.notTested":
    "지금 설정으로 테스트 로그인이 통과해야 켤 수 있습니다.",
  "loginProviders.error.clientMissing":
    "Client ID와 client secret을 먼저 넣으세요.",
  "loginProviders.error.stale":
    "다른 곳에서 설정이 바뀌었습니다. 새로 읽었으니 확인하고 다시 시도하세요.",
  "loginProviders.notFound": "이 공급자는 없습니다. 지워졌을 수 있습니다.",
  "loginProviders.section.general": "일반",
  "loginProviders.rename": "이름 바꾸기",
  "loginProviders.section.register": "로그인 서비스에 등록할 값",
  "loginProviders.section.registerHint":
    "공급자(IdP)에서 앱을 만들 때 이 redirect URI를 등록하세요.",
  "loginProviders.redirectUri": "Redirect URI",
  "loginProviders.redirectUriNone":
    "CONSOLE_ORIGIN이 설정되지 않아 주소를 만들 수 없습니다.",
  "loginProviders.copy": "복사",
  "loginProviders.copied": "복사했습니다.",
  "loginProviders.copyFailed": "복사하지 못했습니다. 직접 선택해 복사하세요.",
  "loginProviders.hosts": "요청 주소",
  "loginProviders.hostsHint":
    "로그인할 때 이 서버가 이 host들로 요청을 보냅니다.",
  "loginProviders.discovery": "설정 문서",
  "loginProviders.discoveryChecked": "마지막으로 읽은 때",
  "loginProviders.refresh": "다시 읽기",
  "loginProviders.refreshing": "읽는 중…",
  "loginProviders.section.client": "클라이언트 정보",
  "loginProviders.section.clientHint": "공급자에서 앱을 만들면 받는 값입니다.",
  "loginProviders.clientId": "Client ID",
  "loginProviders.unset": "아직 없음",
  "loginProviders.clientEdit": "바꾸기",
  "loginProviders.clientEditTitle": "Client ID와 인증 방식",
  "loginProviders.clientEditDescription":
    "바꾸면 다시 테스트해야 켤 수 있습니다. 다른 앱 등록의 client ID로 바꾸면 공급자가 사용자를 구분하는 값이 달라져 기존 사용자의 연결이 끊길 수 있습니다(Entra ID 등).",
  "loginProviders.authMethod": "Client 인증 방식",
  "loginProviders.authMethod.client_secret_basic":
    "HTTP Basic (client_secret_basic)",
  "loginProviders.authMethod.client_secret_post":
    "POST 본문 (client_secret_post)",
  "loginProviders.lockedWhileOn":
    "켜진 동안에는 바꿀 수 없습니다. 끄고, 바꾸고, 테스트한 뒤 다시 켜세요.",
  "loginProviders.secret": "Client secret",
  "loginProviders.secretStored": "저장됨 ••••{last4}",
  "loginProviders.secretPending":
    "새 값(••••{last4})이 테스트를 기다립니다. 테스트 로그인이 이 값으로 통과하면 바뀌고, 그때까지 로그인은 지금 값을 씁니다.",
  "loginProviders.secretSet": "값 넣기",
  "loginProviders.secretChange": "값 바꾸기",
  "loginProviders.secretTitle": "Client secret 넣기",
  "loginProviders.secretDescriptionOff":
    "저장하면 다시 테스트해야 켤 수 있습니다.",
  "loginProviders.secretDescriptionOn":
    "새 값은 바로 쓰이지 않고 테스트 로그인을 기다립니다. 지금 쓰는 값을 다시 넣으면 기다리는 값을 거둡니다.",
  "loginProviders.section.rules": "가입 조건",
  "loginProviders.section.rulesHint":
    "이 공급자의 계정 가운데 누구를 받을지 정합니다.",
  "loginProviders.rulesEdit": "규칙 바꾸기",
  "loginProviders.rulesEditDescription":
    "켜진 공급자에는 바로 적용됩니다. 꺼진 공급자는 바꾼 뒤 다시 테스트해야 켤 수 있습니다.",
  "loginProviders.domains": "허용 도메인",
  "loginProviders.domainsAny": "제한 없음",
  "loginProviders.domainsHint":
    "이메일 도메인이 여기 있는 계정만 로그인합니다. 쉼표나 공백으로 나눠 {max}개까지 적고, 비우면 제한하지 않습니다.",
  "loginProviders.domainInvalid":
    "{domain} 값은 도메인 이름이 아닙니다. @나 *, 경로 없이 example.com처럼 적으세요.",
  "loginProviders.domainsTooMany":
    "허용 도메인은 {max}개까지 적을 수 있습니다.",
  "loginProviders.jit": "초대 없이 가입",
  "loginProviders.jit.off": "받지 않음",
  "loginProviders.jit.member": "멤버로 가입",
  "loginProviders.jitOpen":
    "허용 도메인이 없어, 이 공급자가 이메일 주소를 보증한 계정이면 누구나 초대 없이 가입합니다. 주소를 보증하는 공급자면 허용 도메인을 적고, 아니면 “초대받은 사람만”을 켜세요. 허용 도메인을 적으면 그 밖의 계정은 이미 연결된 계정도 로그인이 거절됩니다.",
  "loginProviders.verified": "검증된 이메일",
  "loginProviders.verified.required": "요구함",
  "loginProviders.verified.optional": "요구하지 않음",
  "loginProviders.verifiedHint":
    "요구하지 않으면 공급자가 이메일 검증 여부를 알려 주지 않는 계정도 로그인합니다. 그런 계정은 초대 링크로만 가입하고, 이메일 주소로 초대나 기존 계정을 찾지 않습니다.",
  "loginProviders.verifiedGoogle": "Google 공급자는 항상 요구합니다.",
  "loginProviders.section.test": "테스트와 켜기",
  "loginProviders.stateHint.draft":
    "Client ID와 client secret을 넣으면 테스트할 수 있습니다.",
  "loginProviders.stateHint.needs_test":
    "지금 설정으로 테스트 로그인이 통과해야 켤 수 있습니다.",
  "loginProviders.stateHint.ready":
    "테스트가 통과했습니다. 켜면 로그인 화면에 버튼이 나옵니다.",
  "loginProviders.stateHint.enabled": "로그인 화면에 버튼이 나옵니다.",
  "loginProviders.stateHint.enabled_secret_pending":
    "로그인은 지금 client secret으로 계속됩니다. 새 값은 테스트 로그인이 통과하면 쓰입니다.",
  "loginProviders.test": "테스트 로그인",
  "loginProviders.testStarting": "이동하는 중…",
  "loginProviders.testHint":
    "공급자의 로그인 화면으로 갑니다. 계정도 세션도 만들지 않습니다.",
  "loginProviders.testedAt": "마지막으로 통과한 테스트",
  "loginProviders.testElsewhere":
    "여기서 시작하면 공급자가 {origin} 주소로 돌려보내 실패합니다.",
  "loginProviders.testElsewhereLink": "그 주소에서 이 화면 열기",
  "loginProviders.enable": "켜기",
  "loginProviders.enabling": "켜는 중…",
  "loginProviders.disable": "끄기",
  "loginProviders.disableRow": "이 로그인 서비스 끄기",
  "loginProviders.disableDescription":
    "로그인 화면에서 빠지고, 이 공급자로 로그인한 세션이 모두 끊깁니다.",
  "loginProviders.disableTitle": "{name} 공급자를 끌까요?",
  "loginProviders.disableConsequence":
    "이 공급자로 로그인한 사람은 모두 로그아웃됩니다. 이 공급자로 로그인했다면 내 세션도 끊깁니다. 나중에 다시 켤 수 있습니다.",
  "loginProviders.disableReason": "이미 꺼져 있습니다.",
  "loginProviders.delete": "삭제",
  "loginProviders.deleteRow": "이 로그인 서비스 삭제",
  "loginProviders.deleteDescription":
    "설정과 client secret을 지웁니다. 이 공급자로 들어온 사람의 계정은 남습니다.",
  "loginProviders.deleteTitle": "{name} 공급자를 지울까요?",
  "loginProviders.deleteConsequence":
    "설정과 client secret이 지워지고 되돌릴 수 없습니다. 사람들의 계정은 남습니다.",
  "loginProviders.toConnect.title":
    "새 로그인 서비스를 직접 연결해야 하는 사람이 있습니다",
  "loginProviders.toConnect.person": "{name} ({email})",
  "loginProviders.toConnect.personStuck":
    "{name} ({email}): 다른 로그인 방법 없음",
  "loginProviders.toConnect.how":
    "이 사람들이 새 로그인 서비스를 쓰려면 먼저 Werft에 로그인해 {menu.account} > {menu.loginMethods}에서 그 서비스를 연결해야 합니다.",
  "loginProviders.toConnect.first":
    "다른 로그인 방법이 없는 사람은 삭제하면 들어올 수 없습니다. 삭제하기 전에 이 공급자를 다시 켜고, 그 사람이 로그인해 새 로그인 서비스를 연결하게 하세요. 이 공급자로도 로그인되지 않으면 비활성화한 뒤 같은 이메일로 초대하세요. 새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.",
  "loginProviders.toConnect.unknown":
    "새 로그인 서비스를 직접 연결해야 하는 사람이 있는지 확인하지 못했습니다. 창을 닫고 다시 열어 보세요.",
  "loginProviders.deleteReason": "켜진 공급자는 끈 뒤에 지울 수 있습니다.",
  "loginProviders.done.saved": "저장했습니다.",
  "loginProviders.done.secretPending":
    "새 값을 받았습니다. 테스트 로그인이 통과하면 쓰입니다.",
  "loginProviders.done.enabled": "켰습니다. 로그인 화면에 버튼이 나옵니다.",
  "loginProviders.done.disabled": "껐습니다. 세션 {count}개를 끊었습니다.",
  "loginProviders.done.refreshed":
    "설정 문서를 다시 읽었습니다. 다시 테스트해야 켤 수 있습니다.",
  "loginProviders.result.title": "테스트 로그인 결과",
  "loginProviders.result.passed": "테스트가 통과했습니다.",
  "loginProviders.result.unrecorded":
    "공급자는 응답했지만, 테스트하는 동안 설정이 바뀌어 통과로 기록하지 않았습니다. 다시 테스트하세요.",
  "loginProviders.result.failed":
    "테스트가 실패했습니다. 켜진 공급자의 로그인은 그대로입니다.",
  "loginProviders.result.reason": "이유 코드",
  "loginProviders.result.subject": "Subject (sub)",
  "loginProviders.result.email": "이메일",
  "loginProviders.result.emailVerified": "email_verified",
  "loginProviders.result.addressOwned": "이메일 확인",
  "loginProviders.result.yes": "예",
  "loginProviders.result.no": "아니요",
  "loginProviders.result.unsaid": "보내지 않음",
  "loginProviders.result.addressOwned.yes":
    "공급자가 이 주소를 이 계정의 것으로 증명합니다.",
  "loginProviders.result.addressOwned.no":
    "공급자가 이 주소를 증명하지 않습니다. 이 주소로는 계정을 찾지도, 가입시키지도 않습니다.",
  "loginProviders.result.entry": "로그인 결과",
  "loginProviders.result.entry.signs_in": "연결된 계정으로 로그인됩니다.",
  "loginProviders.result.entry.links":
    "같은 주소의 계정에 자동으로 연결되어 그 계정으로 로그인됩니다.",
  "loginProviders.result.entry.link_required":
    "같은 주소의 계정이 있지만 이 공급자의 다른 계정과 이미 연결되어 있어, 연결하지 않고 로그인되지 않습니다.",
  "loginProviders.result.entry.joins": "새 멤버로 가입됩니다.",
  "loginProviders.result.entry.invite_only":
    "이 주소로 온 초대가 있어야 들어옵니다.",
  "loginProviders.result.entry.domain_not_allowed":
    "허용 도메인 밖이라 거절됩니다.",
  "loginProviders.result.entry.refused":
    "거절됩니다. 연결된 계정이 꺼져 있거나, 공급자가 주소를 증명하지 않습니다.",
  "loginProviders.result.back": "공급자 설정으로",
  "loginProviders.disableReason.last":
    "비밀번호 로그인이 꺼져 있는 동안에는 켜진 마지막 로그인 서비스를 끌 수 없습니다. 비밀번호 로그인을 먼저 켜세요.",
  "loginProviders.access.title": "비밀번호 로그인",
  "loginProviders.access.description":
    "꺼도 프라이머리 오너는 비밀번호로 들어올 수 있습니다.",
  "loginProviders.access.state": "비밀번호로 로그인할 수 있는 사람",
  "loginProviders.access.state.on": "비밀번호가 있는 모든 사람",
  "loginProviders.access.state.emergency_only": "프라이머리 오너만",
  "loginProviders.access.close": "끄기",
  "loginProviders.access.close.name": "비밀번호 로그인 끄기",
  "loginProviders.access.closeDescription":
    "프라이머리 오너의 것만 빼고 비밀번호 로그인이 모두 끊깁니다.",
  "loginProviders.access.closedReason": "이미 꺼져 있습니다.",
  "loginProviders.access.open": "켜기",
  "loginProviders.access.open.name": "비밀번호 로그인 켜기",
  "loginProviders.access.closeTitle": "비밀번호 로그인을 끌까요?",
  "loginProviders.access.closeConsequence":
    "프라이머리 오너인 나 말고는 비밀번호로 로그인할 수 없게 됩니다. 비밀번호로 로그인한 다른 사람은 모두 로그아웃됩니다.",
  "loginProviders.access.createFirst":
    "끄면 프라이머리 오너만 비밀번호로 들어올 수 있는데, 내 계정에 아직 비밀번호가 없습니다. 먼저 만드세요. 지금 쓰는 로그인 서비스에서 다시 로그인하면 만들어지고, 이 창으로 돌아와 끌 수 있습니다.",
  "loginProviders.access.linkFirst":
    "비밀번호 로그인을 끄려면 먼저 비밀번호가 있어야 합니다. 로그인 서비스가 멈추면 이 비밀번호로 들어옵니다. 서버 운영자에게 비밀번호를 만드는 링크를 요청하세요. 비밀번호를 만들고 다시 로그인하면 끌 수 있습니다.",
  "loginProviders.access.openTitle": "비밀번호 로그인을 켤까요?",
  "loginProviders.access.openConsequence":
    "비밀번호가 있는 사람은 누구나 다시 비밀번호로 로그인할 수 있습니다.",
  "loginProviders.access.reason.noProvider":
    "켜진 로그인 서비스가 없어 끌 수 없습니다. 로그인 서비스를 먼저 켜세요.",
  "loginProviders.access.reason.unready":
    "프라이머리 오너에게 비밀번호가 없어 끌 수 없습니다.",
  "loginProviders.access.done.closed":
    "비밀번호 로그인을 껐습니다. 세션 {count}개를 끊었습니다.",
  "loginProviders.access.done.opened": "비밀번호 로그인을 켰습니다.",
  "loginProviders.emergency.title": "비상 로그인",
  "loginProviders.emergency.ready":
    "프라이머리 오너가 비밀번호로 들어올 수 있음",
  "loginProviders.emergency.missing": "프라이머리 오너에게 비밀번호 없음",
  "credentialLifetimes.title": "로그인·API 키 유효 기간",
  "credentialLifetimes.description":
    "로그인에는 바로, 키에는 새로 만드는 것부터 적용됩니다.",
  "credentialLifetimes.kind.web_session_max_days": "로그인",
  "credentialLifetimes.kind.personal_key_max_days": "개인 API 키",
  "credentialLifetimes.kind.agent_key_max_days": "에이전트 키",
  "credentialLifetimes.days": "{days}일",
  "credentialLifetimes.noMaximum": "제한 없음",
  "credentialLifetimes.noMaximumWarning.session":
    "제한 없음이면 로그인에 따로 끝이 없습니다. 쓰는 동안 계속 이어지고, 14일 동안 쓰지 않아야 끝납니다.",
  "credentialLifetimes.noMaximumWarning.key":
    "제한 없음이면 이 종류의 키에 따로 끝이 없습니다. 만료 없이 발급한 키는 폐기할 때까지 삽니다.",
  "credentialLifetimes.change": "변경",
  "credentialLifetimes.change.name": "{kind} 유효 기간 변경",
  "credentialLifetimes.changeDescription.session":
    "로그인한 때부터 셉니다. 낮추면 그보다 오래된 로그인은 다음 요청에서 다시 로그인합니다.",
  "credentialLifetimes.changeDescription.key":
    "새로 만드는 키부터 적용됩니다. 이미 있는 키의 만료는 바뀌지 않습니다.",
  "credentialLifetimes.field.days": "가장 긴 유효 기간(일)",
  "credentialLifetimes.field.daysHint": "{min}일에서 {max}일까지입니다.",
  "credentialLifetimes.saved": "{kind} 유효 기간을 저장했습니다.",
  "credentialLifetimes.apply.title": "이미 있는 키에도 적용",
  "credentialLifetimes.apply.description":
    "만료일 없는 키가 지금부터 {days}일 뒤에 만료됩니다. 되돌릴 수 없습니다.",
  "credentialLifetimes.apply.count":
    "만료일 없는 키 {count}개 · 마지막 사용 {at}",
  "credentialLifetimes.apply.countNeverUsed":
    "만료일 없는 키 {count}개 · 쓴 기록 없음",
  "credentialLifetimes.apply.countNone": "만료일 없는 키 없음",
  "credentialLifetimes.apply.skipped": "제한 없음이라 적용하지 않습니다",
  "credentialLifetimes.apply.action": "적용",
  "credentialLifetimes.apply.action.name": "만료일 없는 키에 적용",
  "credentialLifetimes.apply.reason.none": "만료일 없는 키가 없습니다.",
  "credentialLifetimes.apply.confirmTitle": "만료일 없는 키에 적용할까요?",
  "credentialLifetimes.apply.consequence":
    "만료일 없는 키 {count}개가 {at}쯤 만료됩니다. 적용하면 되돌릴 수 없습니다.",
  "credentialLifetimes.apply.done": "키 {count}개에 만료를 주었습니다: {at}",
} as const;

export const loginProvidersEn: Record<keyof typeof loginProvidersKo, string> = {
  "loginProviders.detailTitle": "Sign-in service",
  "loginProviders.sections": "On this page",
  "loginProviders.services": "Sign-in services",
  "loginProviders.servicesHint":
    "One can be turned on once a test sign-in passes.",
  "loginProviders.add": "Add sign-in service",
  "loginProviders.empty": "No sign-in services yet.",
  "loginProviders.noOrigin":
    "The console's public address (CONSOLE_ORIGIN) is not set, so no sign-in service can be made. Ask the operator to set it.",
  "loginProviders.primaryOwnerOnly":
    "Only the primary owner can change who needs an invitation, sign-in services and password login",
  "loginProviders.join.section": "Joining",
  "loginProviders.join.title": "Invited people only",
  "loginProviders.join.does.invited": "Existing members sign in as before.",
  "loginProviders.join.does.open":
    "People on the domains below join as members without an invitation.",
  "loginProviders.join.does.mixed":
    "Your choice applies to every sign-in service. Until then nothing changes.",
  "loginProviders.join.mixed":
    "Sign-in services have different rules now. No invitation needed: {open}. Invitation needed: {invited}.",
  "loginProviders.join.invited": "Invited people only",
  "loginProviders.join.open": "Join without an invitation",
  "loginProviders.join.noDomains":
    "To let people in without an invitation, first list allowed domains on a sign-in service.",
  "loginProviders.join.domainsOf": "Allowed domains for {name}",
  "loginProviders.join.staysInvited":
    "It lists no allowed domain, so it needs an invitation even when others do not.",
  "loginProviders.join.change": "Change",
  "loginProviders.join.changeDomains": "Change allowed domains for {name}",
  "loginProviders.join.elsewhere": "Set once for every sign-in service:",
  "loginProviders.column.name": "Sign-in service",
  "loginProviders.column.state": "State",
  "loginProviders.column.tested": "Last test",
  "loginProviders.state.draft": "Draft",
  "loginProviders.state.needs_test": "Needs a test",
  "loginProviders.state.ready": "Ready to turn on",
  "loginProviders.state.enabled": "On",
  "loginProviders.state.enabled_secret_pending": "On · new secret waiting",
  "loginProviders.neverTested": "Never tested",
  "loginProviders.addDescription":
    "The server checks the issuer's configuration document as the provider is made. The issuer cannot be changed afterwards.",
  "loginProviders.name": "Name",
  "loginProviders.nameHint": "Shown on the button of the login page.",
  "loginProviders.issuer": "Issuer",
  "loginProviders.issuerHint":
    "The address the provider gives you, for example https://accounts.google.com",
  "loginProviders.problem.issuer_mismatch":
    "The configuration document names another issuer. Enter the address exactly as the provider gives it. Entra ID uses an issuer per tenant.",
  "loginProviders.problem.invalid_document":
    "The configuration document at this address cannot be read. Check the issuer address.",
  "loginProviders.problem.insecure_endpoint":
    "An address that is not https cannot be used.",
  "loginProviders.problem.unsupported_flow":
    "This provider does not support the authorization code flow.",
  "loginProviders.problem.unsupported_algorithm":
    "This provider's signing algorithms are not supported.",
  "loginProviders.problem.unsupported_client_auth":
    "This provider's client authentication is not supported. A method that uses a client secret is needed.",
  "loginProviders.problem.pkce_unsupported":
    "This provider does not support PKCE S256.",
  "loginProviders.problem.unreachable":
    "No answer came from this address. Check the address and the server's network.",
  "loginProviders.problem.address_not_allowed":
    "The server may not send requests to this address.",
  "loginProviders.problem.verified_email_required":
    "A Google provider always requires a verified email.",
  "loginProviders.problem.jit_requires_domains":
    "A provider people join through without an invite needs at least one allowed domain. List a domain, or turn on “Invited people only”.",
  "loginProviders.error.exists": "A provider with this issuer already exists.",
  "loginProviders.error.enabled":
    "This cannot be done while the provider is on. Turn it off first.",
  "loginProviders.error.notTested":
    "A test sign-in has to pass with the settings as they are before it can be turned on.",
  "loginProviders.error.clientMissing":
    "Enter the client ID and the client secret first.",
  "loginProviders.error.stale":
    "The settings changed somewhere else. They were read again; check them and retry.",
  "loginProviders.notFound":
    "This provider does not exist. It may have been deleted.",
  "loginProviders.section.general": "General",
  "loginProviders.rename": "Rename",
  "loginProviders.section.register":
    "Values to register with the sign-in service",
  "loginProviders.section.registerHint":
    "Register this redirect URI when you create the app at the provider (IdP).",
  "loginProviders.redirectUri": "Redirect URI",
  "loginProviders.redirectUriNone":
    "CONSOLE_ORIGIN is not set, so the address cannot be built.",
  "loginProviders.copy": "Copy",
  "loginProviders.copied": "Copied.",
  "loginProviders.copyFailed": "Could not copy. Select the text and copy it.",
  "loginProviders.hosts": "Request addresses",
  "loginProviders.hostsHint":
    "During a sign-in this server sends requests to these hosts.",
  "loginProviders.discovery": "Configuration document",
  "loginProviders.discoveryChecked": "Last read",
  "loginProviders.refresh": "Read again",
  "loginProviders.refreshing": "Reading…",
  "loginProviders.section.client": "Client details",
  "loginProviders.section.clientHint":
    "The values the provider gives you when you create the app.",
  "loginProviders.clientId": "Client ID",
  "loginProviders.unset": "Not set yet",
  "loginProviders.clientEdit": "Change",
  "loginProviders.clientEditTitle": "Client ID and authentication",
  "loginProviders.clientEditDescription":
    "A change means another test before it can be turned on. A client ID from another app registration can change the value the provider tells users apart by, which disconnects existing users (Entra ID, for one).",
  "loginProviders.authMethod": "Client authentication",
  "loginProviders.authMethod.client_secret_basic":
    "HTTP Basic (client_secret_basic)",
  "loginProviders.authMethod.client_secret_post":
    "POST body (client_secret_post)",
  "loginProviders.lockedWhileOn":
    "This cannot change while the provider is on. Turn it off, change it, test, and turn it on again.",
  "loginProviders.secret": "Client secret",
  "loginProviders.secretStored": "Stored ••••{last4}",
  "loginProviders.secretPending":
    "A new value ••••{last4} is waiting for a test. It takes over once a test sign-in passes with it; until then sign-ins use the current one.",
  "loginProviders.secretSet": "Set value",
  "loginProviders.secretChange": "Change value",
  "loginProviders.secretTitle": "Set the client secret",
  "loginProviders.secretDescriptionOff":
    "Saving means another test before it can be turned on.",
  "loginProviders.secretDescriptionOn":
    "The new value is not used at once; it waits for a test sign-in. Entering the value in use again withdraws the one that waits.",
  "loginProviders.section.rules": "Joining rules",
  "loginProviders.section.rulesHint":
    "Which of this provider's accounts are let in.",
  "loginProviders.rulesEdit": "Change rules",
  "loginProviders.rulesEditDescription":
    "On a provider that is on, this applies at once. One that is off needs another test before it can be turned on.",
  "loginProviders.domains": "Allowed domains",
  "loginProviders.domainsAny": "Any",
  "loginProviders.domainsHint":
    "Only accounts whose email domain is listed sign in. List up to {max}, separated with commas or spaces; leave empty for no limit.",
  "loginProviders.domainInvalid":
    "{domain} is not a domain name. Write it like example.com, without @, * or a path.",
  "loginProviders.domainsTooMany": "List at most {max} allowed domains.",
  "loginProviders.jit": "Join without an invite",
  "loginProviders.jit.off": "Not accepted",
  "loginProviders.jit.member": "Join as a member",
  "loginProviders.jitOpen":
    "With no allowed domains, anyone whose email address this provider vouches for joins without an invite. If the provider vouches for addresses, list allowed domains. If not, turn on “Invited people only”. Once domains are listed, any other account is refused at sign-in, linked accounts too.",
  "loginProviders.verified": "Verified email",
  "loginProviders.verified.required": "Required",
  "loginProviders.verified.optional": "Not required",
  "loginProviders.verifiedHint":
    "When not required, accounts the provider says nothing about verifying sign in too. They join by invite link only, and their email address is never used to find an invite or an existing account.",
  "loginProviders.verifiedGoogle": "A Google provider always requires it.",
  "loginProviders.section.test": "Test and turn on",
  "loginProviders.stateHint.draft":
    "Enter the client ID and the client secret to test it.",
  "loginProviders.stateHint.needs_test":
    "A test sign-in has to pass with the settings as they are before it can be turned on.",
  "loginProviders.stateHint.ready":
    "The test passed. Turning it on puts its button on the login page.",
  "loginProviders.stateHint.enabled": "Its button is on the login page.",
  "loginProviders.stateHint.enabled_secret_pending":
    "Sign-ins go on with the current client secret. The new one is used once a test sign-in passes.",
  "loginProviders.test": "Test sign-in",
  "loginProviders.testStarting": "Going…",
  "loginProviders.testHint":
    "Goes to the provider's sign-in page. No account and no session is made.",
  "loginProviders.testedAt": "Last test that passed",
  "loginProviders.testElsewhere":
    "Started here, it fails: the provider sends you back to {origin}.",
  "loginProviders.testElsewhereLink": "Open this page there",
  "loginProviders.enable": "Turn on",
  "loginProviders.enabling": "Turning on…",
  "loginProviders.disable": "Turn off",
  "loginProviders.disableRow": "Turn off this sign-in service",
  "loginProviders.disableDescription":
    "Leaves the login page and ends every session made through this provider.",
  "loginProviders.disableTitle": "Turn off {name}?",
  "loginProviders.disableConsequence":
    "Everyone who signed in through this provider is logged out. If you signed in through it, so are you. It can be turned on again later.",
  "loginProviders.disableReason": "It is already off.",
  "loginProviders.delete": "Delete",
  "loginProviders.deleteRow": "Delete this sign-in service",
  "loginProviders.deleteDescription":
    "Deletes the settings and the client secret. The accounts of the people who came through it stay.",
  "loginProviders.deleteTitle": "Delete {name}?",
  "loginProviders.deleteConsequence":
    "The settings and the client secret are deleted and cannot be brought back. People's accounts stay.",
  "loginProviders.toConnect.title":
    "Some people have to connect the new sign-in service themselves",
  "loginProviders.toConnect.person": "{name} ({email})",
  "loginProviders.toConnect.personStuck":
    "{name} ({email}): no other sign-in method",
  "loginProviders.toConnect.how":
    "To use a new sign-in service, they first log in to Werft and connect it under {menu.account} > {menu.loginMethods}.",
  "loginProviders.toConnect.first":
    "Whoever has no other sign-in method cannot log in once this is deleted. Before you delete it, turn this provider back on and have them log in and connect the new sign-in service. If this provider does not let them in either, disable them, then invite the same email. They start with a new account, their earlier conversations are not visible, and the earlier account cannot be re-enabled.",
  "loginProviders.toConnect.unknown":
    "Could not check whether anybody has to connect the new sign-in service themselves. Close this and open it again.",
  "loginProviders.deleteReason":
    "A provider that is on is turned off before it is deleted.",
  "loginProviders.done.saved": "Saved.",
  "loginProviders.done.secretPending":
    "The new value is kept. It is used once a test sign-in passes.",
  "loginProviders.done.enabled": "Turned on. Its button is on the login page.",
  "loginProviders.done.disabled": "Turned off. {count} sessions ended.",
  "loginProviders.done.refreshed":
    "The configuration document was read again. Test again before turning it on.",
  "loginProviders.result.title": "Test sign-in result",
  "loginProviders.result.passed": "The test passed.",
  "loginProviders.result.unrecorded":
    "The provider answered, but the settings changed while the test ran, so the pass was not written down. Test again.",
  "loginProviders.result.failed":
    "The test failed. Sign-ins of a provider that is on are unchanged.",
  "loginProviders.result.reason": "Reason code",
  "loginProviders.result.subject": "Subject (sub)",
  "loginProviders.result.email": "Email",
  "loginProviders.result.emailVerified": "email_verified",
  "loginProviders.result.addressOwned": "Email verification",
  "loginProviders.result.yes": "Yes",
  "loginProviders.result.no": "No",
  "loginProviders.result.unsaid": "Not sent",
  "loginProviders.result.addressOwned.yes":
    "The provider vouches that this address belongs to this account.",
  "loginProviders.result.addressOwned.no":
    "The provider does not vouch for this address. It finds no account and joins nobody.",
  "loginProviders.result.entry": "Sign-in result",
  "loginProviders.result.entry.signs_in":
    "It signs in as the account it is connected to.",
  "loginProviders.result.entry.links":
    "It is connected to the account with this address and signs in as it.",
  "loginProviders.result.entry.link_required":
    "An account with this address exists, but it is already connected to another account of this provider, so it is not connected and does not sign in.",
  "loginProviders.result.entry.joins": "It joins as a new member.",
  "loginProviders.result.entry.invite_only":
    "It comes in only with an invite sent to this address.",
  "loginProviders.result.entry.domain_not_allowed":
    "It is refused: outside the allowed domains.",
  "loginProviders.result.entry.refused":
    "It is refused: the connected account is turned off, or the provider does not vouch for the address.",
  "loginProviders.result.back": "Back to the provider",
  "loginProviders.disableReason.last":
    "While password login is off, the last sign-in service that is on cannot be turned off. Turn password login on first.",
  "loginProviders.access.title": "Password login",
  "loginProviders.access.description":
    "When off, the primary owner can still use a password.",
  "loginProviders.access.state": "Who can log in with a password",
  "loginProviders.access.state.on": "Everyone with a password",
  "loginProviders.access.state.emergency_only": "The primary owner only",
  "loginProviders.access.close": "Turn off",
  "loginProviders.access.close.name": "Turn off password login",
  "loginProviders.access.closeDescription":
    "Every password sign-in but the primary owner's is ended.",
  "loginProviders.access.closedReason": "It is already off.",
  "loginProviders.access.open": "Turn on",
  "loginProviders.access.open.name": "Turn on password login",
  "loginProviders.access.closeTitle": "Turn off password login?",
  "loginProviders.access.closeConsequence":
    "Nobody but you, the primary owner, will be able to log in with a password. Everyone else who logged in with a password is logged out.",
  "loginProviders.access.createFirst":
    "Once it is off, only the primary owner can sign in with a password, and your account has none yet. Create one first: sign in again with the sign-in service you are using now, and you come back to this window to turn it off.",
  "loginProviders.access.linkFirst":
    "You need a password before you can turn password login off. It is how you get in if the sign-in service stops working. Ask the server's operator for a link to create one. Once you have created it and signed in again, you can turn password login off.",
  "loginProviders.access.openTitle": "Turn on password login?",
  "loginProviders.access.openConsequence":
    "Everyone with a password can log in with it again.",
  "loginProviders.access.reason.noProvider":
    "No sign-in service is on, so it cannot be turned off. Turn a sign-in service on first.",
  "loginProviders.access.reason.unready":
    "It cannot be turned off, because the primary owner has no password.",
  "loginProviders.access.done.closed":
    "Password login is off. {count} sessions ended.",
  "loginProviders.access.done.opened": "Password login is on.",
  "loginProviders.emergency.title": "Emergency login",
  "loginProviders.emergency.ready":
    "The primary owner can log in with a password",
  "loginProviders.emergency.missing": "The primary owner has no password",
  "credentialLifetimes.title": "How long sign-ins and API keys last",
  "credentialLifetimes.description":
    "Applies to sign-ins at once and to keys made from now on.",
  "credentialLifetimes.kind.web_session_max_days": "Sign-ins",
  "credentialLifetimes.kind.personal_key_max_days": "Personal API key",
  "credentialLifetimes.kind.agent_key_max_days": "Agent key",
  "credentialLifetimes.days": "{days} days",
  "credentialLifetimes.noMaximum": "No maximum",
  "credentialLifetimes.noMaximumWarning.session":
    "With no maximum a sign-in has no end of its own: it goes on while it is used, and ends only after 14 days unused.",
  "credentialLifetimes.noMaximumWarning.key":
    "With no maximum this kind of key has no end of its own: a key issued without an expiry lives until revoked.",
  "credentialLifetimes.change": "Change",
  "credentialLifetimes.change.name": "Change the maximum lifetime of {kind}",
  "credentialLifetimes.changeDescription.session":
    "Counted from the sign-in. Lowering it sends an older sign-in back to the sign-in page on its next request.",
  "credentialLifetimes.changeDescription.key":
    "Applies to keys issued from now on. Keys that exist keep their expiry.",
  "credentialLifetimes.field.days": "Maximum lifetime (days)",
  "credentialLifetimes.field.daysHint": "From {min} to {max} days.",
  "credentialLifetimes.saved": "Saved the maximum lifetime of {kind}.",
  "credentialLifetimes.apply.title": "Apply to existing keys",
  "credentialLifetimes.apply.description":
    "Keys with no expiry expire {days} days from now. This cannot be undone.",
  "credentialLifetimes.apply.count":
    "Keys with no expiry: {count} · last used {at}",
  "credentialLifetimes.apply.countNeverUsed":
    "Keys with no expiry: {count} · no use recorded",
  "credentialLifetimes.apply.countNone": "No keys without an expiry",
  "credentialLifetimes.apply.skipped": "No maximum, so not applied",
  "credentialLifetimes.apply.action": "Apply",
  "credentialLifetimes.apply.action.name":
    "Apply the maximum lifetime to existing keys",
  "credentialLifetimes.apply.reason.none": "Every key already has an expiry.",
  "credentialLifetimes.apply.confirmTitle":
    "Apply the maximum lifetime to existing keys?",
  "credentialLifetimes.apply.consequence":
    "Keys with no expiry: {count}. They expire around {at}. An expiry given this way is not taken back.",
  "credentialLifetimes.apply.done": "Keys given an expiry: {count}, at {at}.",
};

export const loginProvidersJa: Record<keyof typeof loginProvidersKo, string> = {
  "loginProviders.detailTitle": "ログインサービス",
  "loginProviders.sections": "目次",
  "loginProviders.services": "ログインサービス",
  "loginProviders.servicesHint": "テストログインに成功するとオンにできます。",
  "loginProviders.add": "ログインサービスを追加",
  "loginProviders.empty": "登録されたログインサービスはありません。",
  "loginProviders.noOrigin":
    "コンソールの公開アドレス（CONSOLE_ORIGIN）が設定されていないため、ログインサービスを作成できません。運用者に設定を依頼してください。",
  "loginProviders.primaryOwnerOnly":
    "招待された人のみにする設定、ログインサービス、パスワードログインは、プライマリーオーナーのみ変更できます",
  "loginProviders.join.section": "参加方法",
  "loginProviders.join.title": "招待された人のみ",
  "loginProviders.join.does.invited":
    "既存のメンバーはそのままログインできます。",
  "loginProviders.join.does.open":
    "下のドメインの人は、招待なしでメンバーとして参加します。",
  "loginProviders.join.does.mixed":
    "選ぶと、すべてのログインサービスに適用されます。選ぶまでは現在のままです。",
  "loginProviders.join.mixed":
    "ログインサービスごとに招待のルールが異なります。招待なしで参加できる: {open}。招待が必要: {invited}。",
  "loginProviders.join.invited": "招待された人のみ",
  "loginProviders.join.open": "招待なしで参加",
  "loginProviders.join.noDomains":
    "招待なしで参加できるようにするには、先にログインサービスに許可ドメインを書いてください。",
  "loginProviders.join.domainsOf": "{name} の許可ドメイン",
  "loginProviders.join.staysInvited":
    "許可ドメインがないため、招待なしでも参加できるようにしても、このサービスは招待が必要です。",
  "loginProviders.join.change": "変更",
  "loginProviders.join.changeDomains": "{name} の許可ドメインを変更",
  "loginProviders.join.elsewhere":
    "すべてのログインサービスをまとめて設定します:",
  "loginProviders.column.name": "ログインサービス",
  "loginProviders.column.state": "状態",
  "loginProviders.column.tested": "最後のテスト",
  "loginProviders.state.draft": "下書き",
  "loginProviders.state.needs_test": "テストが必要",
  "loginProviders.state.ready": "オンにできます",
  "loginProviders.state.enabled": "オン",
  "loginProviders.state.enabled_secret_pending": "オン · 新しい secret 待ち",
  "loginProviders.neverTested": "テストしていません",
  "loginProviders.addDescription":
    "作成時にサーバーが issuer の設定ドキュメントをその場で確認します。issuer は作成後に変更できません。",
  "loginProviders.name": "名前",
  "loginProviders.nameHint": "ログイン画面のボタンに表示されます。",
  "loginProviders.issuer": "Issuer",
  "loginProviders.issuerHint":
    "プロバイダーが示すアドレスです。例: https://accounts.google.com",
  "loginProviders.problem.issuer_mismatch":
    "設定ドキュメントの issuer が入力したアドレスと異なります。プロバイダーが示すアドレスをそのまま入力してください。Entra ID はテナントごとの issuer を使います。",
  "loginProviders.problem.invalid_document":
    "このアドレスの設定ドキュメントを読めません。issuer のアドレスを確認してください。",
  "loginProviders.problem.insecure_endpoint":
    "https ではないアドレスは使えません。",
  "loginProviders.problem.unsupported_flow":
    "このプロバイダーは authorization code フローに対応していません。",
  "loginProviders.problem.unsupported_algorithm":
    "このプロバイダーの署名アルゴリズムには対応していません。",
  "loginProviders.problem.unsupported_client_auth":
    "このプロバイダーの client 認証方式には対応していません。client secret を使う方式が必要です。",
  "loginProviders.problem.pkce_unsupported":
    "このプロバイダーは PKCE S256 に対応していません。",
  "loginProviders.problem.unreachable":
    "このアドレスから応答がありません。アドレスとサーバーのネットワークを確認してください。",
  "loginProviders.problem.address_not_allowed":
    "サーバーがリクエストを送れないアドレスです。",
  "loginProviders.problem.verified_email_required":
    "Google プロバイダーでは検証済みメールの要求をオフにできません。",
  "loginProviders.problem.jit_requires_domains":
    "招待なしで参加できるプロバイダーには、許可ドメインが1つ以上必要です。ドメインを書くか、「招待された人のみ」をオンにしてください。",
  "loginProviders.error.exists": "同じ issuer のプロバイダーがすでにあります。",
  "loginProviders.error.enabled":
    "オンのプロバイダーではできません。先にオフにしてください。",
  "loginProviders.error.notTested":
    "現在の設定でテストログインが通るとオンにできます。",
  "loginProviders.error.clientMissing":
    "先に Client ID と client secret を入力してください。",
  "loginProviders.error.stale":
    "ほかの場所で設定が変更されました。読み直したので、確認してもう一度お試しください。",
  "loginProviders.notFound":
    "このプロバイダーはありません。削除された可能性があります。",
  "loginProviders.section.general": "一般",
  "loginProviders.rename": "名前を変更",
  "loginProviders.section.register": "ログインサービスに登録する値",
  "loginProviders.section.registerHint":
    "プロバイダー（IdP）でアプリを作成するとき、この redirect URI を登録してください。",
  "loginProviders.redirectUri": "Redirect URI",
  "loginProviders.redirectUriNone":
    "CONSOLE_ORIGIN が設定されていないため、アドレスを作れません。",
  "loginProviders.copy": "コピー",
  "loginProviders.copied": "コピーしました。",
  "loginProviders.copyFailed":
    "コピーできませんでした。選択してコピーしてください。",
  "loginProviders.hosts": "リクエスト先",
  "loginProviders.hostsHint":
    "ログイン時に、このサーバーがこれらの host にリクエストを送ります。",
  "loginProviders.discovery": "設定ドキュメント",
  "loginProviders.discoveryChecked": "最後に読んだ日時",
  "loginProviders.refresh": "読み直す",
  "loginProviders.refreshing": "読み込み中…",
  "loginProviders.section.client": "クライアント情報",
  "loginProviders.section.clientHint":
    "プロバイダーでアプリを作成すると発行される値です。",
  "loginProviders.clientId": "Client ID",
  "loginProviders.unset": "未設定",
  "loginProviders.clientEdit": "変更",
  "loginProviders.clientEditTitle": "Client ID と認証方式",
  "loginProviders.clientEditDescription":
    "変更すると、オンにする前にもう一度テストが必要です。別のアプリ登録の client ID に変えると、プロバイダーがユーザーを区別する値が変わり、既存ユーザーの連携が切れることがあります（Entra ID など）。",
  "loginProviders.authMethod": "Client 認証方式",
  "loginProviders.authMethod.client_secret_basic":
    "HTTP Basic (client_secret_basic)",
  "loginProviders.authMethod.client_secret_post":
    "POST ボディ (client_secret_post)",
  "loginProviders.lockedWhileOn":
    "オンの間は変更できません。オフにして変更し、テストしてからもう一度オンにしてください。",
  "loginProviders.secret": "Client secret",
  "loginProviders.secretStored": "保存済み ••••{last4}",
  "loginProviders.secretPending":
    "新しい値 ••••{last4} がテストを待っています。この値でテストログインが通ると切り替わり、それまでログインは現在の値を使います。",
  "loginProviders.secretSet": "値を入力",
  "loginProviders.secretChange": "値を変更",
  "loginProviders.secretTitle": "Client secret を入力",
  "loginProviders.secretDescriptionOff":
    "保存すると、オンにする前にもう一度テストが必要です。",
  "loginProviders.secretDescriptionOn":
    "新しい値はすぐには使われず、テストログインを待ちます。現在使っている値をもう一度入力すると、待っている値を取り下げます。",
  "loginProviders.section.rules": "参加条件",
  "loginProviders.section.rulesHint":
    "このプロバイダーのアカウントのうち、誰を受け入れるかを決めます。",
  "loginProviders.rulesEdit": "ルールを変更",
  "loginProviders.rulesEditDescription":
    "オンのプロバイダーにはすぐに適用されます。オフのプロバイダーは、変更後にもう一度テストしないとオンにできません。",
  "loginProviders.domains": "許可ドメイン",
  "loginProviders.domainsAny": "制限なし",
  "loginProviders.domainsHint":
    "メールのドメインがここにあるアカウントだけがログインできます。カンマか空白で区切って{max}個まで書き、空にすると制限しません。",
  "loginProviders.domainInvalid":
    "{domain} はドメイン名ではありません。@ や *、パスを付けずに example.com のように書いてください。",
  "loginProviders.domainsTooMany": "許可ドメインは{max}個まで書けます。",
  "loginProviders.jit": "招待なしで参加",
  "loginProviders.jit.off": "受け入れない",
  "loginProviders.jit.member": "メンバーとして参加",
  "loginProviders.jitOpen":
    "許可ドメインがないため、このプロバイダーがメールアドレスを保証したアカウントなら誰でも招待なしで参加します。アドレスを保証するプロバイダーなら許可ドメインを書き、そうでなければ「招待された人のみ」をオンにしてください。許可ドメインを書くと、それ以外のアカウントは接続済みでもログインが拒否されます。",
  "loginProviders.verified": "検証済みメール",
  "loginProviders.verified.required": "要求する",
  "loginProviders.verified.optional": "要求しない",
  "loginProviders.verifiedHint":
    "要求しない場合、プロバイダーがメールの検証状態を知らせないアカウントもログインできます。そのアカウントは招待リンクでのみ参加し、メールアドレスで招待や既存のアカウントを探すことはありません。",
  "loginProviders.verifiedGoogle": "Google プロバイダーは常に要求します。",
  "loginProviders.section.test": "テストとオン",
  "loginProviders.stateHint.draft":
    "Client ID と client secret を入力するとテストできます。",
  "loginProviders.stateHint.needs_test":
    "現在の設定でテストログインが通るとオンにできます。",
  "loginProviders.stateHint.ready":
    "テストが通りました。オンにするとログイン画面にボタンが表示されます。",
  "loginProviders.stateHint.enabled":
    "ログイン画面にボタンが表示されています。",
  "loginProviders.stateHint.enabled_secret_pending":
    "ログインは現在の client secret で続きます。新しい値はテストログインが通ると使われます。",
  "loginProviders.test": "テストログイン",
  "loginProviders.testStarting": "移動しています…",
  "loginProviders.testHint":
    "プロバイダーのログイン画面に移動します。アカウントもセッションも作成しません。",
  "loginProviders.testedAt": "最後に通ったテスト",
  "loginProviders.testElsewhere":
    "ここから始めると、プロバイダーが {origin} に戻すため失敗します。",
  "loginProviders.testElsewhereLink": "そのアドレスでこの画面を開く",
  "loginProviders.enable": "オンにする",
  "loginProviders.enabling": "オンにしています…",
  "loginProviders.disable": "オフにする",
  "loginProviders.disableRow": "このログインサービスをオフにする",
  "loginProviders.disableDescription":
    "ログイン画面から外れ、このプロバイダーでログインしたセッションがすべて終了します。",
  "loginProviders.disableTitle": "{name} をオフにしますか？",
  "loginProviders.disableConsequence":
    "このプロバイダーでログインした人は全員ログアウトされます。自分がこのプロバイダーでログインしている場合、自分のセッションも終了します。あとでもう一度オンにできます。",
  "loginProviders.disableReason": "すでにオフです。",
  "loginProviders.delete": "削除",
  "loginProviders.deleteRow": "このログインサービスを削除",
  "loginProviders.deleteDescription":
    "設定と client secret を削除します。このプロバイダーで入った人のアカウントは残ります。",
  "loginProviders.deleteTitle": "{name} を削除しますか？",
  "loginProviders.deleteConsequence":
    "設定と client secret が削除され、元に戻せません。人々のアカウントは残ります。",
  "loginProviders.toConnect.title":
    "新しいログインサービスを自分で連携する必要がある人がいます",
  "loginProviders.toConnect.person": "{name}（{email}）",
  "loginProviders.toConnect.personStuck":
    "{name}（{email}）: 別のログイン方法なし",
  "loginProviders.toConnect.how":
    "この人たちが新しいログインサービスを使うには、先に Werft にログインし、{menu.account} > {menu.loginMethods}でそのサービスを連携する必要があります。",
  "loginProviders.toConnect.first":
    "別のログイン方法がない人は、削除するとログインできなくなります。削除する前にこのプロバイダーをもう一度オンにし、本人がログインして新しいログインサービスを連携するようにしてください。このプロバイダーでもログインできない場合は、無効化してから、同じメールアドレスを招待してください。新しいアカウントで始まり、以前の会話は表示されず、以前のアカウントは再有効化できなくなります。",
  "loginProviders.toConnect.unknown":
    "新しいログインサービスを自分で連携する必要がある人がいるか確認できませんでした。閉じてからもう一度開いてください。",
  "loginProviders.deleteReason":
    "オンのプロバイダーは、オフにしてから削除できます。",
  "loginProviders.done.saved": "保存しました。",
  "loginProviders.done.secretPending":
    "新しい値を受け取りました。テストログインが通ると使われます。",
  "loginProviders.done.enabled":
    "オンにしました。ログイン画面にボタンが表示されます。",
  "loginProviders.done.disabled":
    "オフにしました。セッションを {count} 件終了しました。",
  "loginProviders.done.refreshed":
    "設定ドキュメントを読み直しました。オンにする前にもう一度テストが必要です。",
  "loginProviders.result.title": "テストログインの結果",
  "loginProviders.result.passed": "テストが通りました。",
  "loginProviders.result.unrecorded":
    "プロバイダーは応答しましたが、テスト中に設定が変更されたため、合格として記録しませんでした。もう一度テストしてください。",
  "loginProviders.result.failed":
    "テストに失敗しました。オンのプロバイダーのログインはそのままです。",
  "loginProviders.result.reason": "理由コード",
  "loginProviders.result.subject": "Subject (sub)",
  "loginProviders.result.email": "メール",
  "loginProviders.result.emailVerified": "email_verified",
  "loginProviders.result.addressOwned": "メールの確認",
  "loginProviders.result.yes": "はい",
  "loginProviders.result.no": "いいえ",
  "loginProviders.result.unsaid": "送信なし",
  "loginProviders.result.addressOwned.yes":
    "プロバイダーは、このアドレスがこのアカウントのものだと証明しています。",
  "loginProviders.result.addressOwned.no":
    "プロバイダーはこのアドレスを証明していません。このアドレスではアカウントを探さず、参加もさせません。",
  "loginProviders.result.entry": "ログイン結果",
  "loginProviders.result.entry.signs_in":
    "連携済みのアカウントでログインします。",
  "loginProviders.result.entry.links":
    "同じアドレスのアカウントに自動で連携され、そのアカウントでログインします。",
  "loginProviders.result.entry.link_required":
    "同じアドレスのアカウントがありますが、このプロバイダーの別のアカウントとすでに連携しているため、連携せずログインできません。",
  "loginProviders.result.entry.joins": "新しいメンバーとして参加します。",
  "loginProviders.result.entry.invite_only":
    "このアドレス宛ての招待がある場合のみ入れます。",
  "loginProviders.result.entry.domain_not_allowed":
    "許可ドメイン外のため拒否されます。",
  "loginProviders.result.entry.refused":
    "拒否されます。連携先のアカウントがオフになっているか、プロバイダーがアドレスを証明していません。",
  "loginProviders.result.back": "プロバイダーの設定へ",
  "loginProviders.disableReason.last":
    "パスワードログインがオフの間は、オンになっている最後のログインサービスをオフにできません。先にパスワードログインをオンにしてください。",
  "loginProviders.access.title": "パスワードログイン",
  "loginProviders.access.description":
    "オフにしても、プライマリーオーナーはパスワードでログインできます。",
  "loginProviders.access.state": "パスワードでログインできる人",
  "loginProviders.access.state.on": "パスワードを持つ全員",
  "loginProviders.access.state.emergency_only": "プライマリーオーナーのみ",
  "loginProviders.access.close": "オフにする",
  "loginProviders.access.close.name": "パスワードログインをオフにする",
  "loginProviders.access.closeDescription":
    "プライマリーオーナーのものを除き、パスワードログインはすべて切断されます。",
  "loginProviders.access.closedReason": "すでにオフです。",
  "loginProviders.access.open": "オンにする",
  "loginProviders.access.open.name": "パスワードログインをオンにする",
  "loginProviders.access.closeTitle": "パスワードログインをオフにしますか？",
  "loginProviders.access.closeConsequence":
    "プライマリーオーナーである自分以外は、パスワードでログインできなくなります。パスワードでログインしているほかの人は全員ログアウトされます。",
  "loginProviders.access.createFirst":
    "オフにすると、パスワードでログインできるのはプライマリーオーナーだけになりますが、あなたのアカウントにはまだパスワードがありません。先に作成してください。使用中のログインサービスで再ログインすると作成され、この画面に戻ってオフにできます。",
  "loginProviders.access.linkFirst":
    "パスワードログインをオフにするには、先にパスワードが必要です。ログインサービスが止まったときは、このパスワードでログインします。パスワードを作成するリンクを、サーバーの運用者に依頼してください。作成して再ログインすると、オフにできます。",
  "loginProviders.access.openTitle": "パスワードログインをオンにしますか？",
  "loginProviders.access.openConsequence":
    "パスワードを持つ人は、もう一度パスワードでログインできるようになります。",
  "loginProviders.access.reason.noProvider":
    "オンのログインサービスがないため、オフにできません。先にログインサービスをオンにしてください。",
  "loginProviders.access.reason.unready":
    "プライマリーオーナーにパスワードがないため、オフにできません。",
  "loginProviders.access.done.closed":
    "パスワードログインをオフにしました。セッションを {count} 件終了しました。",
  "loginProviders.access.done.opened": "パスワードログインをオンにしました。",
  "loginProviders.emergency.title": "緊急ログイン",
  "loginProviders.emergency.ready":
    "プライマリーオーナーがパスワードでログインできます",
  "loginProviders.emergency.missing": "プライマリーオーナーのパスワードなし",
  "credentialLifetimes.title": "ログインと API キーの有効期間",
  "credentialLifetimes.description":
    "ログインにはすぐに、キーには今後作成するものから適用されます。",
  "credentialLifetimes.kind.web_session_max_days": "ログイン",
  "credentialLifetimes.kind.personal_key_max_days": "個人 API キー",
  "credentialLifetimes.kind.agent_key_max_days": "エージェントキー",
  "credentialLifetimes.days": "{days} 日",
  "credentialLifetimes.noMaximum": "最大有効期間なし",
  "credentialLifetimes.noMaximumWarning.session":
    "最大有効期間なしにすると、ログインには独自の終わりがありません。使っている間続き、14 日使わないと終わります。",
  "credentialLifetimes.noMaximumWarning.key":
    "最大有効期間なしにすると、この種類のキーには独自の終わりがありません。有効期限なしで発行したキーは取り消すまで有効です。",
  "credentialLifetimes.change": "変更",
  "credentialLifetimes.change.name": "{kind}の最大有効期間を変更",
  "credentialLifetimes.changeDescription.session":
    "ログインした時点から数えます。下げると、それより古いログインは次のリクエストで再ログインになります。",
  "credentialLifetimes.changeDescription.key":
    "これから発行するキーから効きます。すでにあるキーの期限は変わりません。",
  "credentialLifetimes.field.days": "最大有効期間（日）",
  "credentialLifetimes.field.daysHint": "{min} 日から {max} 日までです。",
  "credentialLifetimes.saved": "{kind}の最大有効期間を保存しました。",
  "credentialLifetimes.apply.title": "既存のキーにも適用",
  "credentialLifetimes.apply.description":
    "有効期限のないキーが {days} 日後に期限切れになります。元に戻せません。",
  "credentialLifetimes.apply.count":
    "有効期限のないキー {count} 件 · 最終使用 {at}",
  "credentialLifetimes.apply.countNeverUsed":
    "有効期限のないキー {count} 件 · 使用記録なし",
  "credentialLifetimes.apply.countNone": "有効期限のないキーなし",
  "credentialLifetimes.apply.skipped": "最大有効期間なしのため適用しません",
  "credentialLifetimes.apply.action": "適用",
  "credentialLifetimes.apply.action.name": "既存のキーに最大有効期間を適用",
  "credentialLifetimes.apply.reason.none": "有効期限のないキーはありません。",
  "credentialLifetimes.apply.confirmTitle":
    "既存のキーに最大有効期間を適用しますか？",
  "credentialLifetimes.apply.consequence":
    "有効期限のないキー {count} 件が {at} ごろに期限切れになります。この方法で付けた期限は元に戻しません。",
  "credentialLifetimes.apply.done": "{count} 件のキーに期限を付けました: {at}",
};
