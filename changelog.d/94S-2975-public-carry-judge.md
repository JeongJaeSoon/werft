### 보안

- **공개 허용 목록 carry도 콘솔이 거절하는 주소를 옮기지 않고, 이미 저장된 그런 허용 주소는 콘솔에 경고한다.** migrate가 `EGRESS_ALLOWLIST`를 워크스페이스의 허용 주소로 옮길 때, 그 워크스페이스의 콘솔이 받지 않을 항목(모델 연결·저장소 Git 호스트·MCP 서버·패키지 레지스트리의 주소, package download host와 겹치는 것)은 옮기지 않고 로그에 몇 번째 항목인지만 남긴다. 실행 설정 API의 `allowed_address_refusals`와 실행 설정 화면의 패키지 다운로드 주소 칸이, 모든 워크스페이스에 저장된 공개·사설 허용 주소 가운데 지금 콘솔이 `credential_route_host`나 `packages_redirect_host`로 거절할 주소를 까닭과 함께 보인다. 행은 지우지 않는다.

### 운영자가 할 일

- **올린 뒤 실행 설정의 패키지 다운로드 주소 칸에 경고가 보이면, 그 주소를 그 워크스페이스의 허용 주소에서 지운다.** 패키지 다운로드 주소와 겹친 것은 패키지 다운로드 주소 목록에서 빼도 된다. object store의 host는 migrate가 알지 못해 옮겨질 수 있으나, forward 때 credential route로 다시 거절되어 열리지 않고 이 경고에 보인다.
