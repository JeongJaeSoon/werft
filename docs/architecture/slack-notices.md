# Slack 안내

Werft가 Slack에 스스로 올리는 글(안내와 카드)을 누가 보고 어떻게 보이는지 정하는 자리다. 에이전트의 말, 질문, 제안은 안내가 아니다.

정본은 [`slack-notice-kinds.ts`](../../packages/contracts/src/domain/slack-notice-kinds.ts)의 `SLACK_NOTICE_KINDS`다. 안내마다 종류 하나와 부호 하나를 적고, 누가 보는지와 모양은 종류가 정한다.

| 종류 | 뜻 | 누가 보나 | 모양 | 그 뒤 |
| --- | --- | --- | --- | --- |
| `turn` | 사람이 누르거나 답해야 일이 이어진다 | 모두 | 보통 글 | 어떻게 정해졌는지로 바뀐다 |
| `going` | Werft가 하고 있거나 기다린다 | 모두 | 작은 회색 | 없어진다 |
| `own` | 한 사람이 방금 한 일의 답이나 거절 | 그 사람만 | 작은 회색 | 없어진다 |
| `log` | 그 밖의 모든 것: 안 됐다, 끝났다, 바뀌었다 | 모두 | 작은 회색 | 남는다 |

DM(`to: "dm"`)은 언제나 보통 글이다. 한 사람에게만 알리는 안내 가운데 일이 안 됐다는 사실은 스레드의 모두도 알아야 하면, 모두에게 보일 한 줄(`everyone`)을 함께 적는다. 그 사람에게 갈 행을 넣는 곳에서 `surfaceEveryoneRow`로 모두의 행도 함께 넣는다. 안내 저장소(`SlackNoticeSink.record`)를 거치면 저절로 들어간다. 개인 계정의 안내는 그 한 줄에 서비스 이름과 연결 상태를 적지 않는다.

Slack의 "나에게만 표시"는 다시 열면 없어지고 알림도 확실하지 않다. 그래서 한 사람의 답을 기다리는 안내(`turnOfOne`)를 새로 더하려면 DM으로도 묻게(`surfaceDmRow`) 한다. DM이 없으면 스레드에 두고 그 사람을 부른다. "나에게만 표시"를 Slack이 거절했을 때 스레드에 대신 올리는 안내(`unseen: "thread"`)는 `authorUnconfirmed` 하나다. 누가 썼는지 확인하지 못해 DM도 닿는다고 볼 수 없기 때문이고, 이름과 작업의 내용은 적지 않는다. 지금 목록은 `slack-notice-kinds.test.ts`가 지킨다.

승인이나 답을 기다리는 일에서 누구를, 어디서, 언제 부를지는 [`approval-reminders.ts`](../../packages/platform/src/sessions/approval-reminders.ts) 한 곳이 정한다. 때와 사람은 `remindersDue`와 `reminderRecipients`, 스레드에서 멘션할지는 `approvalThreadSays`, 채널에 없는 사람에게 닿는 길은 `approvalCallReach`, 비공개 채널에 묶이는 일인지는 `approvalKeptToChannels`다. 멘션할 사람이 채널에 있는지는 글을 올리기 직전에, 비공개 채널의 일로 보내는 DM(`member_of`)은 그 DM을 보내기 직전에 Slack의 채널 명단으로 본다. `member_of` 없는 비공개 채널 일의 DM은 나가지 않는다. 스레드의 글이 올라가지 못하고 끝나면 다음 확인에서 그때 부를 사람에게 DM을 보낸다(`takeApprovalStage`의 `lost`). 긴급 정지로 닫힌 글은 그대로 둔다. 부르는 글(`called`)은 요청이 답을 더 받지 않게 되면 스레드에서는 지워지고 DM에서는 `approvalCallOver`로 바뀐다. 만료나 사람의 일시 정지 뒤에도 답을 받는 동안에는 그대로 남는다(`approvalCallStands`).

에이전트의 답에 딸린 사실(쓰지 못한 도구, 열지 못한 주소, 어디서부터 이어 했는지)은 따로 올리지 않고 답 아래에 작은 회색 줄로 붙인다. 행의 `facts`에 하나씩 적고(`slack-turn-facts.ts`), 채널에서는 부탁한 사람만 볼 자세한 말을 그 사람에게만 따로 보낸다. 서비스 이름처럼 회사 사람만 볼 말은 `for_members`에 적는다. 보내는 때에 회사 사람만 읽는 채널로 확인된 곳에서만 `text` 대신 나간다.

기다린다는 안내는 스레드에 하나다. 진행 메시지가 있는 스레드에서는 그 메시지가 말하고, 없는 스레드에서만 새 글을 올린다. 더 늦어지면 새 글을 올리지 않고 그 글의 말을 바꾸고, 다 기다리면 지운다. 바꾸거나 지우는 행은 kind `progress`이고 `progress_key`에 처음 올린 행의 `dedupe_key`를 적는다. 지우는 행에는 `remove_post`를 더한다. Slack이 잠깐 거절하면 다른 행처럼 다시 한다(`late-starts.ts`, `muted-lines.ts`). 버튼이 있는 글(질문, 허용, 제안, 에이전트가 건 기다리기)은 저장된 상태를 다시 읽어 고치거나 지운다(`slack-card-settle.ts`).

세션이 완전히 비워지면(안 쓰는 세션 정리, 숨긴 대화의 삭제) 아직 올라가 있는 안내마다 [`slackNoticeEmptied`](../../packages/contracts/src/domain/slack-emptied-notice.ts)가 어떻게 할지 정한다. 할 일이 있거나 일이 이어지는 것처럼 보이면 지운다. 끝났다는 안내와 설정이 바뀌었다는 기록은 세션의 내용, 버튼, 링크 없이 남긴다. 남는 말은 원래 안내가 말한 것을 넘지 않는다(회차가 멈췄으면 회차가 멈췄다고만 한다). 안내마다 어떻게 되는지는 `FATES`에 하나씩 적고, 새 안내가 거기에 없으면 컴파일되지 않는다. 맞는 한 줄이 없으면 지운다(`gone`). 행이 지워지거나 비워지기 전에 `bookPostRemovals`가 글의 자리와 넣을 문구만 `slack_post_removals`에 적고, `slack` 역할이 조금씩 지우거나 고친다(`slack-post-removals.ts`). 비우는 일은 Slack의 답을 기다리지 않는다. 지웠거나 글이나 앱이 없으면 그 줄을 지우고, 그 밖의 실패는 점점 뜸하게 30일까지 다시 한다. 스레드의 첫 줄인 루틴 회차의 줄은 회차가 어떻게 끝났는지로 바꾸고, 맡긴 일의 줄은 그대로 둔다. 숨기기만 한 동안에는 아무것도 지우지 않는다.

부호는 글에 적지 않는다. 그릴 때 블록의 맨 앞에 붙고, 알림과 화면 낭독기가 읽는 `text`에는 들어가지 않는다.

| 부호 | 이름 | 뜻 |
| --- | --- | --- |
| 👉 | `your_turn` | 할 일이 있다 |
| ⏳ | `waiting` | 기다린다 |
| ✅ | `done` | 됐다 |
| 🚫 | `not_done` | 안 됐다, 거절했다 |
| 🛑 | `stopped` | 멈췄다 |
| ℹ️ | `note` | 알아 둘 것 |

## 새 안내를 더하는 법

1. 문구를 ko, en, ja로 더한다(`slack-notices.ts`나 그 안내의 파일).
2. `SLACK_NOTICE_KINDS`에 한 줄을 더한다. 종류는 위 표의 위에서부터 처음 맞는 것이다. 문구만 있고 이 줄이 없으면 컴파일되지 않는다. 다른 글의 일부이면 `part`다.
3. 올리는 행에 `tells`로 그 이름을 적는다. `slackNoticeSaid`가 문구와 이름을 함께 돌려준다. 이름이 없으면 `enqueue`가 컴파일되지 않는다.
4. `enqueue`를 거치지 않고 `slack_outbox`에 직접 쓰는 문장은 `surfaceOutboxSaid`로 감싼다. 감싸지 않으면 `tests/slack-write-paths.test.ts`가 실패한다.
