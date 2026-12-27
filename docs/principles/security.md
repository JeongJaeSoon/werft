# 보안 원칙

동작의 자세한 설명은 공개 문서의 [실행 격리와 보안 경계](../../apps/docs/content/docs/run-server/self-hosting/explanation/isolation.mdx), [바깥 통신](../../apps/docs/content/docs/run-server/self-hosting/explanation/outbound-traffic.mdx), [무엇이 어디에 남는가](../../apps/docs/content/docs/run-server/self-hosting/data-locations.mdx)가 맡습니다. 권한 판정은 [permissions.md](../architecture/permissions.md)가 맡습니다.

## 지키는 것

- 모델 provider key, 저장소와 object store의 자격 증명, 등록한 비밀 값
- 대화와 세션 내용을 볼 수 있는 사람의 범위
- 에이전트가 바깥 어디로 나가는가
- 설치의 호스트와 다른 세션
- 감사 기록과 비용

## 믿는 경계

- **worker 안은 믿지 않습니다.** 엔진, 도구 명령, 저장소의 코드, prompt injection으로 들어온 지시가 모두 여기에 있습니다.
- **control-host, egress proxy, DB, object store는 믿습니다.** worker가 바깥으로 나가는 길은 egress proxy뿐입니다.
- **관리자가 등록한 곳은 연 곳입니다.** 모델 연결, MCP 서버, 허용 주소, 저장소로 보낸 내용은 Werft 밖으로 나갑니다.

## 원칙

- 바깥 통신은 기본이 막힘입니다. 워크스페이스 어드민이 등록하거나 켠 것만 열리고, 막고 싶으면 등록하지 않습니다. 등록하지 않은 공개 주소를 읽기 전용으로 여는 "공개 웹 읽기"도 어드민이 켜야 하며 기본은 꺼짐입니다. 예외는 공개 패키지 받기 하나입니다. 새로 설치한 Werft에서 만든 에이전트는 정해 둔 공개 패키지 저장소에서 받기만 할 수 있고, 어드민이 끌 수 있습니다. 앱이 서비스 이름을 골라 따로 거절하지 않습니다. 다만 cloud metadata 주소와 설치 자신의 주소는 등록해도 열리지 않습니다.
- Werft가 관리하는 key는 worker에 주지 않습니다. egress proxy나 서버가 붙입니다.
- 등록한 비밀 값은 세션에 자리표시 값만 들어갑니다. 진짜 값은 정해 둔 주소로 나가는 요청에만 붙습니다.
- 저장한 비밀 값은 다시 보여 주지 않습니다.
- 명령이 위험한지를 Werft가 코드로 판독하지 않습니다. 도구 허용은 엔진의 권한 설정과 auto mode로 정하고, 거기서 허락하지 않는 호출과 늘 묻도록 정한 도구만 사람에게 묻습니다. Werft가 강제하는 것은 API key scope, egress, 비밀 값, 예산 같은 경계입니다.
- 실행 격리 수준은 권한을 바꾸지 않습니다. 실행 칸을 서버와 얼마나 단단히 떼어 놓을지만 정합니다.
- 권한은 서버가 판정합니다. 화면에서 메뉴를 숨기는 것은 검사가 아닙니다.
- 개인 대화(DM)와 "나만 보기" 세션은 본인만, 비공개 채널의 대화는 지금 그 채널에 있는 사람만 봅니다. 볼 수 없는 대화는 가린 줄로도 목록에 나오지 않습니다.
- API key로는 비공개 채널의 대화를 읽지 못합니다.
- 볼 수 없는 대화를 사유를 남기고 읽는 길은 감사 보기입니다. 프라이머리 오너만 종류, 사유, 근거 번호를 남기고 읽으며, 읽은 일은 감사 기록에 남습니다.
- 어드민은 대화를 숨길 수 있고, 볼 수 없는 대화는 부탁이나 받은 링크로만 내용 없이 숨깁니다. 숨긴 대화는 화면, 검색, API, 에이전트의 맥락에 나오지 않고 데이터는 서버에 남습니다.
- 숨긴 대화를 삭제하는 것은 프라이머리 오너만, 본인 확인을 다시 하고 합니다. 7일 동안 취소할 수 있고 그 뒤에는 되돌릴 수 없습니다. 감사 기록은 Werft가 지우지 않습니다.
- 로그인한 IP 주소와 위치는 저장하지 않습니다.
- Slack 게스트는 당분간 에이전트를 쓸 수 없습니다.

## 막는 위협

- worker 안의 코드가 provider key, 저장소와 object store의 자격 증명 값을 읽는 것
- worker에서 host, LAN, cloud metadata, 다른 worker에 직접 닿는 것
- 어드민이 열지 않은 주소로 나가는 것
- 권한 없는 사람이 세션과 대화를 보거나 조작하는 것

## 막지 않는 위협

- attempt가 살아 있는 동안 worker 안의 코드는 그 attempt의 token으로 허용된 경로(provider, 저장소, 등록한 MCP 서버, 자기 세션의 object)를 부를 수 있습니다.
- 허용된 주소로는 내용이 나갈 수 있습니다. 읽기 전용이어도 요청의 주소와 header에 값을 실을 수 있습니다. 관리자가 LLM 서비스를 열면 그 호출은 Werft의 사용량 집계 밖입니다. `api.github.com`을 열면 GitHub를 끈 에이전트의 호출은 push 정책 밖입니다. GitHub를 켠 에이전트의 세션은 줄이 없어도 App의 읽기 전용 token으로만 부릅니다.
- egress proxy는 요청 본문을 보지 않습니다.
- Kubernetes에서 CNI가 NetworkPolicy를 적용하지 않으면 worker가 proxy를 거치도록 강제하는 것이 없습니다.
- Kubernetes에서는 네트워크 플러그인에 따라 worker가 자기 노드의 주소에 닿을 수 있습니다. 설치 뒤의 격리 확인이 이것을 시험합니다.
- 단일 서버(Compose) 설치의 scheduler는 Docker socket을 쥐고 있어, 뚫리면 호스트 root를 내주는 것과 같습니다.
- 이미 바깥에 한 일(push, Slack 글, MCP 호출)은 되돌리지 않습니다.
