/**
 * The installation settings screens: the model settings' connections, the
 * MCP servers and the home screen's setup steps.
 */
export const settingsKo = {
  "settings.state.active": "사용 중",
  "settings.state.needs_value": "값 필요",
  "settings.state.unresolved": "자격 증명 확인 안 됨",
  "settings.state.disabled": "사용 중지됨",
  "settings.credential.stored": "저장 값 ••••{last4}",
  "settings.credential.storedEmpty": "저장 값 없음",
  "settings.credential.none": "인증 없음",
  "settings.immutable":
    "주소와 자격 증명 출처는 만든 뒤 바꿀 수 없습니다. 바꾸려면 새 id로 만드세요.",
  "settings.id": "id",
  "settings.idHint":
    "소문자·숫자와 . _ - 로 64자까지. 한 번 쓴 id는 사용 중지한 뒤에도 다시 쓸 수 없습니다.",
  "settings.valueHint":
    "8자 이상. 저장하면 바로 암호화되고 다시 보이지 않습니다. 끝 네 글자만 남습니다.",
  "settings.column.id": "id",
  "settings.column.credential": "자격 증명",
  "settings.column.state": "상태",
  "settings.column.actions": "동작",
  "settings.setValueTitle": "{id}의 값 바꾸기",
  "settings.setValueDescription":
    "새 값은 이 항목에만 묶여 저장됩니다. 도는 세션은 멈추지 않습니다.",
  "settings.value": "값",
  "settings.save": "저장",
  "settings.saving": "저장하는 중…",
  "settings.create": "만들기",
  "settings.creating": "만드는 중…",
  "settings.disable": "사용 중지",
  "settings.disableFor": "{id} 사용 중지",
  "settings.disableTitle": "{id} 연결을 사용 중지할까요?",
  "settings.disableConsequence":
    "되돌릴 수 없습니다. 이 id는 다시 쓸 수 없고, 이 항목을 쓰는 에이전트는 더 이상 실행되지 않습니다.",
  "settings.connections.disableConsequence":
    "이 id는 다른 연결에 쓸 수 없습니다. 이 연결로 모델을 부르는 에이전트와 세션은 다시 켤 때까지 실행되지 않습니다.",
  "settings.connections.disableReenable":
    "나중에 같은 화면에서 다시 켤 수 있습니다.",
  "settings.enable": "다시 켜기",
  "settings.enableFor": "{id} 다시 켜기",
  "settings.enableTitle": "{id} 연결을 다시 켤까요?",
  "settings.connections.enableConsequence":
    "이 연결을 다시 쓸 수 있게 됩니다. 설정을 다시 읽은 뒤, 이 연결을 쓰는 에이전트가 다시 동작합니다. 키를 읽지 못하면 목록에 그 상태로 표시됩니다.",
  "settings.done.enabled": "{id} 연결을 다시 켰습니다.",
  "settings.error.not_disabled": "이미 사용 중인 연결입니다.",
  "settings.error.definition_active":
    "같은 정의의 다른 연결이 사용 중이라 켤 수 없습니다. 그 연결을 먼저 사용 중지하세요.",
  "settings.error.needs_value":
    "저장된 키가 없어 다시 켤 수 없습니다. 새 연결을 만드세요.",
  "settings.connections.refused.key":
    "프로바이더가 {id} 연결의 키를 거절하고 있습니다.",
  "settings.connections.refused.models":
    "프로바이더가 {id} 연결에서 이 모델을 거절하고 있습니다: {models}",
  "settings.connections.refused.since": "{since}부터 거절되고 있습니다.",
  "settings.connections.refused.stopped":
    "에이전트가 스스로 하는 모델 호출(대화 요약, 끼어들기, 둘러보기, 루틴, 성과 판정)을 멈췄습니다. 사람이 부른 호출은 그대로 보냅니다. 새 키를 저장하면 바로 풀립니다. 키는 그대로 두고 프로바이더에서 고쳤다면 [다시 시도]를 누르세요.",
  "settings.connections.refused.stoppedModels":
    "에이전트가 스스로 하는 호출 가운데 이 모델을 쓰는 것만 멈췄습니다. 다른 모델은 그대로 씁니다. 프로바이더에서 이 키가 이 모델을 쓸 수 있는지 확인하고, 고친 뒤 [다시 시도]를 누르세요.",
  "settings.connections.refused.retryFor": "{id} 다시 시도",
  "settings.connections.refused.done":
    "{id}의 멈춤을 풀었습니다. 다음 호출이 또 거절되면 다시 멈춥니다.",
  "settings.connections.impact.checking": "영향을 확인하는 중…",
  "settings.connections.impact.failed":
    "영향 수를 확인하지 못했습니다. 그래도 사용 중지할 수 있습니다.",
  "settings.connections.impact.warning":
    "이 연결을 사용 중지하면 아래 대상은 이후 모델 호출이 거절되거나 끊길 수 있습니다.",
  "settings.connections.impact.agents":
    "지금 설정이 이 연결로 도는 에이전트: {count}개",
  "settings.connections.impact.sessions": "끝나지 않은 세션: {count}개",
  "settings.connections.impact.judge":
    "성과 판정 설정이 이 연결을 가리키고 있습니다.",
  "settings.done.created": "{id} 연결을 만들었습니다.",
  "settings.done.value": "{id}의 값을 바꿨습니다.",
  "settings.done.disabled": "{id} 연결을 사용 중지했습니다.",
  "settings.error.already_exists":
    "이미 쓴 id입니다. 사용 중지한 id도 다시 쓸 수 없습니다.",
  "settings.error.not_stored":
    "운영자 참조는 콘솔에서 보기와 사용 중지만 됩니다.",
  "settings.error.disabled": "사용 중지된 항목입니다.",
  "settings.error.invalid_entry": "입력이 올바르지 않습니다: {detail}",
  "settings.error.endpoint_unreachable":
    "엔드포인트의 이름을 찾지 못해 아무것도 저장하지 않았습니다. 주소를 확인하고 다시 시도하세요.",
  "settings.private.title": "사설 주소에 연결할까요?",
  "settings.private.body":
    "{address} 주소는 사설 네트워크에 있습니다. 연결하면 Werft가 이 서버에 세션의 대화 전체와 이 연결의 키를 보냅니다. 직접 운영하는 모델 서버인지 확인하세요.",
  "settings.private.confirm": "사설 주소로 연결",

  "settings.connections.title": "AI 모델",
  "settings.connections.description":
    "에이전트가 쓰는 AI 모델의 연결과 단가입니다. 이 설치의 모든 워크스페이스가 함께 씁니다.",
  "settings.connections.add": "연결 추가",
  "settings.prices.title": "모델 단가",
  "settings.prices.description":
    "토큰 100만 개당 값입니다. —는 가격표에 따로 적힌 단가가 없는 칸으로, 무료가 아니라 입력 단가를 바탕으로 계산합니다. 줄을 누르면 그 밖의 요금을 봅니다.",
  "settings.prices.search": "모델 검색",
  "settings.prices.provider": "제공 회사",
  "settings.prices.series": "시리즈",
  "settings.prices.all": "{name} 전체",
  "settings.prices.other": "기타",
  "settings.prices.model": "모델",
  "settings.prices.input": "입력",
  "settings.prices.output": "출력",
  "settings.prices.cacheRead": "캐시 읽기",
  "settings.prices.cacheWrite": "단기 쓰기",
  "settings.prices.cacheWriteLong": "장기 쓰기",
  "settings.prices.operator": "어드민이 적은 단가",
  "settings.prices.empty": "조건에 맞는 모델이 없습니다.",
  "settings.prices.range": "전체 {total}개 중 {from}–{to}",
  "settings.prices.pages": "단가 표 페이지",
  "settings.prices.previous": "이전",
  "settings.prices.next": "다음",
  "settings.prices.page": "{page}페이지",
  "settings.prices.open": "{model} 요금 상세 열기",
  "settings.prices.close": "요금 상세 닫기",
  "settings.prices.operatorOf": "연결 {id}에 운영자가 넣은 단가입니다.",
  "settings.prices.aboveTokens": "입력이 {tokens} 토큰을 넘을 때",
  "settings.prices.fromTokens": "입력이 {tokens} 토큰 이상일 때",
  "settings.prices.noRateAbove":
    "입력이 {tokens} 토큰을 넘으면 가격표에 단가가 없습니다.",
  "settings.prices.speed": "{speed} 모드: 모든 단가의 {multiple}배",
  "settings.prices.us": "US 지역 추론: 모든 단가의 {multiple}배",
  "settings.prices.webSearch": "웹 검색 1회: {price}",
  "settings.connections.empty":
    "모델 연결이 없습니다. 연결을 추가하고 모델 목록을 정하면 에이전트가 고를 수 있습니다.",
  "settings.connections.kind": "종류",
  "settings.connections.kindHint.openai_decisions":
    "성과 판정기 Luna(OpenAI Decisions API)가 부르는 연결입니다. 모델은 gpt-6-luna로 정해져 있고, 에이전트는 이 연결로 실행되지 않습니다.",
  "settings.connections.endpoint": "엔드포인트",
  "settings.connections.endpointDefault":
    "공식 주소가 채워져 있습니다. 비우면 같은 주소로 저장되고, 프록시나 호환 서버를 쓸 때만 바꿉니다.",
  "settings.connections.endpointRequired":
    "litellm에는 기본 주소가 없습니다. 엔드포인트를 입력하세요.",
  "settings.connections.billing.per_token": "토큰당 비용 집계",
  "settings.connections.billing.none": "비용 집계 안 함",
  "settings.connections.billing.unknown": "이 콘솔이 모르는 비용 집계 방식",
  "settings.connections.authKind": "인증 방식",
  "settings.connections.changeCredential": "{kind} 설정",
  "settings.connections.changeCredentialFor": "{id}의 {kind} 설정",
  "settings.connections.authKind.api_key": "API 키",
  "settings.connections.authKind.bearer": "Bearer 토큰",
  "settings.connections.key": "키 값",

  "settings.connections.nav": "AI 모델",
  "settings.mcp.nav": "MCP 서버",
  "settings.mcp.title": "MCP 서버",

  "home.setup.connection": "모델 연결 추가하기",
  "home.setup.connectionHint": "설정의 AI 모델에서 엔드포인트와 키를 넣습니다.",
  "home.setup.toConnections": "AI 모델",
  "settings.connections.models": "모델",
  "settings.connections.noModels": "모델 없음",
  "settings.models.title": "사용할 모델",
  "settings.models.description":
    "공급자가 알려 준 모델 가운데 에이전트 카드가 이 연결에서 쓸 모델을 고릅니다. 저장해야 바뀌며, 뺀 모델로 도는 세션은 돌던 턴을 마친 뒤 다음 턴부터 멈춥니다. 보낸 메시지는 지워지지 않고 기다리며, 그 모델을 다시 켠 뒤 메시지를 한 번 더 보내야 기다리던 메시지부터 실행됩니다. 새로 고른 모델의 비용은 목록을 저장한 뒤 연결의 [관리]를 눌러 '모델별 비용'에서 바꿉니다.",
  "settings.models.connection": "연결",
  "settings.models.list": "모델",
  "settings.models.refresh": "목록 새로고침",
  "settings.models.loading": "공급자에서 모델 목록을 불러오는 중…",
  "settings.models.notListed": "목록에 없음",
  "settings.models.notListedHint":
    "공급자가 더는 알려 주지 않는 모델입니다. 체크를 풀고 저장해야 빠집니다.",
  "settings.models.count": "{count}개 선택 (최대 {max}개)",
  "settings.models.tooMany":
    "모델은 {max}개까지 저장할 수 있습니다. {count}개가 선택되어 있습니다.",
  "settings.models.empty": "공급자가 돌려준 모델이 없습니다.",
  "settings.models.skipped":
    "에이전트가 쓰지 않는 모델 {count}개(임베딩·음성·이미지 등)는 목록에서 뺐습니다.",
  "settings.models.truncated":
    "목록이 길어 앞부분만 보입니다. 빠진 모델은 저장된 것만 아래에 남습니다.",
  "settings.models.error.url_insecure":
    "엔드포인트가 https가 아니어서 키를 보낼 수 없습니다. http는 사설 주소로만 풀리는 엔드포인트만 씁니다.",
  "settings.models.error.address_not_allowed":
    "이 엔드포인트로는 키를 보낼 수 없습니다. 이름은 공개 주소로만 또는 사설 주소로만 풀려야 하고, loopback·link-local·metadata 주소나 이 설치의 구성 요소 주소로 풀리면 거절합니다.",
  "settings.models.error.provider_unauthorized":
    "공급자가 이 키를 거절했습니다. 키 값을 확인하세요.",
  "settings.models.error.provider_answered":
    "공급자가 모델 목록 요청에 HTTP 상태 {status} 응답을 보냈습니다.",
  "settings.models.error.provider_unreachable":
    "공급자에 닿지 못했습니다. 잠시 뒤 목록을 새로고침하세요.",
  "settings.models.error.provider_failed":
    "공급자의 답을 모델 목록으로 읽지 못했습니다.",
  "settings.models.error.credential_reflected":
    "공급자의 답에 키가 그대로 들어 있어 목록을 버렸습니다.",
  "settings.models.error.credential_unresolved":
    "이 서버가 아직 연결의 키를 읽지 못했습니다. 잠시 뒤 목록을 새로고침하세요.",
  "settings.models.error.kind_unsupported":
    "성과 판정 전용 연결에는 모델 목록이 없습니다.",
  "settings.models.error.unknown":
    "모델 목록을 불러오지 못했습니다. 저장된 모델은 그대로 저장할 수 있습니다.",
  "settings.models.save": "모델 저장",
  "settings.models.saving": "저장하는 중…",
  "settings.done.models": "{id}의 모델 {count}개를 저장했습니다.",
  "settings.billing.set": "모델별 비용",
  "settings.billing.title": "모델별 비용",
  "settings.billing.description":
    "모델마다 호출을 토큰당으로 셀지 0원으로 둘지 정합니다. Claude·OpenAI 가격표와 길이 구간 가격표에 없는 모델에는 단가를 넣을 수 있습니다. 바꾼 값은 그 모델의 다음 호출부터 적용됩니다. 이미 받은 세션의 '과금 없음' 표시는 세션을 받을 때의 값을 그대로 씁니다.",
  "settings.billing.per_token": "토큰당 과금",
  "settings.billing.none": "0원",
  "settings.billing.adminZeroed": "어드민이 0원으로 바꿈",
  "settings.billing.unlisted": "단가 표에 없는 모델",
  "settings.billing.notCarried": "옮기지 않음(길이 구간)",
  "settings.billing.notCarriedHint":
    "프롬프트 길이에 따라 단가가 바뀌는 모델이라 LiteLLM 단가표의 단가를 옮기지 않았습니다. 다음 릴리스로 올리기 전에 아래 칸에 단가를 넣습니다. 넣지 않으면 다음 릴리스부터 공개 주소 연결에서는 이 모델을 부르지 않고, 사설망 연결에서는 0원으로 셉니다.",
  "settings.billing.rates.legend": "{model} 단가 (백만 토큰당 USD)",
  "settings.billing.rates.input": "입력",
  "settings.billing.rates.output": "출력",
  "settings.billing.rates.cache_read": "캐시 읽기",
  "settings.billing.rates.cache_write": "캐시 쓰기",
  "settings.billing.rates.cache_write_long": "긴 캐시 쓰기",
  "settings.billing.rates.exactName":
    "단가는 이 이름 그대로에만 붙습니다. 답이 가격표에 있는 모델 이름으로 오면 둘 중 비싼 쪽으로 셉니다.",
  "settings.billing.rates.cacheFill":
    "캐시 칸을 비우면 입력 단가에서 채웁니다: 캐시 읽기는 입력과 같게, 캐시 쓰기는 입력의 1.25배, 긴 캐시 쓰기는 입력의 2.5배입니다. 캐시 쓰기를 입력보다, 긴 캐시 쓰기를 캐시 쓰기나 캐시 읽기보다 낮게 넣어도 그 값까지 올려 셉니다.",
  "settings.billing.rates.block":
    "이 모델을 막으려면 연결의 모델 목록에서 빼세요. 돌고 있는 turn은 끝까지 가고, 그 뒤로 이 모델의 새 turn과 대화 호출은 나가지 않습니다.",
  "settings.billing.rates.required": "이 칸은 꼭 넣어야 합니다.",
  "settings.billing.rates.invalid":
    "0부터 {max}까지, 소수 {decimals}자리까지의 숫자로 넣으세요.",
  "settings.billing.basis.table": "단가표의 단가로 셉니다.",
  "settings.billing.basis.litellm": "LiteLLM 단가표의 단가로 셉니다.",
  "settings.billing.basis.private_unlisted":
    "사설망 연결이라 0원으로 셉니다. 단가를 넣으면 그 단가로 토큰당 셉니다.",
  "settings.billing.basis.unpriced":
    "공개 주소 연결이고 단가를 몰라 세션에서 이 모델을 부르지 않습니다. 단가를 넣으면 그 단가로 셉니다.",
  "settings.billing.basis.admin": "어드민이 정한 값입니다.",
  "settings.billing.basis.admin_carried":
    "연결을 만들 때 비용 집계를 하지 않도록 둔 값입니다.",
  "settings.billing.basis.unknown": "이 콘솔이 모르는 근거로 정한 값입니다.",
  "settings.billing.zeroWarning":
    "단가표가 아는 모델을 0원으로 바꿉니다: {models}. 이 모델의 호출은 청구된 비용과 세션 비용 한도에 들어가지 않고, 사용량의 '살펴볼 것'에서 따로 셉니다. 에이전트의 월 예산에서는 정가로 환산해 뺍니다.",
  "settings.billing.empty": "고른 모델이 없습니다. 먼저 모델 목록을 정하세요.",
  "settings.billing.save": "비용 저장",
  "settings.done.billing": "{id}의 모델별 비용을 저장했습니다.",
  "settings.done.billingZeroed":
    "{id}의 모델별 비용을 저장했습니다. 단가표가 아는 모델 {models}의 호출은 이제 0원으로 셉니다.",
  "home.setup.models": "모델 연결에 사용할 모델 정하기",
  "home.setup.modelsHint": "연결마다 사용할 모델을 고릅니다.",
} as const;

export const settingsEn: Record<keyof typeof settingsKo, string> = {
  "settings.state.active": "Active",
  "settings.state.needs_value": "Needs a value",
  "settings.state.unresolved": "Credential unresolved",
  "settings.state.disabled": "Disabled",
  "settings.credential.stored": "Stored value ••••{last4}",
  "settings.credential.storedEmpty": "No stored value",
  "settings.credential.none": "No authentication",
  "settings.immutable":
    "The address and where the credential comes from cannot change after it is made. To change them, make a new id.",
  "settings.id": "id",
  "settings.idHint":
    "Lowercase letters, digits and . _ -, up to 64. An id once used is never used again, even after it is disabled.",
  "settings.valueHint":
    "At least 8 characters. Encrypted as soon as it is saved and never shown again; only the last four characters stay.",
  "settings.column.id": "id",
  "settings.column.credential": "Credential",
  "settings.column.state": "State",
  "settings.column.actions": "Actions",
  "settings.setValueTitle": "Replace the value of {id}",
  "settings.setValueDescription":
    "The new value is stored for this entry alone. Running sessions keep running.",
  "settings.value": "Value",
  "settings.save": "Save",
  "settings.saving": "Saving…",
  "settings.create": "Create",
  "settings.creating": "Creating…",
  "settings.disable": "Disable",
  "settings.disableFor": "Disable {id}",
  "settings.disableTitle": "Disable {id}?",
  "settings.disableConsequence":
    "This cannot be undone. The id is never used again, and the agents that use this entry stop running.",
  "settings.connections.disableConsequence":
    "The id stays taken and cannot go to another connection. Agents and sessions that call their model through this connection do not run until it is turned back on.",
  "settings.connections.disableReenable":
    "You can turn it back on later from this screen.",
  "settings.enable": "Enable again",
  "settings.enableFor": "Enable {id} again",
  "settings.enableTitle": "Enable {id} again?",
  "settings.connections.enableConsequence":
    "This connection can be used again. Once the settings are read again, agents that use it run again. If its key cannot be read, the list shows it in that state.",
  "settings.done.enabled": "{id} is enabled again.",
  "settings.error.not_disabled": "This connection is already in use.",
  "settings.error.definition_active":
    "Another connection in use is exactly what this one is, so it cannot be enabled. Disable that one first.",
  "settings.error.needs_value":
    "Its stored key is gone, so it cannot be enabled again. Make a new connection.",
  "settings.connections.refused.key":
    "The provider is refusing the key of connection {id}.",
  "settings.connections.refused.models":
    "The provider is refusing these models on connection {id}: {models}",
  "settings.connections.refused.since": "First refused {since}.",
  "settings.connections.refused.stopped":
    "Model calls agents make on their own (conversation summaries, interjections, look-arounds, routines, achievement judgments) are stopped. Calls people ask for still go out. Saving a new key ends this at once. If you keep the key and fixed it at the provider, choose [Try again].",
  "settings.connections.refused.stoppedModels":
    "Only the calls agents make on their own with these models are stopped. Other models are used as before. Check at the provider whether this key may use these models, and once that is fixed, choose [Try again].",
  "settings.connections.refused.retryFor": "Retry {id}",
  "settings.connections.refused.done":
    "{id} is no longer stopped. If the next call is refused too, it stops again.",
  "settings.connections.impact.checking": "Checking what this affects…",
  "settings.connections.impact.failed":
    "Could not check what this affects. You can still disable it.",
  "settings.connections.impact.warning":
    "If you disable this connection, model calls from the following can be refused or cut off from then on.",
  "settings.connections.impact.agents":
    "Agents whose current settings run on this connection: {count}",
  "settings.connections.impact.sessions": "Sessions not yet ended: {count}",
  "settings.connections.impact.judge":
    "A workspace's achievement judge setting points at this connection.",
  "settings.done.created": "{id} was created.",
  "settings.done.value": "The value of {id} was replaced.",
  "settings.done.disabled": "{id} was disabled.",
  "settings.error.already_exists":
    "This id was used already. A disabled id is never used again either.",
  "settings.error.not_stored":
    "An operator's reference can only be shown and disabled in the console.",
  "settings.error.disabled": "This entry is disabled.",
  "settings.error.invalid_entry": "The entry is invalid: {detail}",
  "settings.error.endpoint_unreachable":
    "The endpoint's name could not be found, so nothing was saved. Check the address and try again.",
  "settings.private.title": "Connect to a private address?",
  "settings.private.body":
    "{address} is on a private network. Once connected, Werft sends this server each session's whole conversation and this connection's key. Make sure it is a model server you run.",
  "settings.private.confirm": "Connect to private address",

  "settings.connections.title": "AI models",
  "settings.connections.description":
    "The AI model connections agents use, and their prices. Shared by every workspace on this installation.",
  "settings.connections.add": "Add connection",
  "settings.prices.title": "Model prices",
  "settings.prices.description":
    "Prices per million tokens. — means the price table gives no rate of its own: it is not free, it is worked out from the input rate. Press a row for other charges.",
  "settings.prices.search": "Search models",
  "settings.prices.provider": "Provider",
  "settings.prices.series": "Series",
  "settings.prices.all": "{name}: all",
  "settings.prices.other": "Other",
  "settings.prices.model": "Model",
  "settings.prices.input": "Input",
  "settings.prices.output": "Output",
  "settings.prices.cacheRead": "Cache read",
  "settings.prices.cacheWrite": "Short write",
  "settings.prices.cacheWriteLong": "Long write",
  "settings.prices.operator": "Entered by an admin",
  "settings.prices.empty": "No model matches.",
  "settings.prices.range": "{from}–{to} of {total}",
  "settings.prices.pages": "Price table pages",
  "settings.prices.previous": "Previous",
  "settings.prices.next": "Next",
  "settings.prices.page": "Page {page}",
  "settings.prices.open": "Open the price details of {model}",
  "settings.prices.close": "Close price details",
  "settings.prices.operatorOf": "Rates the operator set on connection {id}.",
  "settings.prices.aboveTokens": "Input above {tokens} tokens",
  "settings.prices.fromTokens": "Input of {tokens} tokens or more",
  "settings.prices.noRateAbove":
    "The price table has no rate for input above {tokens} tokens.",
  "settings.prices.speed": "{speed} mode: {multiple}x every rate",
  "settings.prices.us": "US-only inference: {multiple}x every rate",
  "settings.prices.webSearch": "One web search: {price}",
  "settings.connections.empty":
    "No model connections. Add one and list its models, and agents can pick it.",
  "settings.connections.kind": "Kind",
  "settings.connections.kindHint.openai_decisions":
    "The connection the achievement judge Luna (OpenAI Decisions API) calls. Its model is fixed to gpt-6-luna, and no agent runs on it.",
  "settings.connections.endpoint": "Endpoint",
  "settings.connections.endpointDefault":
    "The official address is filled in. Leave it empty to store the same address; change it only for a proxy or a compatible server.",
  "settings.connections.endpointRequired":
    "litellm has no default address. Enter an endpoint.",
  "settings.connections.billing.per_token": "Per-token cost tracking",
  "settings.connections.billing.none": "No cost tracking",
  "settings.connections.billing.unknown":
    "Cost tracking this console doesn't know",
  "settings.connections.authKind": "Authentication",
  "settings.connections.changeCredential": "Set {kind}",
  "settings.connections.changeCredentialFor": "Set {kind} for {id}",
  "settings.connections.authKind.api_key": "API key",
  "settings.connections.authKind.bearer": "Bearer token",
  "settings.connections.key": "Key",

  "settings.connections.nav": "AI models",
  "settings.mcp.nav": "MCP servers",
  "settings.mcp.title": "MCP servers",

  "home.setup.connection": "Add a model connection",
  "home.setup.connectionHint":
    "Enter an endpoint and a key under AI models in Settings.",
  "home.setup.toConnections": "AI models",
  "settings.connections.models": "Models",
  "settings.connections.noModels": "No models",
  "settings.models.title": "Models in use",
  "settings.models.description":
    "Pick, from the models the provider lists, the ones an agent's card may use on this connection. Nothing changes until you save; a session on a model taken off finishes the turn it is running and starts no other. Its messages are kept and wait: after the model is turned back on, they run, oldest first, only once one more message is sent. To change the cost of a newly picked model, save the list, then press Manage on the connection and use 'Cost per model'.",
  "settings.models.connection": "Connection",
  "settings.models.list": "Models",
  "settings.models.refresh": "Refresh list",
  "settings.models.loading": "Loading the model list from the provider…",
  "settings.models.notListed": "Not listed",
  "settings.models.notListedHint":
    "The provider no longer lists these. They stay until you uncheck them and save.",
  "settings.models.count": "{count} selected (up to {max})",
  "settings.models.tooMany":
    "A connection holds up to {max} models; {count} are selected.",
  "settings.models.empty": "The provider listed no models.",
  "settings.models.skipped":
    "{count} models no agent runs on (embeddings, speech, images and the like) are left out.",
  "settings.models.truncated":
    "The list is long, so only its first part shows. Saved models beyond it stay below.",
  "settings.models.error.url_insecure":
    "The endpoint is not https, so the key cannot be sent there. Only an endpoint that resolves to private addresses alone uses http.",
  "settings.models.error.address_not_allowed":
    "The key cannot be sent to this endpoint. Its name must resolve to public addresses alone or to private addresses alone, and is refused when it resolves to a loopback, link-local or metadata address or to one of this installation's components.",
  "settings.models.error.provider_unauthorized":
    "The provider refused this key. Check the key's value.",
  "settings.models.error.provider_answered":
    "The provider answered the model list request with HTTP {status}.",
  "settings.models.error.provider_unreachable":
    "The provider could not be reached. Refresh the list in a moment.",
  "settings.models.error.provider_failed":
    "The provider's answer could not be read as a model list.",
  "settings.models.error.credential_reflected":
    "The provider's answer contained the key itself, so the list was discarded.",
  "settings.models.error.credential_unresolved":
    "This server has not read the connection's key yet. Refresh the list in a moment.",
  "settings.models.error.kind_unsupported":
    "A connection only for achievement judging has no model list.",
  "settings.models.error.unknown":
    "The model list could not be loaded. The saved models can still be saved as they are.",
  "settings.models.save": "Save models",
  "settings.models.saving": "Saving…",
  "settings.done.models": "Saved {count} models for {id}.",
  "settings.billing.set": "Cost per model",
  "settings.billing.title": "Cost per model",
  "settings.billing.description":
    "Choose for each model whether its calls are counted per token or cost nothing. A model not in the Claude or OpenAI price tables or the length-tier price table can take rates you enter. A change applies from that model's next call. A session already accepted keeps the “Not billed” mark it was accepted with.",
  "settings.billing.per_token": "Per token",
  "settings.billing.none": "No cost",
  "settings.billing.adminZeroed": "Set to no cost by an admin",
  "settings.billing.unlisted": "Not in the price tables",
  "settings.billing.notCarried": "Not carried (length tiers)",
  "settings.billing.notCarriedHint":
    "This model's rates change with the prompt length, so its LiteLLM price table rates were not carried. Enter its rates below before upgrading to the next release. Otherwise, from the next release, sessions do not call it on a public endpoint, and it costs nothing inside the operator's network.",
  "settings.billing.rates.legend": "Rates for {model} (USD per million tokens)",
  "settings.billing.rates.input": "Input",
  "settings.billing.rates.output": "Output",
  "settings.billing.rates.cache_read": "Cache read",
  "settings.billing.rates.cache_write": "Cache write",
  "settings.billing.rates.cache_write_long": "Long cache write",
  "settings.billing.rates.exactName":
    "Rates apply to this exact name only. If an answer names a model in the price tables, the call is counted at the dearer of the two.",
  "settings.billing.rates.cacheFill":
    "A cache field left empty is filled from the input rate: cache read at the input rate, cache write at 1.25 times it, long cache write at 2.5 times it. A cache write entered below input, or a long cache write below cache write or cache read, is counted at that floor.",
  "settings.billing.rates.block":
    "To block this model, take it off the connection's model list. A turn already running finishes; after that, no new turn or conversation call goes to this model.",
  "settings.billing.rates.required": "This field is required.",
  "settings.billing.rates.invalid":
    "Enter a number from 0 to {max} with at most {decimals} decimal places.",
  "settings.billing.basis.table": "Counted at the price table's rate.",
  "settings.billing.basis.litellm":
    "Counted at the LiteLLM price table's rate.",
  "settings.billing.basis.private_unlisted":
    "Costs nothing on a private-network connection. Enter rates to count it per token at them.",
  "settings.billing.basis.unpriced":
    "On a public connection with no known price, sessions don't call this model. Enter rates to count it at them.",
  "settings.billing.basis.admin": "Set by an admin.",
  "settings.billing.basis.admin_carried":
    "Set when the connection was made without cost tracking.",
  "settings.billing.basis.unknown": "Set on a basis this console doesn't know.",
  "settings.billing.zeroWarning":
    "This sets a model the price tables know to no cost: {models}. Its calls stay out of the billed cost and a session's cost limit, and usage counts them apart under “Worth a look”. They still come out of an agent's monthly budget, converted at list price.",
  "settings.billing.empty": "No models are picked. Pick the model list first.",
  "settings.billing.save": "Save costs",
  "settings.done.billing": "Saved the cost per model for {id}.",
  "settings.done.billingZeroed":
    "Saved the cost per model for {id}. Calls to {models}, which the price tables know, now cost nothing.",
  "home.setup.models": "Pick the models in use on a connection",
  "home.setup.modelsHint": "For each connection, pick the models in use.",
};

export const settingsJa: Record<keyof typeof settingsKo, string> = {
  "settings.state.active": "使用中",
  "settings.state.needs_value": "値が必要",
  "settings.state.unresolved": "資格情報を確認できない",
  "settings.state.disabled": "使用停止",
  "settings.credential.stored": "保存値 ••••{last4}",
  "settings.credential.storedEmpty": "保存値なし",
  "settings.credential.none": "認証なし",
  "settings.immutable":
    "アドレスと資格情報の出どころは作成後に変えられません。変えるには新しい id で作ります。",
  "settings.id": "id",
  "settings.idHint":
    "小文字・数字と . _ - で 64 文字まで。一度使った id は使用停止後も再利用できません。",
  "settings.valueHint":
    "8 文字以上。保存するとすぐ暗号化され、二度と表示されません。末尾 4 文字だけが残ります。",
  "settings.column.id": "id",
  "settings.column.credential": "資格情報",
  "settings.column.state": "状態",
  "settings.column.actions": "操作",
  "settings.setValueTitle": "{id} の値を変える",
  "settings.setValueDescription":
    "新しい値はこの項目だけに結びつけて保存します。実行中のセッションは止まりません。",
  "settings.value": "値",
  "settings.save": "保存",
  "settings.saving": "保存中…",
  "settings.create": "作成",
  "settings.creating": "作成中…",
  "settings.disable": "使用停止",
  "settings.disableFor": "{id} を使用停止",
  "settings.disableTitle": "{id} を使用停止しますか？",
  "settings.disableConsequence":
    "元に戻せません。この id は再利用できず、この項目を使うエージェントは動かなくなります。",
  "settings.connections.disableConsequence":
    "この id は別の接続には使えません。この接続でモデルを呼ぶエージェントとセッションは、再び有効にするまで動きません。",
  "settings.connections.disableReenable":
    "あとからこの画面で再び有効にできます。",
  "settings.enable": "再び有効にする",
  "settings.enableFor": "{id} を再び有効にする",
  "settings.enableTitle": "{id} を再び有効にしますか？",
  "settings.connections.enableConsequence":
    "この接続を再び使えるようになります。設定を読み直したあと、この接続を使うエージェントが再び動きます。キーを読めない場合は、一覧にその状態で表示されます。",
  "settings.done.enabled": "{id} を再び有効にしました。",
  "settings.error.not_disabled": "すでに使用中の接続です。",
  "settings.error.definition_active":
    "同じ定義の別の接続が使用中のため、有効にできません。先にその接続を使用停止してください。",
  "settings.error.needs_value":
    "保存したキーがないため、再び有効にできません。新しい接続を作成してください。",
  "settings.connections.refused.key":
    "プロバイダーが接続 {id} のキーを拒否しています。",
  "settings.connections.refused.models":
    "プロバイダーが接続 {id} で次のモデルを拒否しています: {models}",
  "settings.connections.refused.since": "{since}から拒否されています。",
  "settings.connections.refused.stopped":
    "エージェントが自分から行うモデル呼び出し（会話の要約、会話への参加、見回り、ルーティン、成果の判定）を止めました。人が頼んだ呼び出しはそのまま送ります。新しいキーを保存するとすぐに解除されます。キーはそのままでプロバイダー側で直した場合は、[再試行]を押してください。",
  "settings.connections.refused.stoppedModels":
    "エージェントが自分から行う呼び出しのうち、このモデルを使うものだけを止めました。ほかのモデルはそのまま使います。このキーでこのモデルを使えるかをプロバイダー側で確認し、直してから[再試行]を押してください。",
  "settings.connections.refused.retryFor": "{id} を再試行",
  "settings.connections.refused.done":
    "{id} の停止を解除しました。次の呼び出しも拒否されると、再び止まります。",
  "settings.connections.impact.checking": "影響を確認しています…",
  "settings.connections.impact.failed":
    "影響の数を確認できませんでした。それでも使用停止できます。",
  "settings.connections.impact.warning":
    "この接続を使用停止すると、以下の対象は以後のモデル呼び出しが拒否されたり切断されたりすることがあります。",
  "settings.connections.impact.agents":
    "現在の設定がこの接続で動くエージェント: {count}件",
  "settings.connections.impact.sessions": "終了していないセッション: {count}件",
  "settings.connections.impact.judge":
    "成果判定の設定がこの接続を指しています。",
  "settings.done.created": "{id} を作成しました。",
  "settings.done.value": "{id} の値を変えました。",
  "settings.done.disabled": "{id} を使用停止しました。",
  "settings.error.already_exists":
    "使用済みの id です。使用停止した id も再利用できません。",
  "settings.error.not_stored":
    "運用者の参照はコンソールでは表示と使用停止だけできます。",
  "settings.error.disabled": "使用停止した項目です。",
  "settings.error.invalid_entry": "入力が正しくありません: {detail}",
  "settings.error.endpoint_unreachable":
    "エンドポイントの名前が見つからないため、何も保存していません。アドレスを確認して、もう一度お試しください。",
  "settings.private.title": "プライベートアドレスに接続しますか？",
  "settings.private.body":
    "{address} はプライベートネットワークにあります。接続すると、Werft はこのサーバーにセッションの会話全体とこの接続のキーを送ります。自分で運用しているモデルサーバーかどうかを確認してください。",
  "settings.private.confirm": "プライベートアドレスに接続",

  "settings.connections.title": "AI モデル",
  "settings.connections.description":
    "エージェントが使う AI モデルの接続と単価です。このインストールのすべてのワークスペースで共有します。",
  "settings.connections.add": "接続を追加",
  "settings.prices.title": "モデル単価",
  "settings.prices.description":
    "100万トークンあたりの価格です。—は単価表に個別の単価がない欄で、無料ではなく入力単価をもとに計算します。行を押すとその他の料金を確認できます。",
  "settings.prices.search": "モデルを検索",
  "settings.prices.provider": "提供元",
  "settings.prices.series": "シリーズ",
  "settings.prices.all": "{name}: すべて",
  "settings.prices.other": "その他",
  "settings.prices.model": "モデル",
  "settings.prices.input": "入力",
  "settings.prices.output": "出力",
  "settings.prices.cacheRead": "キャッシュ読み取り",
  "settings.prices.cacheWrite": "短期書き込み",
  "settings.prices.cacheWriteLong": "長期書き込み",
  "settings.prices.operator": "管理者が入力した単価",
  "settings.prices.empty": "条件に合うモデルがありません。",
  "settings.prices.range": "全{total}件中 {from}–{to}",
  "settings.prices.pages": "単価表のページ",
  "settings.prices.previous": "前へ",
  "settings.prices.next": "次へ",
  "settings.prices.page": "{page}ページ",
  "settings.prices.open": "{model} の料金の詳細を開く",
  "settings.prices.close": "料金の詳細を閉じる",
  "settings.prices.operatorOf": "運用者が接続 {id} に設定した単価です。",
  "settings.prices.aboveTokens": "入力が {tokens} トークンを超える場合",
  "settings.prices.fromTokens": "入力が {tokens} トークン以上の場合",
  "settings.prices.noRateAbove":
    "入力が {tokens} トークンを超える場合の単価は単価表にありません。",
  "settings.prices.speed": "{speed} モード: すべての単価の{multiple}倍",
  "settings.prices.us": "US 限定の推論: すべての単価の{multiple}倍",
  "settings.prices.webSearch": "ウェブ検索 1 回: {price}",
  "settings.connections.empty":
    "モデル接続がありません。接続を追加してモデル一覧を決めると、エージェントが選べます。",
  "settings.connections.kind": "種類",
  "settings.connections.kindHint.openai_decisions":
    "成果判定器 Luna(OpenAI Decisions API)が呼び出す接続です。モデルは gpt-6-luna に固定で、エージェントはこの接続では実行されません。",
  "settings.connections.endpoint": "エンドポイント",
  "settings.connections.endpointDefault":
    "公式アドレスが入力済みです。空にすると同じアドレスで保存されます。プロキシや互換サーバーを使うときだけ変更します。",
  "settings.connections.endpointRequired":
    "litellm には既定のアドレスがありません。エンドポイントを入力してください。",
  "settings.connections.billing.per_token": "トークン単位で集計",
  "settings.connections.billing.none": "集計しない",
  "settings.connections.billing.unknown": "このコンソールが知らない集計方法",
  "settings.connections.authKind": "認証方式",
  "settings.connections.changeCredential": "{kind}を設定",
  "settings.connections.changeCredentialFor": "{id} の{kind}を設定",
  "settings.connections.authKind.api_key": "API キー",
  "settings.connections.authKind.bearer": "Bearer トークン",
  "settings.connections.key": "キーの値",

  "settings.connections.nav": "AI モデル",
  "settings.mcp.nav": "MCP サーバー",
  "settings.mcp.title": "MCP サーバー",

  "home.setup.connection": "モデル接続を追加する",
  "home.setup.connectionHint":
    "設定の AI モデルで、エンドポイントとキーを入れます。",
  "home.setup.toConnections": "AI モデル",
  "settings.connections.models": "モデル",
  "settings.connections.noModels": "モデルなし",
  "settings.models.title": "使用するモデル",
  "settings.models.description":
    "プロバイダーが示したモデルから、エージェントのカードがこの接続で使うモデルを選びます。保存するまで変わりません。外したモデルで動くセッションは、実行中のターンを終えたあと、次のターンから止まります。送ったメッセージは消えずに待機し、そのモデルをもう一度オンにしたあと、メッセージをもう一度送ったときに、待機していたメッセージから順に実行されます。新しく選んだモデルの費用は、一覧を保存したあと、接続の［管理］を押して「モデルごとの費用」で変更します。",
  "settings.models.connection": "接続",
  "settings.models.list": "モデル",
  "settings.models.refresh": "一覧を更新",
  "settings.models.loading": "プロバイダーからモデル一覧を読み込んでいます…",
  "settings.models.notListed": "一覧にない",
  "settings.models.notListedHint":
    "プロバイダーがもう示さないモデルです。チェックを外して保存するまで残ります。",
  "settings.models.count": "{count} 件を選択（最大 {max} 件）",
  "settings.models.tooMany":
    "モデルは {max} 件まで保存できます。いま {count} 件を選んでいます。",
  "settings.models.empty": "プロバイダーが返したモデルはありません。",
  "settings.models.skipped":
    "エージェントが使わないモデル {count} 件（埋め込み・音声・画像など）は一覧から外しました。",
  "settings.models.truncated":
    "一覧が長いため、先頭の一部だけを表示しています。それより後の保存済みモデルは下に残ります。",
  "settings.models.error.url_insecure":
    "エンドポイントが https ではないため、キーを送れません。http はプライベートアドレスにだけ解決されるエンドポイントだけが使います。",
  "settings.models.error.address_not_allowed":
    "このエンドポイントにはキーを送れません。名前は公開アドレスだけ、またはプライベートアドレスだけに解決される必要があり、loopback・link-local・metadata のアドレスやこのインストールのコンポーネントのアドレスに解決されると拒否します。",
  "settings.models.error.provider_unauthorized":
    "プロバイダーがこのキーを拒否しました。キーの値を確認してください。",
  "settings.models.error.provider_answered":
    "プロバイダーがモデル一覧の要求に HTTP {status} で答えました。",
  "settings.models.error.provider_unreachable":
    "プロバイダーに届きませんでした。しばらくしてから一覧を更新してください。",
  "settings.models.error.provider_failed":
    "プロバイダーの答えをモデル一覧として読めませんでした。",
  "settings.models.error.credential_reflected":
    "プロバイダーの答えにキーがそのまま含まれていたため、一覧を破棄しました。",
  "settings.models.error.credential_unresolved":
    "このサーバーはまだ接続のキーを読めていません。しばらくしてから一覧を更新してください。",
  "settings.models.error.kind_unsupported":
    "成果判定専用の接続にはモデル一覧がありません。",
  "settings.models.error.unknown":
    "モデル一覧を読み込めませんでした。保存済みのモデルはそのまま保存できます。",
  "settings.models.save": "モデルを保存",
  "settings.models.saving": "保存中…",
  "settings.done.models": "{id} のモデル {count} 件を保存しました。",
  "settings.billing.set": "モデルごとの費用",
  "settings.billing.title": "モデルごとの費用",
  "settings.billing.description":
    "モデルごとに、呼び出しをトークン単位で数えるか0円にするかを決めます。Claude・OpenAI の単価表と長さ区間の単価表にないモデルには単価を入力できます。変更はそのモデルの次の呼び出しから適用されます。受け付け済みのセッションの「課金なし」表示は、受け付けたときの値のままです。",
  "settings.billing.per_token": "トークン単位で課金",
  "settings.billing.none": "0円",
  "settings.billing.adminZeroed": "管理者が0円に変更",
  "settings.billing.unlisted": "単価表にないモデル",
  "settings.billing.notCarried": "写していません(長さの区間)",
  "settings.billing.notCarriedHint":
    "プロンプトの長さで単価が変わるモデルのため、LiteLLM 単価表の単価を写していません。次のリリースへ上げる前に、下の欄に単価を入れます。入れないと、次のリリースから公開アドレスの接続ではセッションがこのモデルを呼ばず、社内ネットワークの接続では0円で数えます。",
  "settings.billing.rates.legend": "{model} の単価（100万トークンあたり USD）",
  "settings.billing.rates.input": "入力",
  "settings.billing.rates.output": "出力",
  "settings.billing.rates.cache_read": "キャッシュ読み取り",
  "settings.billing.rates.cache_write": "キャッシュ書き込み",
  "settings.billing.rates.cache_write_long": "長期キャッシュ書き込み",
  "settings.billing.rates.exactName":
    "単価はこの名前そのものにだけ付きます。応答が単価表にあるモデル名で返ると、2つのうち高いほうで数えます。",
  "settings.billing.rates.cacheFill":
    "キャッシュの欄を空にすると入力の単価から埋めます: キャッシュ読み取りは入力と同じ、キャッシュ書き込みは入力の1.25倍、長期キャッシュ書き込みは入力の2.5倍です。キャッシュ書き込みを入力より、長期キャッシュ書き込みをキャッシュ書き込みやキャッシュ読み取りより低く入力しても、その値まで引き上げて数えます。",
  "settings.billing.rates.block":
    "このモデルを止めるには、接続のモデル一覧から外してください。実行中の turn は最後まで進み、その後はこのモデルの新しい turn と会話呼び出しは行われません。",
  "settings.billing.rates.required": "この欄は必須です。",
  "settings.billing.rates.invalid":
    "0から{max}まで、小数{decimals}桁までの数値を入力してください。",
  "settings.billing.basis.table": "単価表の単価で数えます。",
  "settings.billing.basis.litellm": "LiteLLM 単価表の単価で数えます。",
  "settings.billing.basis.private_unlisted":
    "プライベートネットワークの接続のため0円で数えます。単価を入力すると、その単価でトークン単位に数えます。",
  "settings.billing.basis.unpriced":
    "公開アドレスの接続で単価が分からないため、セッションではこのモデルを呼び出しません。単価を入力すると、その単価で数えます。",
  "settings.billing.basis.admin": "管理者が決めた値です。",
  "settings.billing.basis.admin_carried":
    "接続を作成したときに、コストを集計しないとした値です。",
  "settings.billing.basis.unknown":
    "このコンソールが知らない根拠で決めた値です。",
  "settings.billing.zeroWarning":
    "単価表が知っているモデルを0円にします: {models}。このモデルの呼び出しは請求された費用とセッションの費用上限に含まれず、使用量の「確認したい点」で別に数えます。エージェントの月間予算からは、定価で換算して差し引きます。",
  "settings.billing.empty":
    "選んだモデルがありません。先にモデル一覧を決めてください。",
  "settings.billing.save": "費用を保存",
  "settings.done.billing": "{id} のモデルごとの費用を保存しました。",
  "settings.done.billingZeroed":
    "{id} のモデルごとの費用を保存しました。単価表が知っているモデル {models} の呼び出しは、これから0円で数えます。",
  "home.setup.models": "モデル接続で使用するモデルを決める",
  "home.setup.modelsHint": "接続ごとに、使用するモデルを選びます。",
};
