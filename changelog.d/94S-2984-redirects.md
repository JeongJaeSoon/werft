### 보안

- **egress proxy가 자기 패키지 다운로드 주소 목록을 버린다.**(JeongJaeSoon/werft#3439) 레지스트리 redirect와 Git LFS 객체는 API가 packages·저장소 grant마다 싣는 실행 설정 "패키지 다운로드 주소"로만 따라가고, 목록을 싣지 않은 grant로는 아무 데도 따라가지 않는다. proxy는 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST`를 읽지 않는다.

### 운영자가 할 일

- **egress proxy와 migrate가 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST`를 읽지 않는다.**(JeongJaeSoon/werft#3439) 목록은 콘솔 실행 설정 "패키지 다운로드 주소"(`packages_redirect_hosts`)에 둔다. migration은 없다([egress proxy가 자기 패키지 다운로드 주소 목록을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-자기-패키지-다운로드-주소-목록을-버리는-릴리스)).
  - `v0.6.13`보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않는다. 올린 뒤 콘솔에서 주소를 저장한다. 그때까지 redirect하는 레지스트리와 LFS 객체는 `502`다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. `v0.6.13`보다 앞선 api에 붙은 새 proxy는 아무 데도 따라가지 않는다.
  - 값이 남아 있으면 migrate와 egress proxy 시작 로그에 `Ignored removed settings: EGRESS_PACKAGES_REDIRECT_ALLOWLIST`가 남는다. Compose env와 Helm `config.egress.packagesRedirectAllowlist`에서 지운다.
