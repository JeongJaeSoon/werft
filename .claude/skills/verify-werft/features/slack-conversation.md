# Slack 대화: 부르면 답하기(rollout on)

대화 스위치가 `on`인 에이전트는, binding이 `mode:"on"`이고 듣기가 `off`가 아닌 채널에서 열린 작업이 없는 스레드의 멘션과, DM binding이 `mode:"on"`일 때 열린 작업이 없는 DM 스레드의 글에 대화 턴(M2)으로 답한다. 열린 작업의 스레드에 온 멘션과 DM 글은 그 작업의 입력이 된다. 턴이 도는 동안 스레드에 상태 표시(`processing`)를 걸었다 되돌리고(`active`), 턴이 답을 맡는 결정(답하기, 새 작업, 넘기기)을 내리면 받은 글에 👀를 단다. 결정은 넷이다: 답하기, 새 작업 열기(진행 메시지 하나 + 완료 답글 하나), 열린 작업으로 넘기기(새 스레드에는 안내 한 줄), 답하지 않기. 답, 진행 메시지, 작업 보고는 모두 스레드 안에 간다. DM의 맨 위 글은 다르다: 이어지는 대화 하나라서 답은 스레드 없이 DM에 오고, 작업은 그 글의 스레드에서 하며 작업의 결과는 DM에도 함께 보인다. `mode:"on"`·듣기 `free` 채널의 멘션 없는 맨 위 글은 M1 버퍼에 들어가 판단을 받고, `speak`이면 요청자 없는 대화 턴이 그 글의 스레드에서 돈다. 그 턴은 답하거나(`reply`) 답하지 않기(`no_reply`)만 고를 수 있다.

## Sub-features

- P-Z1-1 채널 멘션 → 👀 → 스레드 답
- P-Z1-2 멘션 → 새 작업 → 진행 메시지 하나 → 완료 답글 하나
- P-Z1-3 다른 맨 위 글의 후속 → 원래 작업으로 넘김 + 안내 한 줄
- P-Z1-4 DM 맨 위 글 → DM의 답, DM 작업 보고는 스레드에 달고 DM에도 보임
- P-Z1-5 작업 스레드의 멈춤 단어("멈춰") → 멈춤, 상태 `active`
- P-Z1-6 결정 없는 턴 세 번 → 다시 하기 안내와 실패 문구
- P-Z1-7 듣지 않는 채널(`listen:"off"`)의 멘션 → 하루 한 번 안내
- P-Z1-8 닫힌 작업의 스레드 멘션 → 같은 주제의 새 턴, 새 작업이면 새 link
- P-Z1-9 청하지 않은 답(M1 `speak`)
- P-Z1-10 rollout을 내리면: 기다리던 턴 취소 + 취소된 턴의 스레드마다 안내 한 줄
- P-Z1-AGG 설계상 맨 위 글(welcome, channel_notice) 밖의 thread_ts 없는 글 0, 상태 되돌리기 집계

## How to get to it (user POV)

응답 서버가 있는 설치에서는 새 에이전트가 저절로 부르면 답한다(rollout `on`, receipt `by:"answers_when_called"`). 먼저 제안하기만 첫 초대 하루 뒤에 시작한다. owner가 에이전트 상세의 Slack 화면에서 채널을 켜고(`mode:"on"`), 듣기가 `off`가 아닌 켜진 채널에서 에이전트를 멘션하거나, DM binding이 `off`가 아닐 때 DM에 글을 쓰면 대화 턴이 돈다(DM binding이 없으면 첫 DM이 켜진 binding을 만든다). 턴이 답을 맡으면(답하기, 새 작업, 넘기기) 그 글에 👀가 달리고 같은 스레드에 답이나 안내가 온다. 답하지 않기로 하면 👀도 글도 없다. 듣기 `off` 채널의 멘션에는 하루 한 번 안내만 온다. 열린 작업의 스레드에서는 멘션과 DM 글을 그 작업이 받는다. 채널 스레드의 멘션 없는 답글이 어떻게 되는지는 채널의 듣기와 스레드의 일에 달렸다(`inbound-handling.ts`의 표: 듣기 `off`면 버리고, 열린 작업이면 M1을 거쳐 작업으로, 그 밖에는 M1 또는 버림). 일을 맡기면 스레드에 진행 메시지 하나가 생겨 고쳐지고, 끝나면 완료 답글이 하나 붙는다.

## Driving it with lib.sh

### P-Z1-SETUP — run과 fixture

mock Slack과 대화 런타임 overlay를 더한 별도 run이다. 같은 Bash 호출에서 버리는 master key를 준다.

```sh
# Actor: stack operator.
export PLATFORM_SECRET_KEY=$(openssl rand -hex 32)
scripts/verify/up.sh infra/compose.mock-slack.yml infra/compose.conversation-runtime.yml
```

새 RUN으로 [procedures.md](./procedures.md)의 P-SETUP, P-WEB-LOGIN의 owner 생성·로그인, `ap_store_keys`, P-API-AGENTS의 팀·에이전트·release·활성화, P-SLACK-SETUP의 앱·설치까지 끝낸다. ids.sh에는 `WS`·`AID`를 적는다. 이어서 이벤트 입구를 확인하고 앱 id를 적는다.

```sh
# Actor: owner.
ap_as owner
node "$U" "$RUN" slack-event "$AID" challenge                  # {"challenge":"verify-challenge"} 200
ap_web GET "/v1/agents/$AID/slack/app" | head -1 | jq -r '"APP=" + .slack_app.app_id'   # ids.sh에 적는다
```

새 셸이면 P-A0의 helper(`a0_event`·`a0_mock`·`a0_sql`·`a0_val`·`a0_settle`·`a0_link`)와 아래 함수들을 다시 정의한다.

```sh
# Actor: stack operator. 글의 ts는 1792800000+seq이다(P-A0와 같다).
z1_ts() { printf '%s.000001' "$((1792800000 + $1))"; }
z1_thread() { # <channel> <seq>: 그 스레드의 mock 기록(글, 반응, 상태, 그 채널의 chat.update)
  local ts=$(z1_ts "$2")
  a0_mock /fake/messages | jq -c --arg c "$1" --arg t "$ts" '.messages[]|select(.channelId==$c and (.threadTs==$t or .ts==$t))|{method,threadTs,ts,text:(.text|.[0:90])}'
  a0_mock /fake/reactions | jq -c --arg c "$1" --arg t "$ts" '.reactions[]|select(.channelId==$c and .ts==$t)|{name}'
  a0_mock /fake/statuses | jq -c --arg c "$1" --arg t "$ts" '[.statuses[]|select(.channelId==$c and .threadTs==$t)|.status]'
  a0_mock /fake/updates | jq -c --arg c "$1" '[.updates[]|select(.channelId==$c)|{ts,text:(.text|.[0:60])}]'
}
z1_turns() { # <seq> <channel>: 그 스레드 주제의 대화 턴
  a0_sql "select t.origin, t.state, t.decision, t.decision_reason, left(t.answer_text,30) answer, t.requester_kind, t.task_effect, t.routed_session_id is not null routed, t.slack_status_reset_at is not null status_reset, t.ended_at is not null ended from conversation_turns t join conversation_topics p on p.id=t.topic_id where p.slack_thread_ts='$(z1_ts "$1")' and p.slack_channel_id='$2' order by t.created_at"
}
z1_outbox() { # <seq> <channel>: 그 스레드로 나간 outbox 줄
  a0_sql "select kind, status, thread_ts, progress_key is not null as progress, session_id is not null as has_session, left(body::text,60) body from slack_outbox where channel_id='$2' and (thread_ts='$(z1_ts "$1")' or conversation_turn_id in (select t.id from conversation_turns t join conversation_topics p on p.id=t.topic_id where p.slack_thread_ts='$(z1_ts "$1")')) order by created_at"
}
S=$(( $(date +%s) - 1792800000 + 1200 ))
printf 'S=%s\n' "$S"   # ids.sh에 적는다
a0_link owner U0MOCK
a0_mock /fake/channels "$(jq -nc --arg app "$APP" '{app_id:$app, channels:[
  {name:"z1-main", bot_member:true, user_ids:["U0MOCK"]},
  {name:"z1-speak", bot_member:true, user_ids:["U0MOCK"]},
  {name:"z1-off", bot_member:true, user_ids:["U0MOCK"]}]}')" > "$VERIFY_RUN/z1-channels.json"
```

채널 id는 위 호출이 남긴 파일에서 별도 호출로 하나씩 읽는다(API 호출과 jq를 한 호출에 두지 않는다).

```sh
# Actor: stack operator.
printf 'MAIN=%s\n' "$(jq -r --arg n z1-main '.channels[] | select(.name == $n) | .id' "$VERIFY_RUN/z1-channels.json")"
printf 'SPK=%s\n' "$(jq -r --arg n z1-speak '.channels[] | select(.name == $n) | .id' "$VERIFY_RUN/z1-channels.json")"
printf 'OFFC=%s\n' "$(jq -r --arg n z1-off '.channels[] | select(.name == $n) | .id' "$VERIFY_RUN/z1-channels.json")"
```

`MAIN=…` 줄들을 ids.sh에 적는다.

```sh
# Actor: owner.
ap_as owner
ap_web PUT "/v1/agents/$AID/budget-limit" '{"cost_usd":1000}' | tail -1
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$MAIN\",\"mode\":\"on\",\"home\":true}" | tail -1
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$SPK\",\"mode\":\"on\",\"listen\":\"free\",\"m1_judgments_per_hour\":60}" | tail -1
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$OFFC\",\"mode\":\"on\",\"listen\":\"off\"}" | tail -1
ap_web PUT "/v1/agents/$AID/slack-bindings" '{"channel_id":null,"mode":"on"}' | tail -1     # DM binding
ap_web POST "/v1/agents/$AID/slack/conversation/rollout" '{"rollout":"shadow"}' | head -1
ap_web POST "/v1/agents/$AID/slack/conversation/rollout" '{"rollout":"on"}' | head -1
ap_web PUT "/v1/agents/$AID/slack/proactive" '{"enabled":true}' | head -1
a0_sql "select result->>'before' b, result->>'after' a, result->>'by' by from receipts where operation='set_conversation_rollout' order by created_at"
for i in $(seq 1 30); do [ "$(a0_val "select count(*) from slack_outbox where kind in ('welcome','channel_notice') and status='sent'")" = 3 ] && break; sleep 1; done
a0_sql "select kind, status, channel_id from slack_outbox order by created_at"
```

기대: 에이전트 예산 200(예산이 없으면 스스로 하는 일인 엿들은 글 판단이 돌지 않는다), binding 넷 200(새 binding의 `listen` 기본값은 `free`, `report_mode` null). rollout은 `{"rollout":"shadow",…}` 뒤 `{"rollout":"on",…}`. 이 두 줄은 새 에이전트의 첫 하루를 비우고, 그 뒤 먼저 제안하기를 켜면 `state:"on"`이다. receipt 세 줄: 저절로 오른 `off→on`(`by:"answers_when_called"`), `on→shadow`와 `shadow→on`(`by:"web"`). outbox에 `welcome`(MAIN) 하나와 `channel_notice`(MAIN, SPK) 둘이 `sent`.

대본: M2 턴에는 도구가 실리므로 fake 모델은 글 안의 `GATE-SPEC`을 읽는다. 결정 도구는 `mcp__conversation__reply`·`spawn_task`·`route_to_task`·`no_reply`이고 입력은 `packages/contracts/src/worker-protocol/conversation-runtime.ts`의 `conversationDecisionSchema`다. 작업 세션은 요청한 사람의 글 그대로를 받으므로 같은 `GATE-SPEC`을 다시 읽는다. 작업 쪽 엔진에는 결정 도구가 없어 그 단계는 오류로 돌아오고, 대본의 `final`이 작업의 답이 된다.

### P-Z1-1 — 채널 멘션 → 👀 → 스레드 답

```sh
# Actor: stack operator.
a0_event "$AID" mention "$MAIN" $((S + 1)) "" 'GATE-SPEC {"id":"z1-1","steps":[{"tool":"mcp__conversation__reply","input":{"body":"z1 answer one","reason":"asked directly"}}],"final":"done"}'
a0_settle; sleep 15
z1_turns $((S + 1)) "$MAIN"
z1_outbox $((S + 1)) "$MAIN"
z1_thread "$MAIN" $((S + 1))
```

기대: 턴 한 줄 `m2`·`decided`·`reply`·`asked directly`·answer `z1 answer one`·`user`·`status_reset` t·`ended` t. outbox는 `reaction`과 `conversation_reply` 둘, 둘 다 `sent`, `thread_ts`는 멘션의 ts. mock: `chat.postMessage` 하나(`threadTs` = 멘션 ts, 본문 `z1 answer one` 뒤에 서명 줄), 반응 `eyes` 하나, 상태 `["processing","active"]`.

### P-Z1-2 — 새 작업 → 진행 메시지 하나 → 완료 답글 하나

```sh
# Actor: stack operator. finalDelayMs로 작업이 몇 초 걸리게 해서 진행 메시지의 고침을 본다.
a0_event "$AID" mention "$MAIN" $((S + 2)) "" 'GATE-SPEC {"id":"z1-2","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"z1 task two","done_when":"the script ends","reason":"needs work"}}],"final":"task two done","finalDelayMs":8000}'
a0_settle; sleep 45
z1_turns $((S + 2)) "$MAIN"
a0_sql "select session_id, role, closed_at is not null closed from session_links where thread_id='$(z1_ts $((S + 2)))'"
a0_sql "select t.status, t.terminal_reason from turns t join session_links l on l.session_id=t.session_id where l.thread_id='$(z1_ts $((S + 2)))' order by t.created_at"
z1_outbox $((S + 2)) "$MAIN"
z1_thread "$MAIN" $((S + 2))
```

기대: 턴 `decided`·`spawn_task`·`task_effect` `opened`. 그 스레드에 primary link 하나(작업 세션 id를 ids.sh에 `TASK2=`로 적는다), 작업의 턴 하나 `completed`. outbox: `reaction`, `progress` 줄들(모두 `progress_key` 있음), `reply` 하나(`task two done`). mock: 그 스레드의 `chat.postMessage`는 둘뿐이다(진행 메시지 하나, 완료 답글 하나). 진행 메시지의 나머지는 모두 그 진행 메시지 ts의 `chat.update`다. 고침의 수와 중간 문구는 정하지 않는다: outbox는 지금 상태를 보고 밀린 고침을 합친다. 이 run에서는 `곧 시작해요`로 올라가 `작업하고 있어요` → `다음 요청을 기다리고 있어요` 두 번 고쳐졌다. 상태 기록은 이 run에서 `["processing","active","processing","active"]`였다(대화 턴 한 번, 작업 턴 한 번). 상태를 쓰는 쪽은 지금 상태를 읽고 같은 값은 건너뛰므로 중간 값의 수는 정하지 않는다. 마지막 값 `active`만 기대로 본다.

### P-Z1-3 — 다른 맨 위 글의 후속 → 원래 작업으로 넘김

```sh
# Actor: stack operator. task_id는 P-Z1-2의 작업.
a0_event "$AID" mention "$MAIN" $((S + 3)) "" "GATE-SPEC {\"id\":\"z1-3\",\"steps\":[{\"tool\":\"mcp__conversation__route_to_task\",\"input\":{\"task_id\":\"$TASK2\",\"reason\":\"same work\"}}],\"final\":\"routed\"}"
a0_settle; sleep 40
z1_turns $((S + 3)) "$MAIN"
a0_sql "select thread_id, role, closed_at is not null closed from session_links where session_id='$TASK2' or thread_id='$(z1_ts $((S + 3)))'"
a0_sql "select status from turns where session_id='$TASK2' order by created_at"
a0_sql "select channel_id, thread_ts, session_id='$TASK2' as task2 from task_thread_mirrors"
a0_sql "select body->>'link_url' as link_url from slack_outbox where thread_ts='$(z1_ts $((S + 3)))' and kind='conversation_reply'"   # 원래 스레드(p<S+2의 ts>)의 permalink
a0_mock /fake/messages | jq -r --arg c "$MAIN" --arg t "$(z1_ts $((S + 3)))" '.messages[]|select(.channelId==$c and .threadTs==$t)|.text'
z1_outbox $((S + 3)) "$MAIN"
z1_thread "$MAIN" $((S + 3))
z1_thread "$MAIN" $((S + 2))
```

기대: 새 스레드의 턴 `decided`·`route_to_task`·`task_effect` `routed`·`routed` t. 새 스레드에는 `session_links` 행이 생기지 않는다(link는 P-Z1-2의 스레드 하나). 새 스레드가 원래 작업을 가리키는 것은 `task_thread_mirrors` 한 행이다(그 새 스레드, `task2` t). 작업의 턴이 둘로 늘고 둘 다 `completed`. 새 스레드의 outbox는 `reaction`과 안내 한 줄(`conversation_reply`) 둘이고, mock의 그 스레드 글도 안내 하나(원래 스레드 permalink를 단 넘김 안내, 아래 Gotchas의 언어)뿐이다. `link_url`과 mock 글의 링크는 P-Z1-2 멘션의 ts를 가리킨다(`…/archives/<MAIN>/p<ts에서 점을 뺀 값>`). 작업의 답(`routed`)은 P-Z1-2의 스레드에 붙는다.

### P-Z1-4 — DM

```sh
# Actor: stack operator. D로 시작하는 채널의 plain은 U0MOCK이 bot에게 보낸 DM(channel_type im)이다.
DM=D0Z1DM
a0_event "$AID" plain "$DM" $((S + 4)) "" 'GATE-SPEC {"id":"z1-4a","steps":[{"tool":"mcp__conversation__reply","input":{"body":"z1 dm answer","reason":"asked in dm"}}],"final":"done"}'
a0_event "$AID" plain "$DM" $((S + 5)) "" 'GATE-SPEC {"id":"z1-4b","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"z1 dm task","done_when":"the script ends","reason":"dm work"}}],"final":"dm task done","finalDelayMs":5000}'
a0_settle; sleep 45
a0_sql "select t.state, t.decision, left(t.answer_text,20) answer, t.task_effect, p.floor from conversation_turns t join conversation_topics p on p.id=t.topic_id where t.origin='m2' and p.conversation_kind='dm' order by t.created_at"
a0_sql "select thread_id, channel_id, role, session_id from session_links where channel_id='$DM'"
a0_sql "select sh.scope from session_shares sh join session_links l on l.session_id=sh.session_id where l.channel_id='$DM'"
z1_thread "$DM" $((S + 4)); z1_thread "$DM" $((S + 5))
a0_mock /fake/messages | jq -c --arg c "$DM" '.messages[]|select(.channelId==$c)|{threadTs,broadcast:.options.reply_broadcast,text:(.text|.[0:60])}'
DT=$(a0_val "select session_id from session_links where channel_id='$DM' limit 1")
a0_sql "select count(*) filter (where channel_id<>'$DM' or thread_ts is distinct from '$(z1_ts $((S + 5)))') as elsewhere, count(*) as all_rows from slack_outbox where session_id='$DT'"
```

기대: 두 턴 모두 `floor` t(이어지는 대화)다. 첫 글은 `decided`·`reply`이고 답은 `threadTs` null, 그 글에 ✅ 하나이며 DM 바닥에는 상태를 걸지 않는다. 둘째 글은 `spawn_task`·`opened`이고 👀가 일이 끝나면 ✅로 바뀐다. link 하나(그 글의 스레드), 공유 범위 `private`. 그 작업의 outbox 줄은 모두 DM의 그 스레드이고(`elsewhere` 0), 완료 답글만 `broadcast` `"true"`라서 DM에도 보인다.

### P-Z1-5 — 멈춤 단어

```sh
# Actor: stack operator. 작업이 45초 걸리게 하고, 작업의 턴이 running일 때 그 스레드에 "멈춰"만 보낸다. 120초 안에 running이 안 보이면 블록 전체를 멈춘다.
a0_event "$AID" mention "$MAIN" $((S + 6)) "" 'GATE-SPEC {"id":"z1-5","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"z1 long task","done_when":"the script ends","reason":"long work"}}],"final":"long task done","finalDelayMs":45000}'
a0_settle
T=$(z1_ts $((S + 6))); RUNNING=; TS5=
for i in $(seq 1 120); do
  TS5=$(a0_val "select session_id from session_links where thread_id='$T'")
  [ -n "$TS5" ] && [ "$(a0_val "select count(*) from turns where session_id='$TS5' and status='running'")" = 1 ] && { RUNNING=1; break; }
  sleep 1
done
if [ "$RUNNING" = 1 ]; then
  printf 'TASK5=%s\n' "$TS5"   # ids.sh에 적는다
  a0_event "$AID" reply "$MAIN" $((S + 7)) $((S + 6)) '멈춰'
  a0_settle; sleep 15
  a0_sql "select status, terminal_reason from turns where session_id='$TS5' order by created_at"
  a0_sql "select status, admission_state from sessions where id='$TS5'"
  a0_sql "select operation from receipts where target_ref::text like '%$TS5%' order by created_at"
  z1_outbox $((S + 6)) "$MAIN"
  z1_thread "$MAIN" $((S + 6))
else
  echo "no running task turn in 120s (task=$TS5): stopped here, the stop word was not sent"
fi
```

기대: 대화 턴은 `finalDelayMs` 동안 걸리므로 작업은 멘션 40–50초 뒤에 돈다. 멈춘 뒤 작업의 턴은 하나뿐이고 `interrupted`(`error_during_execution`)다. "멈춰"는 입력이 되지 않는다. 세션은 `idle`·`admission_state` `active`, receipt는 `create_session`·`interrupt`. 스레드에 `failure_notice` 한 줄(멈춤 안내, 아래 Gotchas의 언어)이 오고, 진행 메시지는 `다음 요청을 기다리고 있어요`로 고쳐진다. 상태의 마지막 값은 `active`다. 멈춤 단어 목록은 `packages/platform/src/surface/stop-request.ts`의 `STOP_REQUEST_WORDS`이고, 글 전체가 그 단어 하나일 때만 멈춘다. 봇 멘션을 뺀 뒤 Unicode 정규화(NFKC)와 앞뒤 공백, 끝의 `.`·`!`·`。`, 대소문자는 무시한다.

### P-Z1-6 — 결정 없는 턴 세 번

```sh
# Actor: stack operator. 결정 도구를 부르지 않는 대본.
a0_event "$AID" mention "$MAIN" $((S + 8)) "" 'GATE-SPEC {"id":"z1-6","steps":[],"final":"no decision here"}'
a0_settle; sleep 50
z1_turns $((S + 8)) "$MAIN"
z1_outbox $((S + 8)) "$MAIN"
z1_thread "$MAIN" $((S + 8))
```

기대: 턴 셋, 모두 `no_decision`·`status_reset` t(두 번째는 곧바로, 세 번째는 10초 뒤: `MENTION_TURN_RETRY_DELAYS_MS`). 스레드 글은 둘이다: `지금 답하지 못했어요. 다시 해 볼게요` 한 번, `시도했지만 답하지 못했어요. 잠시 뒤 다시 불러 주세요` 한 번. 답을 맡지 않았으므로 👀는 없다. 상태는 `["processing","active"]` 한 번(스레드 단위).

### P-Z1-7 — 듣지 않는 채널의 하루 한 번 안내

안내는 `mode:"on"`이고 `listen:"off"`인 채널에서, 열린 작업이 없는 스레드의 멘션에만 간다(`packages/platform/src/surface/inbound-handling.ts`의 `drop_with_off_notice`. 열린 작업의 스레드면 멘션은 그 작업으로 간다). `mode:"off"` 채널의 멘션은 `not_received`로 아무 말도 하지 않는다. "하루"는 멘션 글 ts의 UTC 날짜다(once key `…:channelOff:<YYYY-MM-DD>`). 그래서 날짜 경계는 하루를 기다리지 않고, ts가 다음 UTC 날짜인 멘션으로 본다. DB는 고치지 않는다.

```sh
# Actor: stack operator. 보내기 전에 seq를 정한다: 같은 날 둘(A, A+1)과 다음 날 하나(N). 날짜는 jq로 계산한다(BSD·GNU date의 차이를 피한다).
z1_day() { jq -rn --argjson s "$1" '(1792800000 + $s) | todate[0:10]'; }
A=$((S + 20))
[ "$(z1_day $A)" = "$(z1_day $((A + 1)))" ] || A=$((A + 2))   # A와 A+1이 UTC 자정에 걸치면 다음 쌍
N=$((A + 86400))   # A의 바로 다음 UTC 날짜
printf 'same=%s %s next=%s\n' "$(z1_day $A)" "$(z1_day $((A + 1)))" "$(z1_day $N)"
if [ "$(z1_day $A)" = "$(z1_day $((A + 1)))" ] && [ "$(z1_day $N)" != "$(z1_day $A)" ]; then
  a0_event "$AID" mention "$OFFC" $A; a0_settle; sleep 8
  a0_event "$AID" mention "$OFFC" $((A + 1)); a0_settle; sleep 8
  a0_sql "select kind, status, thread_ts, left(body->>'text',60) t, dedupe_key from slack_outbox where channel_id='$OFFC' order by created_at"
  a0_event "$AID" mention "$OFFC" $N; a0_settle; sleep 8
  a0_sql "select kind, status, thread_ts, left(body->>'text',60) t, dedupe_key from slack_outbox where channel_id='$OFFC' order by created_at"
  a0_mock /fake/messages | jq -c --arg c "$OFFC" '.messages[]|select(.channelId==$c)|{method,threadTs,text:(.text|.[0:80])}'
  a0_sql "select count(*) as turns from conversation_turns t join conversation_topics p on p.id=t.topic_id where p.slack_channel_id='$OFFC'"
  ap_compose logs --no-log-prefix slack | grep -F "$OFFC" | grep -F 'not made a turn' | jq -c '{event:.fields.event_id, handling:.fields.handling}'
else
  echo "could not pick the seqs: stopped here"
fi
```

기대: 같은 날 멘션 둘에 안내는 한 줄이다: `failure_notice`·`sent`·첫 멘션의 스레드·`This agent is turned off in this channel`, dedupe_key `thread_notice:<install>:<OFFC>:U0MOCK:channelOff:<day>`. 다음 날짜의 멘션에 한 줄 더(그 멘션의 스레드, key의 날짜만 다름). mock 글도 둘이고 둘 다 `threadTs`가 있다. 턴 0, 로그의 `handling`은 셋 다 `drop_with_off_notice`.

### P-Z1-8 — 닫힌 작업의 스레드 멘션

```sh
# Actor: owner, then stack operator. 닫기는 202이고 비동기다. 그 작업의 link가 closed가 된 것을 본 뒤에만 멘션한다.
ap_as owner
T=$(z1_ts $((S + 2))); CLOSED=
CODE=$(ap_web POST "/v1/sessions/$TASK2/close" "$(ap_web GET "/v1/sessions/$TASK2" | head -1 | jq -c '{expected_revision:.revision}')" | tail -1)
echo "close=$CODE"
if [ "$CODE" != 202 ]; then
  echo "close answered $CODE, not 202: stopped here (the task may still be open)"
else
  for i in $(seq 1 60); do [ "$(a0_val "select count(*) from session_links where session_id='$TASK2' and thread_id='$T' and closed_at is not null")" = 1 ] && { CLOSED=1; break; }; sleep 1; done
fi
if [ "$CLOSED" = 1 ]; then
  a0_event "$AID" mention "$MAIN" $((S + 23)) $((S + 2)) 'GATE-SPEC {"id":"z1-8","steps":[{"tool":"mcp__conversation__reply","input":{"body":"z1 answer after close","reason":"asked again"}}],"final":"done"}'
  a0_settle; sleep 20
  a0_event "$AID" mention "$MAIN" $((S + 24)) $((S + 2)) 'GATE-SPEC {"id":"z1-8b","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"z1 task after close","done_when":"the script ends","reason":"new work"}}],"final":"new task done"}'
  a0_settle; sleep 35
  a0_sql "select session_id, role, closed_at is not null closed, closed_reason, opened_by_ts from session_links where thread_id='$T' order by created_at"
  a0_sql "select count(*) as topics from conversation_topics where slack_thread_ts='$T'"
  z1_turns $((S + 2)) "$MAIN"
  z1_thread "$MAIN" $((S + 2))
elif [ "$CODE" = 202 ]; then
  echo "close was accepted but the task's link was not seen closed in 60s: stopped here; read the close receipt and the session's state before going on"
fi
```

기대: close 202. 닫힌 스레드의 멘션은 닫힌 작업으로 가지 않고 같은 주제(`topics` 1)의 새 대화 턴이 된다: `reply`·`z1 answer after close`가 그 스레드에 붙는다. 같은 스레드에서 `spawn_task`이면 새 primary link가 생긴다: link 둘(옛 link는 `closed` t·`completed`, 새 link는 `opened_by_ts`가 그 멘션의 ts), 새 작업의 진행 메시지와 완료 답글도 그 스레드에 붙는다. 상태 기록에는 닫힐 때의 `closed`가 한 번 끼고, 마지막 값은 `active`다.

### P-Z1-9 — 청하지 않은 답(M1 speak)

M1의 묶음 판단은 `speak`일 때 `reply_to`에 답할 글의 ts를 적어야 한다(`packages/platform/src/conversations/m1-judge.ts`의 `answerSchema`). 빠지면 `quiet`·`invalid_target`으로 기록되고 아무 턴도 생기지 않는다. 한 글에 M1의 `CALL-SPEC`(도구 없는 호출이 읽는다)과 답하는 턴의 `GATE-SPEC`(도구 있는 턴이 읽는다)을 같이 넣는다.

```sh
# Actor: stack operator. listen free인 SPK 채널.
TS9=$(z1_ts $((S + 26)))
TEXT9="z1 speak CALL-SPEC $(jq -nc --arg t "$TS9" '{id:"z1-9", reply:({decision:"speak", reason:"needs_agent", reply_to:$t, summary:"z1 speak post"}|tojson)}') GATE-SPEC {\"id\":\"z1-9b\",\"steps\":[{\"tool\":\"mcp__conversation__reply\",\"input\":{\"body\":\"z1 unasked answer\",\"reason\":\"stepping in\"}}],\"final\":\"done\"}"
a0_event "$AID" plain "$SPK" $((S + 26)) "" "$TEXT9"
a0_settle; sleep 50
a0_sql "select outcome, decision, reason, summary, refs, answer from conversation_judgments where slack_channel_id='$SPK' order by created_at"
z1_turns $((S + 26)) "$SPK"
a0_sql "select call_class, root_kind, requester_user_id is null as no_requester, state from conversation_calls c join conversations v on v.id=c.conversation_id where v.channel_id='$SPK' order by c.created_at"
z1_outbox $((S + 26)) "$SPK"
z1_thread "$SPK" $((S + 26))
```

기대: 판단 `judged`·`speak`·`needs_agent`·`summary` `written`·`refs` = 그 글의 ts·`answer` `replied`. 턴 한 줄 `m2`·`decided`·`reply`·`z1 unasked answer`·`requester_kind` `agent`. 원장은 `m1` 하나와 `m2` 둘(턴의 provider 호출마다), 모두 `root_kind` `none`·요청자 없음·`settled`. outbox는 `conversation_reply` 하나, mock 글도 하나이고 `threadTs` = 그 글의 ts다. 청하지 않은 턴은 👀를 달지 않고 스레드 상태도 걸지 않는다(상태 기록 `[]`).

### P-Z1-10 — rollout을 내리면

```sh
# Actor: stack operator, then owner. 런타임을 멈춘다. 멈춘 런타임의 long poll은 연결이 끊기는 즉시 api에서 끝나 턴을 lease하지 않는다.
ap_compose stop conversation-runtime
a0_event "$AID" mention "$MAIN" $((S + 27)) "" 'GATE-SPEC {"id":"z1-10a","steps":[{"tool":"mcp__conversation__reply","input":{"body":"z1 should not post","reason":"x"}}],"final":"done"}'
a0_event "$AID" mention "$MAIN" $((S + 28)) "" 'GATE-SPEC {"id":"z1-10b","steps":[{"tool":"mcp__conversation__reply","input":{"body":"z1 should not post","reason":"x"}}],"final":"done"}'
a0_settle; sleep 5
a0_sql "select p.slack_thread_ts, t.state, q.state as queue_state from conversation_turns t join conversation_topics p on p.id=t.topic_id left join conversation_turn_queue q on q.turn_id=t.id where p.slack_thread_ts in ('$(z1_ts $((S + 27)))','$(z1_ts $((S + 28)))')"
ap_as owner
ap_web POST "/v1/agents/$AID/slack/conversation/rollout" '{"rollout":"shadow"}' | head -1
sleep 15
a0_sql "select result->>'before' b, result->>'after' a, result->>'reason' reason, result->>'cancelled_turns' cancelled, result->>'buffered_dropped' dropped, result->>'untold_threads' untold from receipts where operation='set_conversation_rollout' and result->>'after'='shadow' order by created_at desc limit 1"
a0_sql "select q.state, q.outcome from conversation_turn_queue q join conversation_turns t on t.id=q.turn_id join conversation_topics p on p.id=t.topic_id where p.slack_thread_ts in ('$(z1_ts $((S + 27)))','$(z1_ts $((S + 28)))')"
z1_turns $((S + 27)) "$MAIN"; z1_turns $((S + 28)) "$MAIN"
a0_sql "select kind, status, thread_ts, split_part(dedupe_key, ':', 1) key_prefix, split_part(dedupe_key, ':', 2) = conversation_turn_id::text key_is_turn, body::text from slack_outbox where thread_ts in ('$(z1_ts $((S + 27)))','$(z1_ts $((S + 28)))') order by thread_ts"
z1_thread "$MAIN" $((S + 27)); z1_thread "$MAIN" $((S + 28))
ap_compose start conversation-runtime
```

기대: 내리기 전 두 턴은 `running`·queue `queued`, 상태 `processing`. 내리면 `{"rollout":"shadow",…}`, receipt `on→shadow`·`reason` `rollout_lowered`·`cancelled_turns` 2·`buffered_dropped` 0·`untold_threads` 0. queue는 둘 다 `ended`·`outcome` `{"reason":"rollout_lowered","outcome":"failed"}`. 두 턴은 `no_decision`·`status_reset` t. 두 스레드에 outbox 줄이 하나씩 있다: `conversation_reply`·`sent`, `dedupe_key`는 `rollout_lowered_notice:<그 턴 id>`, 본문은 `{"text": "이 에이전트가 지금 꺼져 있어 요청을 처리하지 못했습니다.", "locale": "ko"}`. mock에는 스레드마다 같은 `threadTs`의 `chat.postMessage` 한 줄(그 문구 + 서명 줄 `AI 에이전트 · Werft`)이 있고, 👀는 0이다. 상태는 `["processing","active"]`로 되돌아간다. 문구는 요청자의 언어가 아니라 턴 release의 카드 `language`(이 fixture는 `ko`, 없으면 제품 기본값 영어)를 따른다. 같은 스레드에 취소된 턴이 둘이면 줄은 하나다(그 스레드에서 취소된 턴 중 가장 이른 턴이 지닌다). 이미 lease된 턴은 취소되지 않아 줄도 없다. 말할 Slack 앱이 없는 스레드는 줄 없이 `untold_threads`로 센다.

### P-Z1-AGG — 스레드 밖 글과 상태 되돌리기 집계

모든 절차를 돈 뒤 한 번 돌린다.

```sh
# Actor: stack operator.
a0_mock /fake/messages > "$EVIDENCE/z1-messages.json"
jq -c '{all:(.messages|length), ephemeral:([.messages[]|select(.method=="chat.postEphemeral")]|length), no_thread_ts:([.messages[]|select(.threadTs==null)]|length)}' "$EVIDENCE/z1-messages.json"
NOTS=$(jq -r '[.messages[]|select(.threadTs==null)|.ts]|map("'"'"'"+.+"'"'"'")|join(",")' "$EVIDENCE/z1-messages.json")
[ -n "$NOTS" ] && a0_sql "select kind, count(*) from slack_outbox where slack_ts in ($NOTS) group by kind order by kind"
# outbox와 짝이 없는 맨 위 mock 글: 0이어야 한다(전송이 uncertain으로 남아 slack_ts가 없는 줄도 여기 잡힌다)
[ -n "$NOTS" ] && a0_sql "select count(*) as unmatched from unnest(array[$NOTS]) as m(ts) where not exists (select 1 from slack_outbox o where o.slack_ts = m.ts)"
a0_mock /fake/statuses > "$EVIDENCE/z1-statuses.json"
jq -c '.statuses|group_by(.channelId+"/"+.threadTs)|map({last:(.[-1].status)})|{threads:length, last_values:(group_by(.last)|map({last:.[0].last, threads:length}))}' "$EVIDENCE/z1-statuses.json"
a0_sql "select requester_kind, state, count(*) as turns, count(*) filter (where slack_status_reset_at is not null) as reset, count(*) filter (where ended_at is null) as open from conversation_turns group by 1,2 order by 1,2"
```

기대: `threadTs`가 없는 글은 `welcome`과 `channel_notice`뿐이다(종류별 수를 보고한다). 종류별 수의 합이 `no_thread_ts`와 같고 `unmatched`는 0이다. 둘은 설계상 맨 위 글이다: `packages/adapters/chat/slack/src/slack-welcome.ts`와 `slack-channel-notice.ts`가 `threadTs: ""`로 넣는다. 그 밖의 종류(답, 진행 메시지, 작업 보고, 안내)는 0이다. 상태를 받은 스레드마다 마지막 값은 `active`이고 `processing`으로 남은 스레드는 없다. 대화 턴은 모두 `ended`이고 `reset` = `turns`다(청하지 않은 턴도 되돌림 시각은 찍힌다).

## T3. 런타임 강제 종료 뒤 대화 턴 재시도

CI의 `integration (surface …)`에서 PostgreSQL을 사용하는 Slack 멘션 시험을 실행한다. 같은 CI 환경에서 여섯 장면만 볼 때는 아래 명령을 쓴다.

```sh
bun test apps/control-host/src/slack/session-handler.integration.test.ts --test-name-pattern 'T-(C|D2|D3|E|F|G):'
```

각 장면은 가짜 Slack의 멘션을 넣고 실제 런타임 프로세스를 시작한다. 대기 중인 모델 요청이나 결정 요청을 확인한 뒤 `SIGKILL`을 보내고, 끊긴 lease의 끝 시각을 앞당겨 큐의 만료 처리를 실행한다. 같은 입력의 시도 번호, 가짜 모델이 받은 요청, Slack 스레드에 전송된 줄을 확인한다.

| 장면 | 종료 지점 | 확인할 결과 |
| --- | --- | --- |
| T-C | `read_thread` 결과를 받은 다음 모델 요청 | 재시도의 첫 요청에 새로 읽은 스레드가 첨부된다. 재시도의 모델 요청 수가 줄고 안내와 답이 각각 한 번 간다. |
| T-D2 | API가 결정을 저장한 직후 | 첫 결정의 답이 한 번 가고 재시도는 없다. |
| T-D3 | 가짜 모델이 낸 `reply`가 결정 경로에 닿기 전 | 다음 시도가 결정해 답이 한 번 간다. |
| T-E | 첫 시도의 읽기 다음과 두 번째 시도의 모델 요청 중 | 세 번째 시도의 첫 요청에도 다시 읽은 스레드가 첨부되고 답이 한 번 간다. |
| T-F | 첫 시도가 끊긴 뒤 읽었던 Slack 글을 삭제 | 새 시도가 생기지 않고 안내나 답도 가지 않는다. |
| T-G | 새 API에 기능 도입 전 `v0.6.13` 런타임 이미지 연결 | 런타임이 `reads_first`를 요청하지 않는다. 재시도 첫 요청에 첨부가 없고 모델이 도구를 불러 스레드를 읽은 뒤 답한다. |

T-G에서 `v0.6.13`을 고정한다. `v0.6.14`와 `v0.6.15`는 모두 `reads_first`를 알린다. 보고에는 실행 명령과 CI run 링크, 여섯 장면의 결과를 남긴다.

## Gotchas

- `mode:"off"`와 `listen:"off"`는 다르다. `mode:"off"` 채널은 멘션도 받지 않고(`not_received`) 아무 말도 하지 않는다. 하루 한 번 안내는 `mode:"on"`·`listen:"off"`에서 온다.
- M2 턴의 결정은 턴이 끝난 뒤 효과가 난다. `finalDelayMs`는 대화 턴과 작업 둘 다에 걸리므로, P-Z1-5의 작업은 멘션 40–50초 뒤에야 running이 된다. 대화 턴의 상한은 2분이다.
- 작업 닫기(`/close`)는 202다. 닫히는 동안 그 스레드에 멘션하면 `I'm wrapping up the task. Once it's done, I'll reply to this message.` 한 줄이 먼저 오고, 닫힌 뒤 답한다. 닫힌 뒤의 길만 보려면 link의 `closed_at`을 기다린다.
- 진행 메시지는 고침을 합친다. 짧은 작업에서는 중간 고침 하나가 `failed`·`superseded`로 남는다. 실패가 아니다(같은 ts의 다음 고침이 대신 나간다).
- 문구의 언어: 넘김 안내는 요청자의 저장된 언어(`users.locale`), 멈춤 안내는 그 Slack 사람과 이어진 사용자의 언어로 온다. 저장된 언어가 없으면 기본값(영어)이다. 하루 한 번 안내는 사람의 언어를 읽지 않는다. rollout을 내려 취소한 턴의 안내(P-Z1-10)는 카드 `language`를 따른다. 이 run은 owner를 `web-user.mjs`로 만들고 언어를 저장하지 않아서, 넘김(`Continuing in the original thread ↗`), 멈춤(`Stopped the task as you asked. Write in this thread again to carry on.`), 하루 한 번(`This agent is turned off in this channel`), 서명 줄이 영어였고, 다시 하기·실패 문구와 진행 메시지는 한국어였다. 화면에서 언어를 저장한 run이면 넘김·멈춤 안내는 그 언어로 기대한다.
- 런타임은 최대 20초짜리 long poll로 턴을 묻고, 서버는 그 기다림 중에 턴을 lease한다. 런타임이 내려가(SIGTERM이든 SIGKILL이든) 연결이 끊기면 api는 그 poll을 곧바로 끝내고 더는 lease하지 않는다. 멈춘 뒤의 멘션은 `queued`로 남아 다음 런타임이 받는다. 남는 틈은 둘이다: lease를 쓴 뒤 응답이 런타임에 닿기 전의 몇 ms, 그리고 턴을 쥔 채 SIGKILL된 런타임의 lease(약 2.5분 뒤 `lease_expired`).
- mock 기록은 앱 표시 없이 쌓인다. 한 run에 Slack 에이전트를 하나만 둔다.
- 스택을 내리기 전에 scheduler가 띄운 worker 컨테이너를 먼저 내린다. 작업 세션마다 `terminate`를 보내고(세션은 바로 닫힌다. 다시 쓸 세션이 아니므로 admission 조건은 주지 않는다) 컨테이너가 사라질 때까지 기다린다. 이미 닫힌 세션은 409다. 세션의 작업 공간 volume(`werft-ws-<project>-…`)은 compose 밖이라 `down --volumes` 뒤에도 남는다.

```sh
# Actor: owner.
ap_as owner
for s in $(a0_val "select distinct session_id from session_links"); do
  ap_web POST "/v1/sessions/$s/terminate" "$(ap_web GET "/v1/sessions/$s" | head -1 | jq -c '{expected_revision:.revision}')" | tail -1
done
# teardown-lib.sh처럼 installation label로 세고, docker가 실패하면 0으로 읽지 않는다.
for i in $(seq 1 24); do
  W=$(docker ps -aq --filter "label=werft.installation=$COMPOSE_PROJECT_NAME") || { echo "docker ps failed: stop"; break; }
  [ -z "$W" ] && { echo "worker containers: 0"; break; }
  sleep 5
done
[ -n "$W" ] && echo "worker containers seen at the last check: $(printf '%s' "$W" | tr '\n' ' ') (check again before taking the stack down)"
```
