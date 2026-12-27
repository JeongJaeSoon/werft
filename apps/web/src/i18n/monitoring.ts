/**
 * Settings > Monitoring. `{key}` is the destination's credential as
 * `monitoring.key.*` names it; `{object}` is the same with its Korean object
 * particle, and the bare name in the other languages.
 */
export const monitoringKo = {
  "monitoring.title": "모니터링 연동",
  "monitoring.description":
    "서버와 에이전트의 상태를 모니터링 도구로 보냅니다. 이 서버의 모든 워크스페이스에 적용됩니다.",
  "monitoring.server.title": "Werft 서버",
  "monitoring.server.description": "세션 상태, 오류, 비용",
  "monitoring.engine.description": "모델 요청, 도구 실행",
  "monitoring.beta": "{name} (베타)",
  "monitoring.content": "대화와 코드 포함",
  "monitoring.content.grafana_cloud":
    "대화와 코드가 Grafana Cloud로 전송됩니다.",
  "monitoring.content.datadog": "대화와 코드가 Datadog으로 전송됩니다.",
  "monitoring.content.langfuse": "대화와 코드가 Langfuse로 전송됩니다.",
  "monitoring.content.custom": "대화와 코드가 입력한 주소로 전송됩니다.",
  "monitoring.content.except":
    "어드민 모두가 볼 수 있는 세션의 글만 나갑니다. DM, 나만 보기, 비공개 채널, 골라 공유한 세션은 숫자만 나갑니다. 등록한 비밀 값과 비밀로 보이는 값은 가립니다.",

  "monitoring.destination": "전송 대상",
  "monitoring.destination.none": "전송 대상 없음",
  "monitoring.destination.grafana_cloud": "Grafana Cloud",
  "monitoring.destination.datadog": "Datadog",
  "monitoring.destination.langfuse": "Langfuse",
  "monitoring.destination.custom": "직접 입력",
  "monitoring.signals": "전송 항목",
  "monitoring.signal.logs": "로그",
  "monitoring.signal.metrics": "메트릭",
  "monitoring.signal.traces": "트레이스",
  "monitoring.logs.contents": "로그에 담기는 내용",
  "monitoring.newTab": "(새 탭에서 열림)",

  "monitoring.state.none": "연결 안 됨",
  "monitoring.state.connected": "연결됨",
  "monitoring.state.partly_failing": "일부 전송 실패",
  "monitoring.state.failing": "전송 실패",
  "monitoring.state.testing": "테스트 중",
  "monitoring.lastSent": "마지막 전송 {at}",
  "monitoring.carried":
    "서버의 환경 변수에서 옮긴 연결입니다. 트레이스만 보냅니다.",

  "monitoring.connect": "연결",
  "monitoring.test": "테스트 전송",
  "monitoring.change": "변경",
  "monitoring.disconnect": "연결 해제",
  "monitoring.testAndConnect": "테스트 후 연결",
  "monitoring.testAndSave": "테스트 후 저장",
  "monitoring.testing": "테스트 중…",

  "monitoring.endpoint": "OTLP 엔드포인트",
  "monitoring.instanceId": "인스턴스 ID",
  "monitoring.site": "사이트",
  "monitoring.region": "리전",
  "monitoring.region.jp": "일본 (jp.cloud.langfuse.com)",
  "monitoring.region.us": "미국 (us.cloud.langfuse.com)",
  "monitoring.region.eu": "유럽 (cloud.langfuse.com)",
  "monitoring.projectId": "프로젝트 ID",
  "monitoring.credential.api_token": "API 토큰",
  "monitoring.credential.api_key": "API 키",
  "monitoring.credential.secret_key": "비밀 키",
  "monitoring.credential.auth_header": "인증 헤더",
  "monitoring.key.api_token": "API 토큰",
  "monitoring.key.api_key": "API 키",
  "monitoring.key.secret_key": "비밀 키",
  "monitoring.key.auth_header": "인증 헤더",
  "monitoring.credential.keep": "바꿀 때만 입력",
  "monitoring.credential.optional": "사설망 주소면 비워도 됩니다.",
  "monitoring.credential.dropped":
    "비워 두면 인증 헤더 없이 보냅니다. 저장한 헤더는 새 주소로 보내지 않습니다.",

  "monitoring.keepsSending": "저장할 때까지 지금 설정으로 전송됩니다.",
  "monitoring.endpoint.required": "OTLP 엔드포인트를 입력하세요.",
  "monitoring.endpoint.invalid": "https://로 시작하는 주소를 입력하세요.",
  "monitoring.instanceId.required": "인스턴스 ID를 입력하세요.",
  "monitoring.projectId.required": "프로젝트 ID를 입력하세요.",
  "monitoring.id.invalid":
    "영문, 숫자, 기호만 쓸 수 있습니다. 콜론(:)은 쓸 수 없습니다.",
  "monitoring.credential.required": "{object} 입력하세요.",
  "monitoring.credential.invalid": "영문, 숫자, 기호만 쓸 수 있습니다.",
  "monitoring.again.endpoint": "엔드포인트를 바꾸면 {key}도 다시 입력하세요.",
  "monitoring.again.site": "사이트를 바꾸면 {key}도 다시 입력하세요.",
  "monitoring.again.region": "리전을 바꾸면 {key}도 다시 입력하세요.",
  "monitoring.signals.required": "전송 항목을 하나 이상 고르세요.",

  "monitoring.result.ok": "성공",
  "monitoring.result.failed": "실패",
  "monitoring.notConnected": "연결되지 않았습니다.",
  "monitoring.notSaved": "저장되지 않았습니다. 지금 설정으로 계속 전송됩니다.",
  "monitoring.fixOrUncheck":
    "실패한 항목을 고치거나 체크를 빼고 다시 시도하세요.",
  "monitoring.fix": "고친 뒤 다시 시도하세요.",

  "monitoring.failure.credential_refused":
    "인증 실패({status}) · {object} 확인하세요",
  "monitoring.failure.credential_refused.one":
    "인증 실패({status}) · {key} 값과 {signal} 권한을 확인하세요",
  "monitoring.failure.not_found":
    "주소를 찾을 수 없음({status}) · 엔드포인트를 확인하세요",
  "monitoring.failure.too_large":
    "전송한 데이터가 너무 큼(413) · 전송 대상의 크기 제한을 확인하세요",
  "monitoring.failure.too_many_requests":
    "요청이 너무 많음(429) · 계속되면 전송 대상의 요금제를 확인하세요",
  "monitoring.failure.redirected":
    "다른 주소로 이동됨({status}) · 이동된 주소를 엔드포인트에 입력하세요",
  "monitoring.failure.request_refused":
    "요청이 거절됨({status}) · 전송 대상이 OTLP를 받는지 확인하세요",
  "monitoring.failure.receiver_error":
    "전송 대상 오류({status}) · 전송 대상의 상태를 확인하세요",
  "monitoring.failure.records_refused":
    "일부가 거절됨 · 전송 대상의 수집 규칙을 확인하세요",
  "monitoring.failure.unreachable":
    "연결할 수 없음 · 주소와 방화벽을 확인하세요",
  "monitoring.failure.timed_out":
    "응답 시간 초과 · 전송 대상의 상태를 확인하세요",
  "monitoring.failure.address_not_allowed":
    "쓸 수 없는 주소 · 전송 대상의 실제 주소를 입력하세요",
  "monitoring.failure.https_required":
    "공개 주소는 https://로 시작해야 합니다. http://는 사설망 주소에만 쓸 수 있습니다.",
  "monitoring.failure.credential_required":
    "공개 주소로 보내려면 인증 헤더가 필요합니다.",
  "monitoring.failure.addresses_pending":
    "아직 주소를 확인할 수 없음 · 잠시 뒤 다시 시도하세요",
  "monitoring.failure.credential_unreadable":
    "저장한 {object} 읽을 수 없음 · 다시 입력하세요",

  "monitoring.connected": "연결했습니다.",
  "monitoring.saved": "저장했습니다.",
  "monitoring.tested": "테스트 전송에 성공했습니다.",
  "monitoring.testFailed": "테스트 전송에 실패했습니다.",
  "monitoring.testPartlyFailed": "{signals} 테스트 전송에 실패했습니다.",
  "monitoring.disconnected": "연결을 해제했습니다.",
  "monitoring.disconnect.title": "Werft 서버 연결을 해제할까요?",
  "monitoring.disconnect.engineTitle": "{name} 연결을 해제할까요?",
  "monitoring.disconnect.consequence":
    "{name} 전송이 멈추고 저장한 {object} 삭제합니다. 이미 보낸 데이터는 {place}에 남습니다.",
  "monitoring.disconnect.noKey":
    "{name} 전송이 멈춥니다. 이미 보낸 데이터는 {place}에 남습니다.",
  "monitoring.disconnect.receiver": "받은 곳",
};

export const monitoringEn: Record<keyof typeof monitoringKo, string> = {
  "monitoring.title": "Monitoring",
  "monitoring.description":
    "Sends server and agent status to a monitoring tool. Applies to every workspace on this server.",
  "monitoring.server.title": "Werft server",
  "monitoring.server.description": "Session states, errors and cost",
  "monitoring.engine.description": "Model requests and tool runs",
  "monitoring.beta": "{name} (beta)",
  "monitoring.content": "Include conversations and code",
  "monitoring.content.grafana_cloud":
    "Conversations and code are sent to Grafana Cloud.",
  "monitoring.content.datadog": "Conversations and code are sent to Datadog.",
  "monitoring.content.langfuse": "Conversations and code are sent to Langfuse.",
  "monitoring.content.custom":
    "Conversations and code are sent to the address you entered.",
  "monitoring.content.except":
    'Text is sent only from sessions every admin can see. DMs, private channels, and sessions shared as "Only me" or with chosen people or teams send numbers only. Registered secret values and values that look like secrets are masked.',

  "monitoring.destination": "Destination",
  "monitoring.destination.none": "No destination",
  "monitoring.destination.grafana_cloud": "Grafana Cloud",
  "monitoring.destination.datadog": "Datadog",
  "monitoring.destination.langfuse": "Langfuse",
  "monitoring.destination.custom": "Custom",
  "monitoring.signals": "Data to send",
  "monitoring.signal.logs": "Logs",
  "monitoring.signal.metrics": "Metrics",
  "monitoring.signal.traces": "Traces",
  "monitoring.logs.contents": "What the logs contain",
  "monitoring.newTab": "(opens in a new tab)",

  "monitoring.state.none": "Not connected",
  "monitoring.state.connected": "Connected",
  "monitoring.state.partly_failing": "Some data not sent",
  "monitoring.state.failing": "Sending failed",
  "monitoring.state.testing": "Testing",
  "monitoring.lastSent": "Last sent {at}",
  "monitoring.carried":
    "Moved from the server's environment variables. Sends traces only.",

  "monitoring.connect": "Connect",
  "monitoring.test": "Send a test",
  "monitoring.change": "Change",
  "monitoring.disconnect": "Disconnect",
  "monitoring.testAndConnect": "Test and connect",
  "monitoring.testAndSave": "Test and save",
  "monitoring.testing": "Testing…",

  "monitoring.endpoint": "OTLP endpoint",
  "monitoring.instanceId": "Instance ID",
  "monitoring.site": "Site",
  "monitoring.region": "Region",
  "monitoring.region.jp": "Japan (jp.cloud.langfuse.com)",
  "monitoring.region.us": "US (us.cloud.langfuse.com)",
  "monitoring.region.eu": "Europe (cloud.langfuse.com)",
  "monitoring.projectId": "Project ID",
  "monitoring.credential.api_token": "API token",
  "monitoring.credential.api_key": "API key",
  "monitoring.credential.secret_key": "Secret key",
  "monitoring.credential.auth_header": "Authorization header",
  "monitoring.key.api_token": "API token",
  "monitoring.key.api_key": "API key",
  "monitoring.key.secret_key": "secret key",
  "monitoring.key.auth_header": "authorization header",
  "monitoring.credential.keep": "Enter only to change it",
  "monitoring.credential.optional":
    "You can leave this empty for a private network address.",
  "monitoring.credential.dropped":
    "Leave this empty to send without an authorization header. The stored header is not sent to the new address.",

  "monitoring.keepsSending":
    "Data is sent with the current settings until you save.",
  "monitoring.endpoint.required": "Enter the OTLP endpoint.",
  "monitoring.endpoint.invalid": "Enter an address that starts with https://.",
  "monitoring.instanceId.required": "Enter the instance ID.",
  "monitoring.projectId.required": "Enter the project ID.",
  "monitoring.id.invalid":
    "Use only English letters, digits and symbols. Colons (:) are not allowed.",
  "monitoring.credential.required": "Enter the {object}.",
  "monitoring.credential.invalid":
    "Use only English letters, digits and symbols.",
  "monitoring.again.endpoint": "To change the endpoint, enter the {key} again.",
  "monitoring.again.site": "To change the site, enter the {key} again.",
  "monitoring.again.region": "To change the region, enter the {key} again.",
  "monitoring.signals.required": "Choose at least one kind of data to send.",

  "monitoring.result.ok": "Succeeded",
  "monitoring.result.failed": "Failed",
  "monitoring.notConnected": "Not connected.",
  "monitoring.notSaved":
    "Not saved. Data is still sent with the current settings.",
  "monitoring.fixOrUncheck": "Fix what failed or uncheck it, then try again.",
  "monitoring.fix": "Fix it, then try again.",

  "monitoring.failure.credential_refused":
    "Authentication failed ({status}) · Check the {object}",
  "monitoring.failure.credential_refused.one":
    "Authentication failed ({status}) · Check the {key} and its {signal} permission",
  "monitoring.failure.not_found":
    "Address not found ({status}) · Check the endpoint",
  "monitoring.failure.too_large":
    "Data too large (413) · Check the destination's size limit",
  "monitoring.failure.too_many_requests":
    "Too many requests (429) · If this continues, check the destination's plan",
  "monitoring.failure.redirected":
    "Redirected ({status}) · Enter the address it redirects to",
  "monitoring.failure.request_refused":
    "Request refused ({status}) · Check that the destination accepts OTLP",
  "monitoring.failure.receiver_error":
    "Destination error ({status}) · Check the destination's status",
  "monitoring.failure.records_refused":
    "Some data was rejected · Check the destination's ingestion rules",
  "monitoring.failure.unreachable":
    "Cannot connect · Check the address and your firewall",
  "monitoring.failure.timed_out": "Timed out · Check the destination's status",
  "monitoring.failure.address_not_allowed":
    "Address not allowed · Enter the destination's actual address",
  "monitoring.failure.https_required":
    "A public address must start with https://. http:// works only for a private network address.",
  "monitoring.failure.credential_required":
    "A public address needs an authorization header.",
  "monitoring.failure.addresses_pending":
    "The address cannot be checked yet · Try again in a moment",
  "monitoring.failure.credential_unreadable":
    "Cannot read the stored {object} · Enter it again",

  "monitoring.connected": "Connected.",
  "monitoring.saved": "Saved.",
  "monitoring.tested": "Test sent.",
  "monitoring.testFailed": "The test failed.",
  "monitoring.testPartlyFailed": "The test failed for: {signals}.",
  "monitoring.disconnected": "Disconnected.",
  "monitoring.disconnect.title": "Disconnect the Werft server?",
  "monitoring.disconnect.engineTitle": "Disconnect {name}?",
  "monitoring.disconnect.consequence":
    "Sending to {name} stops and the stored {object} is deleted. Data already sent stays at {place}.",
  "monitoring.disconnect.noKey":
    "Sending to {name} stops. Data already sent stays at {place}.",
  "monitoring.disconnect.receiver": "the destination",
};

export const monitoringJa: Record<keyof typeof monitoringKo, string> = {
  "monitoring.title": "モニタリング連携",
  "monitoring.description":
    "サーバーとエージェントの状態をモニタリングツールに送信します。このサーバーのすべてのワークスペースに適用されます。",
  "monitoring.server.title": "Werft サーバー",
  "monitoring.server.description": "セッションの状態、エラー、コスト",
  "monitoring.engine.description": "モデルへのリクエスト、ツールの実行",
  "monitoring.beta": "{name}（ベータ）",
  "monitoring.content": "会話とコードを含める",
  "monitoring.content.grafana_cloud":
    "会話とコードが Grafana Cloud に送信されます。",
  "monitoring.content.datadog": "会話とコードが Datadog に送信されます。",
  "monitoring.content.langfuse": "会話とコードが Langfuse に送信されます。",
  "monitoring.content.custom": "会話とコードが入力したアドレスに送信されます。",
  "monitoring.content.except":
    "文章を送信するのは、ワークスペースの管理者全員が見られるセッションだけです。DM、「自分だけ」、非公開チャンネル、相手を選んで共有したセッションは数値だけを送信します。登録したシークレットの値と、シークレットに見える値は伏せます。",

  "monitoring.destination": "送信先",
  "monitoring.destination.none": "送信先なし",
  "monitoring.destination.grafana_cloud": "Grafana Cloud",
  "monitoring.destination.datadog": "Datadog",
  "monitoring.destination.langfuse": "Langfuse",
  "monitoring.destination.custom": "直接入力",
  "monitoring.signals": "送信項目",
  "monitoring.signal.logs": "ログ",
  "monitoring.signal.metrics": "メトリクス",
  "monitoring.signal.traces": "トレース",
  "monitoring.logs.contents": "ログに含まれる内容",
  "monitoring.newTab": "（新しいタブで開きます）",

  "monitoring.state.none": "未接続",
  "monitoring.state.connected": "接続済み",
  "monitoring.state.partly_failing": "一部送信失敗",
  "monitoring.state.failing": "送信失敗",
  "monitoring.state.testing": "テスト中",
  "monitoring.lastSent": "最終送信 {at}",
  "monitoring.carried":
    "サーバーの環境変数から移行した接続です。トレースのみ送信します。",

  "monitoring.connect": "接続",
  "monitoring.test": "テスト送信",
  "monitoring.change": "変更",
  "monitoring.disconnect": "接続を解除",
  "monitoring.testAndConnect": "テストして接続",
  "monitoring.testAndSave": "テストして保存",
  "monitoring.testing": "テスト中…",

  "monitoring.endpoint": "OTLP エンドポイント",
  "monitoring.instanceId": "インスタンス ID",
  "monitoring.site": "サイト",
  "monitoring.region": "リージョン",
  "monitoring.region.jp": "日本 (jp.cloud.langfuse.com)",
  "monitoring.region.us": "米国 (us.cloud.langfuse.com)",
  "monitoring.region.eu": "ヨーロッパ (cloud.langfuse.com)",
  "monitoring.projectId": "プロジェクト ID",
  "monitoring.credential.api_token": "API トークン",
  "monitoring.credential.api_key": "API キー",
  "monitoring.credential.secret_key": "シークレットキー",
  "monitoring.credential.auth_header": "認証ヘッダー",
  "monitoring.key.api_token": "API トークン",
  "monitoring.key.api_key": "API キー",
  "monitoring.key.secret_key": "シークレットキー",
  "monitoring.key.auth_header": "認証ヘッダー",
  "monitoring.credential.keep": "変更する場合のみ入力",
  "monitoring.credential.optional":
    "プライベートネットワークのアドレスの場合は、空欄のままでかまいません。",
  "monitoring.credential.dropped":
    "空欄にすると、認証ヘッダーなしで送信します。保存済みのヘッダーは新しいアドレスには送信しません。",

  "monitoring.keepsSending": "保存するまで、現在の設定で送信を続けます。",
  "monitoring.endpoint.required": "OTLP エンドポイントを入力してください。",
  "monitoring.endpoint.invalid":
    "https:// で始まるアドレスを入力してください。",
  "monitoring.instanceId.required": "インスタンス ID を入力してください。",
  "monitoring.projectId.required": "プロジェクト ID を入力してください。",
  "monitoring.id.invalid":
    "半角英数字と記号のみ使えます。コロン（:）は使えません。",
  "monitoring.credential.required": "{object}を入力してください。",
  "monitoring.credential.invalid": "半角英数字と記号のみ使えます。",
  "monitoring.again.endpoint":
    "エンドポイントを変更する場合は、{key}ももう一度入力してください。",
  "monitoring.again.site":
    "サイトを変更する場合は、{key}ももう一度入力してください。",
  "monitoring.again.region":
    "リージョンを変更する場合は、{key}ももう一度入力してください。",
  "monitoring.signals.required": "送信項目を 1 つ以上選択してください。",

  "monitoring.result.ok": "成功",
  "monitoring.result.failed": "失敗",
  "monitoring.notConnected": "接続されていません。",
  "monitoring.notSaved": "保存されていません。現在の設定で送信を続けます。",
  "monitoring.fixOrUncheck":
    "失敗した項目を修正するか、チェックを外して、もう一度お試しください。",
  "monitoring.fix": "修正してから、もう一度お試しください。",

  "monitoring.failure.credential_refused":
    "認証に失敗しました（{status}）。{object}を確認してください。",
  "monitoring.failure.credential_refused.one":
    "認証に失敗しました（{status}）。{key}と{signal}の権限を確認してください。",
  "monitoring.failure.not_found":
    "アドレスが見つかりません（{status}）。エンドポイントを確認してください。",
  "monitoring.failure.too_large":
    "データが大きすぎます（413）。送信先のサイズ制限を確認してください。",
  "monitoring.failure.too_many_requests":
    "リクエストが多すぎます（429）。続く場合は、送信先の料金プランを確認してください。",
  "monitoring.failure.redirected":
    "別のアドレスにリダイレクトされました（{status}）。リダイレクト先のアドレスをエンドポイントに入力してください。",
  "monitoring.failure.request_refused":
    "リクエストが拒否されました（{status}）。送信先が OTLP に対応しているか確認してください。",
  "monitoring.failure.receiver_error":
    "送信先でエラーが発生しました（{status}）。送信先の状態を確認してください。",
  "monitoring.failure.records_refused":
    "一部のデータが拒否されました。送信先の取り込みルールを確認してください。",
  "monitoring.failure.unreachable":
    "接続できません。アドレスとファイアウォールを確認してください。",
  "monitoring.failure.timed_out":
    "応答がタイムアウトしました。送信先の状態を確認してください。",
  "monitoring.failure.address_not_allowed":
    "使用できないアドレスです。送信先の実際のアドレスを入力してください。",
  "monitoring.failure.https_required":
    "公開アドレスは https:// で始まる必要があります。http:// はプライベートネットワークのアドレスでのみ使えます。",
  "monitoring.failure.credential_required":
    "公開アドレスに送信するには、認証ヘッダーが必要です。",
  "monitoring.failure.addresses_pending":
    "まだアドレスを確認できません。しばらくしてから、もう一度お試しください。",
  "monitoring.failure.credential_unreadable":
    "保存済みの{object}を読み取れません。もう一度入力してください。",

  "monitoring.connected": "接続しました。",
  "monitoring.saved": "保存しました。",
  "monitoring.tested": "テスト送信に成功しました。",
  "monitoring.testFailed": "テスト送信に失敗しました。",
  "monitoring.testPartlyFailed": "{signals}のテスト送信に失敗しました。",
  "monitoring.disconnected": "接続を解除しました。",
  "monitoring.disconnect.title": "Werft サーバーの接続を解除しますか？",
  "monitoring.disconnect.engineTitle": "{name} の接続を解除しますか？",
  "monitoring.disconnect.consequence":
    "{name} への送信が止まり、保存済みの{object}は削除されます。送信済みのデータは{place}に残ります。",
  "monitoring.disconnect.noKey":
    "{name} への送信が止まります。送信済みのデータは{place}に残ります。",
  "monitoring.disconnect.receiver": "送信先",
};
