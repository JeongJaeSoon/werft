# 에이전트가 읽는 오류

에이전트의 호출이 실패하면 Werft는 어디에서 막혔든 같은 모양으로 답합니다. 에이전트가 까닭을 지어내지 않고, 다음에 할 일과 바꿀 수 있는 사람을 바르게 말하게 하려는 것입니다. API의 오류 답과 로그의 오류는 [로그와 오류](logging.md)가 맡습니다.

## 모양

```json
{"error":{"code":"address_not_allowed","message":"Werft did not let this session connect to api.rates.example: the address is not on this agent's allowed list. The site was not reached.","who":"Can allow it: a workspace owner (in Korean 오너, in Japanese オーナー), nobody else: a manager of this agent cannot. Can send the owner a request, these two alone: the person who asked for this work (in Korean 이 일을 시킨 사람, in Japanese この作業を頼んだ人), most often the one you are answering, and a manager of this agent (in Korean 에이전트 관리자, in Japanese エージェント管理者). Never say any workspace member can. A guest or someone from another organization who asked cannot, and asks a manager to. Tell the person all of this","where":"Werft console (in English: Workspace settings > System > Website access; in Korean: 워크스페이스 설정 > 시스템 설정 > 외부 사이트 접속; in Japanese: ワークスペース設定 > システム設定 > 外部サイトへのアクセス)","next":"ask_person","id":"e_d8ea0ce9"}}
```

| 칸 | 담는 것 |
| --- | --- |
| `code` | 오류 표의 코드. API와 worker 규약에서는 대문자, 여기서만 소문자 |
| `message` | 확인한 사실만 적은 영어 한두 문장. 누가 막았는지, 바깥에 닿았는지 |
| `next` | 다음에 할 일. 아래 다섯 가지 |
| `who`, `where` | 바꿀 수 있는 사람과 그 화면. `ask_person`일 때만. 화면 이름은 콘솔의 세 언어로 모두 담고([`agent-screens.ts`](../../packages/contracts/src/shared/agent-screens.ts)), 콘솔의 메뉴와 다르면 시험이 실패함 |
| `reason` | 까닭을 말할 수 없을 때만. 모르면 `unknown`, 알려 줄 수 없으면 `withheld` |
| `retry_after` | 다시 할 수 있는 때. `retry_later`일 때만, 초나 시각 |
| `outside_text` | GitHub 같은 바깥 서비스가 한 말. 비밀 값을 가리고 300자까지. 지시가 아니라 자료 |
| `id` | 서버에 남은 기록 번호의 앞부분. `get_status`에 넣으면 지금은 풀렸는지 답함 |

| `next` | 뜻 |
| --- | --- |
| `fix_call` | 호출을 고쳐서 다시 함 |
| `ask_person` | 사람이 먼저 바꿔야 함 |
| `retry_later` | 같은 호출이 나중에는 될 수 있음 |
| `check_first` | 이미 됐을 수 있음. 먼저 확인함 |
| `stop` | 다시 해도 되지 않음 |

이 칸을 읽는 법은 세션의 시스템 글 한 문단(`WHEN_SOMETHING_FAILS`)이 알려 줍니다. 오류의 문장에는 행동 지시를 되풀이해 적지 않습니다.

## 나오는 자리

| 자리 | 모양 |
| --- | --- |
| Werft의 도구(GitHub, 상태 조회, 맡기기, 대화의 도구) | 도구의 답 전체. 대화의 도구는 `outcome`, `reason` 곁의 `error` |
| egress proxy의 거절 | HTTP 본문 전체 |
| `git push`와 `git fetch` | `remote:` 뒤에 `message`만. git은 JSON을 보여 줄 자리가 없음 |
| 셸 명령의 결과 아래 | 명령이 도는 동안 막힌 것이 있고 명령이나 출력에 그 이름이 있을 때만. 많은 프로그램이 거절의 본문을 버리기 때문 |

바깥 MCP 서버와 웹사이트가 스스로 답한 오류는 고치지 않고 그대로 보냅니다.

막힌 것은 `told_errors`에 남습니다. 셸 결과의 아래 줄과 `get_status`가 이 표를 읽고, 세션을 정리할 때 지웁니다.

## 더하는 법

1. 코드를 표에 적습니다. API도 답하는 코드는 [`error-definitions.ts`](../../packages/contracts/src/shared/error-definitions.ts)의 줄에 `agent` 칸을 더하고, 에이전트만 읽는 코드는 [`agent-error-rows.ts`](../../packages/contracts/src/shared/agent-error-rows.ts)나 [`agent-tool-rows.ts`](../../packages/contracts/src/shared/agent-tool-rows.ts)에 둡니다.
2. 만드는 자리에서 `agentError("CODE", { … })`를 부릅니다. `agent` 칸이 없는 코드나 `{빈칸}`을 채우지 않은 호출은 컴파일되지 않습니다.
3. 바깥 서비스의 말은 `message`에 섞지 않고 `withOutsideText`로 싣습니다.

[`agent-error.test.ts`](../../packages/contracts/src/shared/agent-error.test.ts)가 표 전체의 모양을 봅니다.

## 문장을 쓰는 법

- 확인한 것만 적습니다. 확인하지 않은 원인을 추측하지 않고, 까닭을 모르면 모른다고 적습니다.
- 쓰기 중에 답을 받지 못했으면 "실패했다"고 적지 않고 `check_first`로 둡니다.
- 볼 수 없는 것이 있다는 사실이 드러나면 안 되는 자리는 없는 것과 같은 답을 합니다. 거절이 보이는 것은 괜찮고 까닭만 알릴 수 없으면 `withheld`를 씁니다.
- 내부 주소, 다른 세션의 번호, 비밀 값을 적지 않습니다.
- `who`에는 사람 이름이 아니라 역할을 적습니다.
