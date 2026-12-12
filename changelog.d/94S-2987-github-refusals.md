### 운영자가 할 일

- **GitHub가 거절해 다시 해도 낫지 않는 경우, 세 곳이 이제 503 `BACKEND_UNAVAILABLE`을 `retryable: false`로, `Retry-After` 없이 낸다**(JeongJaeSoon/werft#3237). 세 곳은 에이전트 지침의 GitHub 머리 읽기, GitHub App 등록, GitHub Packages 토큰 확인이다. API를 직접 부르는 스크립트는 이 응답을 다시 보내지 말고 설정을 고친다. 되돌리면 옛 값(5초 뒤 다시 시도)으로 돌아간다.
  - `details.reason_code`가 원인을 말한다. `github_refused`는 GitHub가 요청을 거절해 다시 해도 낫지 않는 경우다. 401, rate limit 신호가 없는 403, 그 밖의 4xx(3xx와 404는 빼고)가 여기에 든다. GitHub App의 키와 권한, 저장소 상태, GitHub의 IP allow list 등을 본다. `github_api_base`는 404, 리다이렉트, 또는 이 서버가 보낼 수 없는 API 주소다. 설치의 GitHub API 주소와 그 대상에 대한 접근 권한을 본다. GitHub는 권한이 없는 대상에도 404로 답한다.
  - GitHub rate limit은 지금처럼 다시 보낼 수 있다. rate limit으로 읽는 것은 429, primary 한도를 다 쓴 403(`x-ratelimit-remaining: 0`), `retry-after`가 있는 403(secondary 한도)이다. `Retry-After`는 이제 GitHub가 알린 시각(reset과 `retry-after` 가운데 늦은 쪽)까지다. GitHub가 시각을 알리지 않으면, 응답 헤더를 읽는 지침 머리 읽기와 Packages 토큰 확인은 60초를 쓰고, GitHub App 등록에서 시각 없이 온 429는 5초를 쓴다. GitHub에 닿지 못했거나 5xx이거나 시간이 지난 경우도 지금처럼 5초 뒤 다시 보낼 수 있다.
  - GitHub Packages 토큰 확인에서 GitHub rate limit의 403(secondary 한도 포함)은 이제 400 `token_invalid`가 아니라 다시 보낼 수 있는 503이다.
  - 웹 콘솔의 GitHub App 등록 화면과 에이전트 Slack 탭은 `github_refused`와 `github_api_base`에 고칠 곳을 말하는 글을 보인다. `github_refused` 글은 GitHub가 요청을 거절했고(권한, 저장소 상태 등) 다시 해도 낫지 않는다고 말한다.
