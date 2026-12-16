### 보안

- **사설 주소로 풀리는 이름은 콘솔에서 새 허용 주소로 더할 수 없다.**(JeongJaeSoon/werft#3525) 콘솔(허용 요청 승인 포함)은 이름을 풀어, 공개가 아닌 답이 credential route 호스트의 주소이면 `credential_route_host`로, 그 밖의 사설 주소이면 `resolves_to_private`로 거절한다. `acknowledge_private`를 보내도 같다. `acknowledge_private`는 이제 IP 주소에만 쓰인다. 사설 목적지는 IP 주소로 적어 더한다. egress proxy는 credential route 호스트가 NAT64 꼴(`64:ff9b::/96`) 주소로 풀릴 때도 그 IPv4로 풀리는 다른 이름의 연결을 막는다.

### 운영자가 할 일

- **이미 저장된 행과 옛 목록에서 옮긴 사설 이름 행은 그대로 열리고, 실행 설정의 패키지 다운로드 주소 칸에 `resolves_to_private` 경고로 보인다.**(JeongJaeSoon/werft#3525) 행은 지우지 않으므로 되던 연결은 끊기지 않는다. `EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST` 옮기기도 사설 주소로 풀리는 이름을 옮기되 경고에 보이고, credential route 호스트 주소로 풀리는 이름만 옮기지 않는다. 경고에 보이는 이름은 그 IP 주소로 다시 더한 뒤 이름 행을 지우기를 권한다.
