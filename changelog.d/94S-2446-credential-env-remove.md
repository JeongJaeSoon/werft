### 운영자가 할 일

- **egress proxy는 `EGRESS_CREDENTIAL_ALLOWLIST`·`EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`를 읽지 않는다**(JeongJaeSoon/werft#3500). credential route는 API가 grant마다 다는 표시로만 열린다. 모델 연결·저장소·MCP 서버는 등록된 network 칸, object store는 object store 설정, 패키지 레지스트리는 packages route가 정하고, 표시 없는 grant는 거절한다. 콘솔은 이 호스트들을 허용 주소로 받지 않는다. migration은 없다([egress proxy가 credential 목록 둘을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-credential-목록-둘을-버리는-릴리스)).
  - network 칸이 빈 행은 공개 주소로 판단한다. 공개 주소로만 풀리는 https가 아니면 그 행으로는 키를 보내지 않는다.
  - 사설 주소의 연결·저장소·MCP 서버는 이 판까지 api의 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 `host:port`를 두면 api가 시작할 때 network 칸이 빈 행만 한 번 사설로 남긴다. 이미 network 칸이 있는 행은 건드리지 않는다. API로 가져오는 설정 문서의 저장소는 더할 때 git host를 판정해 network 칸을 정하므로 다시 시작할 필요가 없다. loopback이나 설치 자신의 주소면 `400 address_not_allowed`, 이름이 풀리지 않으면 `503`으로 아무것도 더하지 않는다. `bun run settings import`나 `PLATFORM_SETTINGS_DOCUMENT` 시드로 더한 사설 GHES 저장소는 api가 다음에 시작할 때까지 거절된다.
  - object store는 api가 그 주소를 판단한 뒤 열린다. 공개 주소의 `http` object store는 거절한다.
  - 저장소가 하나라도 있으면 그 git host(github.com이면 `github.com:443`)가 credential route host가 된다. 기존 허용 주소에 `github.com:443`(또는 등록된 저장소 host)이 있던 설치는 이 판부터 그 행이 막힌다. 저장소 연결로 연다.
  - 값이 남아 있으면 egress proxy 시작 로그에 `Ignored removed settings`가, api 시작 로그에 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST opens nothing …` 경고가 남는다. 옮긴 뒤 Compose env와 Helm `config.egress.credentialAllowlist`·`config.egress.credentialPrivateAllowlist`에서 두 목록을 함께 지운다. chart는 `credentialPrivateAllowlist`를 api에만 한 판 더 넘긴다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. 옛 api가 표시 없이 준 grant는 이 판의 proxy가 거절하므로, Kubernetes에서는 두 `helm upgrade` 사이에 그 grant가 거절된다.
