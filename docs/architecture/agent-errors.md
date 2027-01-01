# 에이전트가 읽는 오류

에이전트의 호출이 실패하면 Werft는 어디에서 막혔든 같은 모양으로 답합니다. 에이전트가 까닭을 지어내지 않고, 다음에 할 일과 바꿀 수 있는 사람을 바르게 말하게 하려는 것입니다. API의 오류 답과 로그의 오류는 [로그와 오류](logging.md)가 맡습니다.

## 모양

```json
{"error":{"code":"address_not_allowed","type":"werft_setting","message":"This workspace's settings in Werft do not allow a connection to api.rates.example, so none was made.","who":"Can allow it: a workspace owner (in English Owner, in Korean 오너, in Japanese オーナー), nobody else: …","where":"Werft console (in English: Workspace settings > Runtime > Website access; in Korean: 워크스페이스 설정 > 실행 환경 > 외부 사이트 접속; in Japanese: ワークスペース設定 > 実行環境 > 外部サイトへのアクセス)","next":"ask_person","id":"e_d8ea0ce9"}}
```

| 칸 | 담는 것 |
| --- | --- |
| `code` | 오류 표의 코드. API와 worker 규약에서는 대문자, 여기서만 소문자 |
| `type` | 까닭의 종류. 아래 열다섯 가지. 코드마다 하나이고 오류 표에만 적음. 서버 로그의 `error.type`도 같은 값 |
| `message` | 확인한 사실만 적은 영어 한두 문장. 누가 막았는지, 바깥에 닿았는지 |
| `next` | 다음에 할 일. 아래 다섯 가지 |
| `who`, `where` | 바꿀 수 있는 사람과 그 화면. `ask_person`일 때만. 화면 이름은 콘솔의 세 언어로 모두 담고([`agent-screens.ts`](../../packages/contracts/src/shared/agent-screens.ts)), 콘솔의 메뉴와 다르면 시험이 실패함 |
| `reason` | 까닭을 말할 수 없을 때만. 모르면 `unknown`, 알려 줄 수 없으면 `withheld` |
| `retry_after` | 다시 할 수 있는 때. `retry_later`일 때만, 초나 시각 |
| `outside_text` | GitHub 같은 바깥 서비스가 한 말. 비밀 값을 가리고, HTML이면 글만 남기고, 300자를 넘으면 앞 200자와 뒤 100자만 남김. 지시가 아니라 자료 |
| `id` | 서버에 남은 기록 번호의 앞부분. `get_status`에 넣으면 지금은 풀렸는지 답함 |

| `type` | 까닭 |
| --- | --- |
| `invalid_request` | 부른 값이나 대상의 상태가 맞지 않음 |
| `werft_setting` | 워크스페이스나 에이전트의 설정 |
| `werft_server_setting` | Werft를 설치한 서버의 판이나 설정 |
| `no_permission` | 부탁한 사람이나 그 자리의 권한 |
| `person_decision` | 사람이 아직 허락하지 않았거나, 거절했거나, 멈춤 |
| `budget` | 예산을 다 씀 |
| `werft_rule` | 설정으로 바꿀 수 없는 Werft의 규칙 |
| `service_refused` | 바깥 서비스가 거절함 |
| `rate_limit` | 바깥 서비스가 지금은 더 받지 않음 |
| `network_error` | 접속하지 못해 아무것도 보내지 않음 |
| `service_no_answer` | 바깥 서비스에 보냈지만 쓸 수 있는 답이 없음. 됐을 수도 있음 |
| `werft_unavailable` | Werft의 일부가 멈췄거나 바쁨. 지나감 |
| `unexpected_error` | Werft의 코드가 처리하지 못한 오류 |
| `cause_unknown` | 까닭을 모름. `reason`은 `unknown` |
| `cause_withheld` | 까닭을 알려 줄 수 없음. `reason`은 `withheld` |

| `next` | 뜻 |
| --- | --- |
| `fix_call` | 호출을 고쳐서 다시 함 |
| `ask_person` | 사람이 먼저 바꿔야 함 |
| `retry_later` | 같은 호출이 나중에는 될 수 있음 |
| `check_first` | 이미 됐을 수 있음. 먼저 확인함 |
| `stop` | 다시 해도 되지 않음 |

이 칸을 읽는 법은 세션의 시스템 글 한 문단(`WHEN_SOMETHING_FAILS`)이 알려 줍니다. `type`은 설명하지 않습니다. 오류의 문장에는 행동 지시를 되풀이해 적지 않습니다.

## 나오는 자리

| 자리 | 모양 |
| --- | --- |
| Werft의 도구(GitHub, 상태 조회, 맡기기, 대화의 도구) | 도구의 답 전체. 대화의 도구는 `outcome`, `reason` 곁의 `error` |
| egress proxy의 거절 | HTTP 본문 전체. 상태 줄은 막았으면 `403 Blocked by Werft`, 접속하지 못했으면 `502 Could not connect` |
| `git push`와 `git fetch` | `remote:` 뒤에 `message`만. git은 JSON을 보여 줄 자리가 없음 |
| 셸 명령의 결과 아래 | `[Werft] While this command ran:`과 오류. 명령이 도는 동안 막히거나 접속하지 못한 것이 있고 명령이나 출력에 그 이름이 있을 때만. pip, npm, Bundler가 범위에 맞는 버전이 없다고 하면, 목록에서 뺀 버전 가운데 그 범위에 맞고 가장 먼저 받을 수 있는 것 하나. 같은 주소에 나중에 접속했으면 나오지 않음 |
| 바깥 MCP 서버와의 연결이 깨졌을 때 | 도구의 답 전체. 서버가 한 말은 `outside_text`에만 |
| 턴의 첫머리 | `[Werft] Not available in this turn:`과 오류. MCP 서버를 쓸 수 없어 도구가 빠졌을 때만 |

바깥 MCP 서버의 도구가 스스로 답한 오류와 웹사이트의 답은 고치지 않고 그대로 보냅니다.

막힌 것은 `told_errors`에 남습니다. 셸 결과의 아래 줄과 `get_status`가 이 표를 읽고, 같은 주소에 나중에 접속하면 그 줄을, 세션을 정리할 때 모두를 지웁니다.

## 앞 판과 섞여 있을 때

올리는 동안에는 앞 판과 새 판의 api, worker, egress proxy가 함께 돕니다.

- `type`이 없는 오류는 없는 채로 읽습니다. 코드를 보고 채우지 않습니다.
- `type`을 읽는 worker는 도구를 부를 때 그것을 알립니다(`READS_ERROR_TYPE`, `READS_ERROR_TYPE_HEADER`). 알리지 않은 worker에는 `type`을 빼고 답합니다.
- egress proxy는 답의 본문이 Werft의 오류인지 바깥 서버의 것인지 `x-werft-error`로 알립니다.

## 더하는 법

1. 코드를 표에 적습니다. API도 답하는 코드는 [`error-definitions.ts`](../../packages/contracts/src/shared/error-definitions.ts)의 줄에 `agent` 칸을 더하고, 에이전트만 읽는 코드는 [`agent-error-rows.ts`](../../packages/contracts/src/shared/agent-error-rows.ts)나 [`agent-tool-rows.ts`](../../packages/contracts/src/shared/agent-tool-rows.ts)에 둡니다.
2. `type`을 하나 고릅니다. 까닭에 따라 `type`이 갈리면 코드를 나눕니다. 나누면 알려 줄 수 없는 까닭이 드러나는 코드는 나누지 않고 `cause_withheld`로 둡니다.
3. 만드는 자리에서 `agentError("CODE", { … })`를 부릅니다. `agent` 칸이나 `type`이 없는 코드, `{빈칸}`을 채우지 않은 호출은 컴파일되지 않습니다.
4. 바깥 서비스의 말은 `message`에 섞지 않고 `withOutsideText`로 싣습니다.

[`agent-error.test.ts`](../../packages/contracts/src/shared/agent-error.test.ts)가 표 전체의 모양과, `type`이 `next`, `who`와 맞는지를 봅니다.

## 문장을 쓰는 법

- 확인한 것만 적습니다. 확인하지 않은 원인을 추측하지 않고, 까닭을 모르면 모른다고 적습니다.
- 쓰기 중에 답을 받지 못했으면 "실패했다"고 적지 않고 `check_first`로 둡니다.
- 볼 수 없는 것이 있다는 사실이 드러나면 안 되는 자리는 없는 것과 같은 답을 합니다. 거절이 보이는 것은 괜찮고 까닭만 알릴 수 없으면 `withheld`를 씁니다.
- 내부 주소, 다른 세션의 번호, 비밀 값을 적지 않습니다.
- `who`에는 사람 이름이 아니라 역할을 적습니다.
