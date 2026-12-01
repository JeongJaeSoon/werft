# push와 PR

`src/push.ts`는 에이전트가 만든 commit을 저장소로 내보내는 흐름을 돈다. 에이전트 key의 세션이 파일 하나를 commit하고(두 Bash 명령은 세션 작업 공간 안의 파일 쓰기와 로컬 git이라 작업 공간 규칙에서 사전 허용된다. 그래도 권한 요청이 오면 승인자 클라이언트의 handler가 정확히 일치할 때만 허락하려 하지만, workspace의 key(개인·에이전트)는 권한 요청에 답하지 못해 403 `FORBIDDEN`으로 샘플이 실패한다. 그때는 웹 콘솔이나 Slack에서 로그인한 사람이 답한다), 에이전트 key가 push를 요청한다. push를 사람이 승인하거나 거부하는 단계는 없다. 에이전트의 push 정책이 허용하면 요청은 만들어지는 즉시 승인되고, push는 worker가 아니라 플랫폼이 몇 초 뒤에 한다. 샘플은 `waitForPushRequest`로 결과를 기다려 push receipt를 읽고, push된 브랜치로 PR을 열고 코멘트를 단다. 공통 준비는 [SDK 샘플](https://jeongjaesoon.github.io/werft/ko/reference/examples/)에 있다.

## key와 실행

| 환경 변수 | 값 |
| --- | --- |
| `WERFT_API_KEY` | 에이전트 key(`sessions:read`, `sessions:write`, `sessions:control`) |
| `WERFT_AGENT_RELEASE_ID` | 그 에이전트 릴리스의 `sha256:…` ID. 필수 |
| `WERFT_APPROVER_API_KEY` | PR을 여는 같은 workspace의 개인 key(`sessions:read`, `sessions:approve`). 권한 요청이 오면 이 key로 답하려 하지만, key의 답은 403 `FORBIDDEN`이다. 생략하면 `WERFT_API_KEY`로 한다. 그 key가 workspace의 key(개인·에이전트)이면 자기가 시작한 세션이라 403 `self_approval`로 거절되므로, 생략은 operator key에서만 동작한다 |

```sh
bun examples/sdk-push/src/push.ts
```

## 실행 결과

로컬 FAKE 스택의 `sample-app`은 스택 안의 fake-git에 GitHub App(`auth.kind: github_app`)으로 등록돼 있다. 그래서 정책이 승인한 push는 `pushed`로 끝나고 PR과 코멘트가 만들어진다. 자격이 없는 저장소의 `failed`(`no_push_credential`)와 push되지 않은 요청의 PR 409 `PUSH_NOT_PUSHED`는 샘플이 예상 결과로 출력하고 종료 코드 0으로 끝난다. 그 밖의 push 실패는 종료 코드 1이다.

```text
session …: created
turn 1: completed
push …: approved, 252d75fc3f29 -> agent/… (checkpoint 0)
push …: pushed, 252d75fc3f29 -> agent/… (checkpoint 0)
push receipt: succeeded, refs/heads/agent/…
push requests: pushed
get …: pushed
comment before a pull request: 409 PULL_REQUEST_MISSING no_pull_request
pull request: { … number: 1, base: "main", created: true … }
comment: { … marker: "sdk-sample", created: true … }
close: receipt succeeded
```

push 자격이 없는 저장소에서는 `push …: failed`, `push receipt: failed, no_push_credential`이 나오고 PR은 409 `PUSH_NOT_PUSHED`다. GitHub forge가 없는 저장소(GitHub가 아닌 호스트, GHES PAT)에 push된 브랜치면 PR은 403 `FORBIDDEN`(`no_forge`)이다. 이 두 경로는 가짜 API 테스트로만 확인했다.

- 에이전트의 push 정책이 그 저장소의 push를 허용하지 않으면 요청은 403 `FORBIDDEN`(`repository_not_allowed`)으로 거절되고 샘플은 종료 코드 1로 끝난다.
- 요청은 세션의 최신 checkpoint와 그 commit을 고정한다. 같은 저장소·대상 브랜치에 열린 요청은 하나다. 그 요청이 끝난 뒤에 새로 요청한다.
- `openPullRequest`·`commentPullRequest`는 API에 Idempotency-Key가 없어 응답을 잃으면 SDK가 다시 보내지 않는다.

`bun test examples/sdk-push`가 가짜 API로 push된 경우(PR과 코멘트), 자격이 없는 경우, 그 밖의 실패(종료 코드 1)를 확인하고, 권한 답과 PR 호출이 승인자 key로 가는지 본다.
