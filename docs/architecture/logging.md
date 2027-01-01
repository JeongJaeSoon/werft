# 로그와 오류

모든 프로그램의 로그 줄은 [`packages/system/src/log-record.ts`](../../packages/system/src/log-record.ts) 한 곳에서 만듭니다. 칸의 이름과 차례, 가리기, 두 가지 모양이 여기에 있습니다. 설치한 사람이 읽는 설명은 [구조화 로그 형식](../../apps/docs/content/docs/run-server/self-hosting/observability.mdx)입니다.

## 레벨

| 레벨 | 뜻 | 예 |
| --- | --- | --- |
| `error` | 일이 사라졌거나 사람이 손대야 함 | 세션을 끝내 시작하지 못함, 답을 Slack에 올리지 못하고 포기함 |
| `warn` | 일은 이어졌지만 운영자가 알아야 함 | 세 번째 시도에 성공함, 수집기에 보내지 못해 버림, 판정에 필요한 것을 읽지 못해 막음 |
| `info` | 정상으로 시작하고 끝난 일, 요청한 쪽의 까닭으로 거절한 것 | 요청을 처리함, 인증·권한·CSRF 거절, 허용하지 않은 주소로 나가려다 막힘 |
| `debug` | 고칠 때만 보는 것 | 오류가 난 코드의 자리(`stack`) |

거절의 레벨은 까닭이 어느 쪽에 있는지로 정합니다. 보낸 쪽의 신원, 권한, 요청의 모양이 까닭이면 `info`입니다. Werft나 Werft가 기대는 곳이 답하지 못해 막았으면 `warn`입니다. 관리자가 등록한 곳에 닿지 못하게 막은 것도 설정을 고쳐야 하므로 `warn`입니다.

레벨이나 `event`를 바꾸면 [`infra/datadog/definitions`](../../infra/datadog/definitions)의 알림과 지표, 사용자 문서도 함께 바꿉니다. [`tests/log-shape.test.ts`](../../tests/log-shape.test.ts)가 맞는지 봅니다.

## 두 가지 모양

`LOG_FORMAT`이 `json`이면 한 줄에 JSON 하나, `text`면 사람이 읽는 모양입니다. 정하지 않으면 터미널에서는 `text`, 그 밖에서는 `json`입니다. 담긴 것은 두 모양이 같습니다.

프로그램이 잡지 못한 오류와 실패한 명령도 stderr에 같은 모양의 한 줄로 남습니다. 던져진 오류(`process.uncaught`)와 아무도 기다리지 않은 promise의 실패(`process.unhandled_rejection`)는 똑같이 줄 하나를 남기고 프로그램을 코드 1로 끝냅니다. 줄을 쓰지 못해도 끝납니다. 요청 하나의 실패로 서버 전체가 끝나지 않게, 기다리지 않는 promise에는 `catch`를 붙입니다. 그 줄은 stderr에 바로 쓰고, 모니터링 도구로 보내는 것은 기다리지 않습니다. 그래서 도구에는 없을 수 있습니다. 새 프로그램은 시작할 때 `startProcess`를 부르고, 실패는 `reportFailure`로 남깁니다. 사람이 읽으라고 찍는 명령의 안내는 `printError`를 씁니다. 셋 모두 로그와 같은 가리기를 거칩니다.

[`tests/error-output.test.ts`](../../tests/error-output.test.ts)는 `if (import.meta.main`이 있는 파일이 시작 함수를 부르지 않거나, 정해 둔 파일 밖에서 `console.error`, `console.warn`, `process.stderr.write`, `Bun.stderr`를 쓰면 실패합니다. `import.meta.main` 없이 바로 도는 새 프로그램과 `console.log`로 찍은 오류는 잡지 못하므로, 그런 프로그램은 시험의 목록(`RUN_ONLY`)에 손으로 넣습니다.

## 바깥으로 보내기

로그 줄은 늘 표준 출력에 먼저 나오고, 콘솔에서 모니터링 도구를 연결하면 사본이 나갑니다. 바깥으로 보내는 것은 api뿐입니다. 다른 프로그램은 [`log-forward.ts`](../../packages/system/src/log-forward.ts)로 api의 수신 포트에 넘깁니다. 메모리에 정해진 크기만 모으고, 넘치거나 api가 받지 않으면 버립니다. 어느 프로그램도 이것을 기다리지 않습니다.

- 나가는 줄은 모두 [`sent-fields.ts`](../../packages/observability/src/otlp/sent-fields.ts)의 목록을 거칩니다. 글자 값은 목록에 적은 칸과 `_id`, `_ids`, `_at`으로 끝나는 칸만, 그것도 정한 모양일 때만 나갑니다. 숫자와 참·거짓은 모든 칸에서 나갑니다. 오류는 코드와 종류 같은 이름만 나가고 문장, `stack`, 앞선 원인의 문장은 표준 출력에만 남습니다.
- 새 칸은 목록에 넣기 전에는 나가지 않습니다. worker, 사람, 바깥 서비스가 쓴 글이 들어갈 수 있는 칸은 넣지 않습니다. 넣으면 공개 문서의 [로그에 담기는 내용](../../apps/docs/content/docs/run-server/self-hosting/data-locations.mdx#sent-logs)도 고칩니다. [`tests/docs-sent-logs.test.ts`](../../tests/docs-sent-logs.test.ts)가 둘을 견줍니다.
- `message`는 그대로 나갑니다. 코드에 적은 문장만 쓰고, 값은 칸에 넣습니다.
- worker와 대화 런타임의 줄은 허용 목록에 있는 칸만 나갑니다. 새 칸을 더하고 목록에 넣지 않으면 그 칸은 나가지 않고 시험이 실패합니다. 대화나 코드의 글이 들어갈 수 있는 칸은 넣지 않습니다.
- 받는 자리의 접속 기록과 "보내지 못함" 줄은 표준 출력에만 남깁니다. 보내기가 보낼 것을 만들지 않게 하려는 것입니다.
- 받는 쪽이 준 글은 로그에도 남기지 않습니다. 넣은 키가 되돌아올 수 있습니다.

## 오류

오류 코드는 [`error-definitions.ts`](../../packages/contracts/src/shared/error-definitions.ts)의 표에만 있습니다. 코드의 분류, HTTP 상태, 다시 해 볼 만한지(`retryable`)를 이 표가 정합니다. 같은 코드가 로그, 턴, 트레이스, 메트릭, 화면에 나옵니다.

| 칸 | 담는 것 |
| --- | --- |
| `code`, `category`, `retryable` | 표에 있는 코드와 그 줄. 표에 없는 오류에는 없음 |
| `type` | 그 코드로 에이전트에게 알리는 [까닭의 종류](agent-errors.md#모양). 에이전트가 만나지 않는 코드에는 없음 |
| `kind`, `message` | 오류 클래스의 이름과 원래 문장 |
| `source`, `source_code` | 실패한 바깥 서비스와 그쪽이 붙인 이름(`ECONNREFUSED`, SQLSTATE, `not_in_channel`) |
| `causes` | 앞의 원인. 가까운 것부터 다섯까지 |
| `stack` | `LOG_LEVEL=debug`일 때만 |

- 로그에는 오류의 문장이 아니라 오류 자체를 넘깁니다: `logger.warn("…", { error })`. 문장만 넘기면 코드와 앞의 원인이 사라집니다.
- 화면에는 코드에 맞는 문장이, 로그에는 원래 문장과 그 앞의 원인까지 남습니다.
- 새 오류 클래스는 `AppError`를 잇고 코드를 정합니다. 코드 없는 클래스는 가까이서 잡아 쓰는 신호뿐이고, [`architecture.test.ts`](../../tests/architecture.test.ts)의 `UNCODED_ERROR_CLASSES`에 적혀 있습니다. 목록에 없는 것이 생기면 이 시험이 실패합니다.
- `retryable`은 부르는 자리에서 정하지 않습니다. 같은 코드라도 까닭에 따라 달라지면 표 아래의 `RETRY_EXCEPTIONS`에 더합니다.
- API가 답하는 코드는 `API_ERROR_CODE_VALUES`에 있는 것뿐입니다. 안에서만 쓰는 코드는 공개 목록에 넣지 않습니다.
