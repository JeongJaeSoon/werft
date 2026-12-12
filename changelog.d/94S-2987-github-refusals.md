### 운영자가 할 일

- **GitHub가 거절해 다시 해도 낫지 않는 경우, 세 곳이 이제 503 `BACKEND_UNAVAILABLE`을 `retryable: false`로, `Retry-After` 없이 낸다**(JeongJaeSoon/werft#3237). 세 곳은 에이전트 지침의 GitHub 머리 읽기, GitHub App 등록, GitHub Packages 토큰 확인이다. API를 직접 부르는 스크립트는 이 응답을 다시 보내지 말고 설정을 고친다. 되돌리면 옛 값(5초 뒤 다시 시도)으로 돌아간다.
  - `details.reason_code`가 원인을 말한다. `github_refused`는 401이거나 rate limit 신호가 없는 403이다. GitHub App의 키와 권한, GitHub의 IP allow list를 본다. `github_api_base`는 404, 리다이렉트, 또는 이 서버가 보낼 수 없는 API 주소다. 설치의 GitHub API 주소와 그 대상에 대한 접근 권한을 본다. GitHub는 권한이 없는 대상에도 404로 답한다.
  - GitHub rate limit은 지금처럼 다시 보낼 수 있다. `Retry-After`는 이제 GitHub가 알린 시각까지이고, GitHub가 시각을 알리지 않으면 5초다. GitHub에 닿지 못했거나 5xx이거나 시간이 지난 경우도 지금처럼 5초 뒤 다시 보낼 수 있다.
  - GitHub Packages 토큰 확인에서 GitHub rate limit의 403은 이제 400 `token_invalid`가 아니라 다시 보낼 수 있는 503이다.
  - 웹 콘솔의 GitHub App 등록 화면과 에이전트 Slack 탭은 `github_refused`와 `github_api_base`에 고칠 곳을 말하는 글을 보인다.
