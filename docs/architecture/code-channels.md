# 코드 채널에서 일의 내용이 나가는 자리

사람이 부탁하면 Slack 스레드에서 하던 일을 Slack 코드 채널로 옮긴다. 스레드에서 보이던 일이 다른 채널로 가므로, 원래 채널에 없는 사람이 내용을 보게 될 수 있다. 이 문서는 내용이 나갈 수 있는 자리를 모두 적고, 자리마다 무엇이 판정하는지 적는다.

새 자리를 만들면 아래 표에 한 줄을 더한다. 표와 코드가 다르면 `tests/code-channel-places.test.ts`가 실패한다.

## 판정 하나

**지금 코드 채널에 있는 사람이 모두 원래 채널에도 있을 때만 내용을 주고받는다.** 아니거나 채널에 누가 있는지 확인하지 못하면 내용이 없는 고정된 줄과 웹 세션 링크만 올린다. 누가 더 있는지는 적지 않는다.

- 원래 채널이 공개면 회사 멤버는 모두 있는 사람으로 센다. 게스트와 다른 조직 사람은 그 채널에 실제로 있을 때만 센다.
- 원래 채널이 비공개면 코드 채널에 올리는 것에도 같은 판정을 하고, 코드 채널도 지금 비공개여야 한다. 공개면 원래 스레드로 가는 것과 PR의 링크에만 한다.
- 보내거나 넣기 직전에 묻는다. 채널에 있는 사람의 명단은 읽은 지 10초까지 지금 것으로 본다.
- 이미 올라간 글은 나중에 들어온 사람에게도 보인다. Slack이 정하는 일이라 Werft가 막지 않고, 사용자 문서에 적는다.

판정은 `CodeChannelStore.allInOrigin`이 하고, 부르는 곳은 `slack-code-channel-gate.ts`다.

## outbox로 나가는 글

`판정함`은 보내기 직전에 위의 판정을 거친다. `가지 않음`은 코드 채널에도, 일이 떠나온 원래 스레드에도 그 세션의 내용으로 가지 않는다. 값의 정본은 `CODE_CHANNEL_OUTBOX_PLACES`다.

<!-- outbox:start -->
| 종류 | 판정 | 무엇이 나가는가 |
| --- | --- | --- |
| `instruction` | 판정함 | 웹이나 API로 시킨 말 |
| `reply` | 판정함 | 답. 끝난 뒤 원래 스레드에 한 번 올리는 결과도 이것이다. 옮겨 달라는 말의 답은 결과가 아니고, 결과가 없으면 옮기기 전에 못 올린 답을 올린다 |
| `input_notice` | 판정함 | 질문과 승인 카드 |
| `failure_notice` | 판정함 | 실패한 까닭과 기다림. Werft의 고정된 줄은 세션을 적지 않은 행이고 내용이 없다. 끝났다는 줄에 PR 링크가 들면 세션을 적어 판정한다 |
| `action_notice` | 판정함 | 없앤 push 승인의 결과. 지금은 만들지 않고, 전에 보낸 줄만 남아 있다 |
| `model_notice` | 판정함 | 모델이나 이미지가 바뀐 안내 |
| `progress` | 판정함 | 진행 글과 그 글을 고친 것 |
| `reaction` | 판정함 | 받은 글에 붙이는 이모지 |
| `handoff_line` | 판정함 | 다른 에이전트에게 맡긴 일의 줄. 이미 올라간 줄은 판정이 틀려지면 고정된 줄로 바꾼다. 아직 올라가지 않은 줄은 올리지 않고, 그 때문에 고정된 줄을 따로 올리지도 않는다 |
| `thread_post` | 판정함 | 자기 계정을 쓴 "나만 보기" 세션이 `post_to_thread`로 올리는 글. 코드 채널로 가는 글을 판정하고, 아니면 고정된 줄 없이 본인에게만 웹 링크로 알린다. 원래 스레드에서 부탁한 것은 거기로 가고, 코드 채널의 내용이 들어 있지 않아 판정하지 않는다 |
| `conversation_reply` | 가지 않음 | 세션이 없는 대화의 답 |
| `notice` | 가지 않음 | 쓴 사람에게만 보이는 거절 |
| `welcome` | 가지 않음 | 홈 채널의 첫 인사 |
| `input_mirror` | 가지 않음 | 세션이 없는 대화에 웹으로 쓴 말 |
| `channel_notice` | 가지 않음 | 에이전트가 채널을 읽는다는 안내. 코드 채널에는 올리지 않는다 |
| `emergency_stop_notice` | 가지 않음 | 급히 멈췄다는 고정된 줄 |
| `approval_dm` | 가지 않음 | 승인할 사람의 DM에 가는 링크 |
| `task_proposal` | 가지 않음 | 작업을 시작하기 전의 제안 |
| `routine_notice` | 가지 않음 | 루틴에 대한 Werft의 줄 |
| `routine_proposal` | 가지 않음 | 루틴 초안 |
| `channel_introduction` | 가지 않음 | 초대받은 채널의 소개 |
| `publish_notice` | 가지 않음 | 에이전트를 공개했다는 카드 |
| `channel_scope_notice` | 가지 않음 | 채널이 공개로 바뀌었다는 줄 |
| `agent_admin_dm` | 가지 않음 | 에이전트 관리자의 DM |
| `listen_change` | 가지 않음 | 듣기 설정을 바꿨다는 줄 |
| `publish_dm` | 가지 않음 | 처음 공개한 사람의 DM |
| `look_around_post` | 가지 않음 | 둘러보기가 낸 제안 목록 |
| `look_around_proposal` | 가지 않음 | 둘러보기의 제안 하나 |
| `budget_notice` | 가지 않음 | 예산 안내 |
| `finish_dm` | 가지 않음 | 끝났다는 줄과 링크. 내용은 없고, 일이 그 스레드를 떠났으면 보내지 않는다 |
| `file_post` | 판정함 | 답 아래에 올리는 파일. 내용을 Slack에 보내기 전에 한 번, 스레드에 올리기 직전에 다시 판정한다 |
<!-- outbox:end -->

## outbox를 거치지 않고 Slack에 쓰는 코드

<!-- direct:start -->
| 파일 | 무엇을 쓰는가 | 무엇이 판정하는가 |
| --- | --- | --- |
| `packages/adapters/chat/slack/src/outbox-delivery.ts` | outbox의 행을 보내는 곳 | 보내기 직전에 위의 판정 |
| `packages/adapters/chat/slack/src/slack-sent-files.ts` | 답에 붙일 파일의 내용. 스레드에는 `file_post` 행이 올리며, 그 전에는 아무에게도 보이지 않는다 | 내용을 보내기 직전에 위의 판정 |
| `packages/adapters/chat/slack/src/slack-card-settle.ts` | 끝난 카드와 안내를 다시 그리거나 없앰 | 그리기 직전에 위의 판정. 아니면 다음 차례에 다시 묻는다 |
| `packages/adapters/chat/slack/src/slack-post-removals.ts` | 비운 세션의 안내를 지우거나, 어떻게 됐는지만 남게 고침 | 이미 올린 글만 다룬다. 넣는 말은 정해 둔 한 줄이고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-interactions.ts` | 누른 카드와 창 | 코드 채널에 관한 카드는 여기서 다시 그리지 않고 `slack-card-settle.ts`에 맡긴다. 창은 누른 사람에게만 보인다 |
| `packages/adapters/chat/slack/src/slack-view-note.ts` | 아래 파일들이 채우는 창의 메모에 서명해 창의 `external_id`에 둠 | 내용은 창을 채우는 파일이 판정한 그대로이다 |
| `packages/adapters/chat/slack/src/slack-session-status.ts` | 스레드의 상태 값 | 값만 나가고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-session-handler.ts` | 방금 받은 글의 상태 값 | 값만 나가고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-sender-name.ts` | 한 사람에게만 보이는 글을 보내는 함수 | 쓰거나 누른 사람에게만 보인다 |
| `packages/adapters/chat/slack/src/slack-owner-card.ts` | 자기 계정으로 하는 일의 카드에서 연 창 | 그 세션의 본인에게만 보인다. 누를 때 누구이고 어느 자리의 세션인지 다시 확인한다 |
| `packages/adapters/chat/slack/src/slack-request-window.ts` | 승인 카드의 [전체 보기]로 연 창 | 누른 사람에게만 보인다. 그 요청에 답할 수 있는 사람인지 카드의 단추와 같이 판정한 뒤에 내용을 보이고, 아니면 까닭만 보인다 |
| `packages/adapters/chat/slack/src/slack-routine-proposal-window.ts` | 루틴 제안 카드의 [보기]로 연 창 | 누른 사람에게만 보인다. 카드의 [시작]과 같이 판정한 뒤에 내용을 보이고, 볼 수 없는 사람에게는 볼 수 없다고만 한다 |
| `packages/adapters/chat/slack/src/slack-app-home.ts` | 앱 홈 화면 | 여는 사람에게만 보인다. 옮긴 일은 콘솔에서 그 세션을 볼 수 있는 사람의 목록에만 나온다 |
| `packages/adapters/chat/slack/src/slack-home-press.ts` | 앱 홈 화면에서 연 창 | 누른 사람에게만 보인다. 누를 때 누구인지 다시 확인하고, 그 사람이 볼 수 있는 일만 보인다 |
| `packages/adapters/chat/slack/src/slack-handoff-line.ts` | 맡긴 일의 줄에서 연 창 | 누른 사람에게만 보인다. 위의 판정을 받는 줄은 그 일의 세션을 볼 수 있는 사람에게만 내용을 보인다 |
| `packages/adapters/chat/slack/src/slack-emoji-ask.ts` | 이모지로 시킨 일의 거절 | 그 사람에게만 보이고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-member-notice.ts` | 자기 계정에 대한 안내 | 그 사람의 DM에 가고 내용이 없다 |
| `apps/control-host/src/slack/conversation-tasks.ts` | 쓴 사람에게 하는 안내 | 그 사람에게만 보인다 |
| `apps/control-host/src/wiring/slack-account-asks.ts` | 자기 계정으로 일을 시작하지 못했다는 안내 | 부탁한 사람에게만 보이고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-close-card.ts` | 본인에게만 보이는 카드를 닫거나 지움 | 누른 사람에게만 보인다 |
| `packages/adapters/chat/slack/src/slack-emoji-pick.ts` | 어느 에이전트인지 되물은 글을 지움 | 누른 사람에게만 보인다 |
| `packages/adapters/chat/slack/src/slack-ask-menu.ts` | 메시지 메뉴로 부탁한 것의 답 | 누른 사람에게만 보이고 내용이 없다 |
| `packages/adapters/chat/slack/src/slack-channel-join.ts` | 공개 채널에 참여 | 글이 나가지 않는다 |
| `packages/adapters/chat/slack/src/slack-code-channel-pass.ts` | 코드 채널을 열고 닫고 PR의 상태를 보임 | 아래 표. 글은 outbox의 행으로 올린다 |
| `apps/control-host/src/wiring/slack-proposal-start.ts` | 제안을 시작하지 못한 까닭 | 누른 사람에게만 보인다 |
<!-- direct:end -->

## 코드 채널에만 있는 Slack 호출

<!-- api:start -->
| 호출 | 무엇이 나가는가 | 무엇이 판정하는가 |
| --- | --- | --- |
| `createCodeChannel` | 채널 이름. 원래 채널이 공개면 일의 제목, 비공개면 "맡긴 일" | 원래 채널이 비공개면 비공개로 만들어 달라고 하고, 연 직후에 비공개인지 확인하고, 아니거나 모르면 닫는다 |
| `renameCodeChannel` | 일의 제목 | 원래 채널이 비공개일 때, 코드 채널이 비공개인 것을 확인한 뒤에만 부른다. Slack이 잠깐 답하지 못하면 두 번까지 다시 하고, 그래도 실패하면 이름 없이 일을 옮긴다 |
| `invite` | 없음 | 원래 채널이 비공개일 때 부탁한 사람만 부른다. 부탁한 사람은 그 채널에 있다 |
| `showPullRequest` | PR의 주소와 상태. 코드 변경은 보내지 않는다 | 원래 채널이 공개든 비공개든 위의 판정. 다른 채널의 글을 읽은 세션이면 답과 같이 그 글을 읽을 수 있는 사람만 있는지도 묻는다. 아니거나 모르면 1분 뒤에 다시 묻는다. PR을 알리는 글도 같다 |
| `archiveCodeChannel` | 없음 | 원래 스레드에 끝을 알린 뒤에 보관한다. Slack이 받았는지 모르는 줄은 그 사실을 알리는 줄까지만 기다리고, 하루가 지나도 알리지 못했으면 알리지 못한 채 보관한다. 그 채널에 있는 맡긴 일의 줄은 보관하기 전에 한 번 더 고치고, 고치지 못해도 보관한다. 대화를 숨긴 동안에는 부르지 않는다. 삭제한 대화의 채널은 삭제가 끝난 뒤에 알리는 글 없이 보관하고, 열 번 해도 안 되면 그대로 두고 영수증 `archive_deleted_code_channel`에 코드만 남긴다 |
<!-- api:end -->

Slack이 새 채널에 옮겨 적는 첫 글(원래 스레드의 글)은 Slack이 정한다. 채널에 처음 있는 사람은 원래 글을 쓴 사람, 부탁한 사람, 앱뿐이다.

## Slack 밖과 들어오는 쪽

| 자리 | 판정 |
| --- | --- |
| 웹의 세션 화면과 목록, 수신함 | 원래 채널이 비공개면 두 채널에 모두 있는 사람만 본다. 아니면 볼 수 없는 세션과 같은 화면이 나온다. 보관한 뒤에도 같다. 그 세션이 다른 에이전트에게 맡긴 세션도 같다 |
| 앱 홈 탭 | 콘솔과 같은 판정으로 옮긴 일을 목록에 넣고, 제목은 코드 채널로 잇는다(`slack-home.ts`). 두 채널의 명단을 탭을 그리기 전에 읽고, 확인하지 못하면 빠진 일이 있다고 적는다(`privateChannelsOf`). 코드 채널은 "연결된 채널"에 넣지 않는다(`codeChannelsOf`) |
| 맡긴 일의 줄과 돌아온 답이 가는 자리 | 처음 부탁한 글이 있던 자리로 간다. 원래 스레드에서 부탁했으면 원래 스레드, 코드 채널에서 부탁했으면 코드 채널이다. 옮기기 전에 올라간 줄은 원래 스레드에 남아 거기서 고쳐지고, 답은 코드 채널로 간다 |
| 자기 계정을 쓸지 묻는 카드와 그 결과가 가는 자리 | 그 부탁의 답이 가는 자리와 같다(`askedInThread`). 옮긴 뒤 원래 스레드에서 부탁했으면 원래 스레드, 그 밖에는 코드 채널이다. 카드와 올리기 전의 글은 부탁한 사람에게만 보인다. 두 자리는 따로 묻고 세션도 따로다. 코드 채널이 닫혔으면 묻지 않는다 |
| 원래 스레드에 `post_to_thread`로 올린 글 | 옮긴 뒤에 올린 것은 옮긴 일에 넣지 않는다(`threadPostsLine`) |
| 코드 채널에서 쓴 글 | 원래 채널이 비공개면 거기에 없는 사람의 글은 세션에 넣지 않는다 |
| 원래 스레드에서 부른 글 | 위의 판정이 맞을 때만 옮긴 일에 넣는다. 멈추라는 말도 같다 |
| 승인, 답하기 단추 | 원래 채널이 비공개면 누르는 때에 두 채널에 모두 있는 사람만 한다. 어느 채널에서 눌렀든, 콘솔의 수신함이든 같다. 원래 채널이 공개면 회사 멤버는 어디에 있든 하고, 게스트와 다른 조직 사람은 할 수 있는 설정이더라도 두 채널에 모두 있을 때만 한다. Slack 계정의 종류를 확인하지 못한 사람은 오너여도 그렇다(`SessionShareStore.codeChannels`). 원래 있던 승인 권한도 함께 본다. 채널에 있는지 확인하지 못하면 카드는 그대로 두고 누른 사람에게만 알린다(`code_channel_only`) |
| 멈추기 단추 | 원래 채널에 있고 멈출 권한이 있으면 원래 스레드에서도, 코드 채널에서도 누를 수 있다 |
| 끝난 코드 채널에서 쓴 글과 이모지 부탁 | 일을 시작하지 않고, 쓰거나 붙인 사람에게만 끝났다고 알린다. 열었다가 쓰지 않은 채널도 같다 |
| Slack에서 채널을 보관하거나 삭제하기 | 누가 했든 일을 멈추고 원래 스레드로 돌린다. 볼 자리가 없는 채로 일이 돌지 않게 하는 예외다. 멈출 수 있는 사람이면 그 사람이 멈춘 것으로 적고, 아니거나 누구인지 모르면 멈춘 사람 없이 "코드 채널이 보관됨"으로 적는다. 영수증 `stop_archived_code_channel`의 `archived_by_slack_user_id`에 보관한 사람이 남는다. 원래 스레드의 줄에는 이름을 적지 않는다 |
| 콘솔에서 공유를 좁힌 세션 | 코드 채널에도 더 올리지 않는다 |
| 코드 채널에서 새로 시작한 작업 | 다른 코드 채널로 옮기지 않는다. 진행 글에 단추를 그리지 않고, 말로 부탁하거나 이미 올라간 단추를 누르면 `codeChannelNested`로 답한다(`linkInCodeChannel`). 옮겨 온 작업을 또 옮겨 달라고 하면 `codeChannelThere`가 먼저다 |
| 숨긴 대화 | 원래 스레드와 코드 채널이 한 대화다. 어느 쪽으로 찾든 원래 스레드로 숨기고, 코드 채널에서 한 말은 어느 스레드의 것이든, 다른 에이전트의 것이든 모두 숨긴다(`hidden-conversations.ts`). 숨기는 동안 만들어진 세션도 어느 자리의 것이든 원래 스레드의 잠금(`lockedThreadHiding`)으로 차례를 정해 함께 숨긴다. 미리 보기와 안내가 세는 것은 숨기고 삭제하는 것과 같다(`topicsWithCodeChannelsAt`). 대화가 어디에서 왔는지는 원래 스레드를 볼 수 있는 사람에게만 보인다(`readPlace`). 숨긴 동안 채널은 열지도, 보관하지도, 알리지도 않는다. 코드 채널에서 부른 사람에게는 채널마다 한 번 `codeChannelHidden`으로 답하고, 원래 채널의 이름과 링크를 적지 않는다 |
| 삭제한 대화 | 코드 채널로 보낸 글의 본문과 거기서 한 말도 함께 지운다. 채널은 그 뒤에 보관한다 |
