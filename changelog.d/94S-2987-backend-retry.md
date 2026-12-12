### 운영자가 할 일

- **`BACKEND_UNAVAILABLE`(503) 가운데 기다리면 풀리는 다섯 경우가 이제 `retryable: true`와 `Retry-After`를 함께 낸다. SDK는 이 응답을 `Retry-After`만큼 기다렸다가 다시 보낸다(기본 `maxRetries` 2번)**(JeongJaeSoon/werft#3233). API를 직접 부르는 스크립트가 `retryable`을 보고 다시 보내면, 이 다섯 경우에도 다시 보낸다. 되돌리면 옛 값(`false`)으로 돌아간다.
  - 웹 콘솔은 이 응답을 다시 보내지 않고 화면에 `BACKEND_UNAVAILABLE` 안내 문구를 보인다. 전에는 웹이 읽기(GET)에서 이 503을 300 ms, 1초, 2초 뒤에 세 번 더 보냈다(예: 에이전트 지침의 GitHub 머리 읽기). 이제는 한 번에 멈춘다.
  - `Retry-After` 5초: 에이전트 지침의 GitHub 머리 읽기 실패, GitHub App을 키로 등록할 때 GitHub에 닿지 못함, GitHub Packages 토큰을 GitHub에 묻지 못함, 연결의 자격 증명을 이 서버가 아직 읽지 못함.
  - `Retry-After` 1초: 워크스페이스 MCP 서버를 부를 때 이 설치의 주소가 아직 정해지지 않음.
  - 설정이 꺼져 있어 기다려도 풀리지 않는 경우(`PLATFORM_SECRET_KEY` 없음, `CONSOLE_ORIGIN` 없음 등)는 지금처럼 `retryable: false`다.
