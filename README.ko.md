[English](README.md) | **한국어** | [日本語](README.ja.md)

![Werft: 조선소에서 나무 배를 만드는 수달 목수](assets/branding/banners/werft-readme-banner-1200x400.png)

# Werft

Werft는 회사가 AI 에이전트를 만들고 자기 인프라에서 돌리는 셀프 호스팅 플랫폼입니다.

## 할 수 있는 것

- 웹 콘솔에서 에이전트를 만들어 스킬과 MCP 서버를 붙이고, 변경 이력을 남깁니다.
- 도구 권한을 정하고 사람의 승인을 거치게 합니다.
- Slack, 웹 콘솔, HTTP API, TypeScript SDK에서 세션을 시작하고 지켜봅니다.
- 세션마다 격리된 worker에서 Claude Agent SDK로 실행하고, 일시 정지·재개하거나 checkpoint에서 복구합니다.
- GitHub를 연결해 저장소에서 작업하고 pull request를 엽니다.
- Docker Compose로 서버 한 대에, 또는 Helm chart로 Kubernetes에 설치합니다.

provider key와 저장소·object store credential은 worker에 직접 전달하지 않습니다. 다만 살아 있는 attempt는 제한된 egress token으로 허용된 경로를 호출할 수 있습니다.

## 빨리 시작하기

macOS나 Linux에 Docker Engine 28 이상, Docker Compose 2.24.6 이상, `git`, `curl`, `jq`, `uuidgen`이 있어야 하고 3000, 5432, 4566, 3001 포트가 비어 있어야 합니다.

```sh
git clone https://github.com/JeongJaeSoon/werft.git
cd werft
scripts/local.sh up --fake-model
```

첫 실행은 이미지를 빌드하므로 10분쯤 걸릴 수 있습니다. 끝나면 <http://127.0.0.1:3000>을 열고 [데모 계정](docs/quickstart.md#웹-콘솔-데모-계정)으로 로그인합니다. fake 모델은 Anthropic key가 필요 없고 대본대로만 답합니다. `scripts/local.sh down`은 스택과 **모든 데이터**를 지웁니다.

실제 Claude를 쓰거나 API key를 발급하는 방법은 [로컬 시험 서버 실행](https://jeongjaesoon.github.io/werft/ko/run-server/dev-server/)을 보세요.

## 문서

모든 문서는 [문서 사이트](https://jeongjaesoon.github.io/werft/ko/)에 있습니다.

| 하려는 일 | 문서 |
| --- | --- |
| 서버를 설치하고 올린다 | [셀프 호스팅](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/), [업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes/) |
| 게시된 이미지·Helm chart·SDK를 찾는다 | [셀프 호스팅](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/)의 게시 패키지 |
| SDK로 세션을 다룬다 | [SDK 설치부터 첫 세션까지](https://jeongjaesoon.github.io/werft/ko/getting-started/quickstart/), [TypeScript SDK 레퍼런스](https://jeongjaesoon.github.io/werft/ko/sdk/) |
| HTTP API를 부른다 | [API 유즈케이스 가이드](https://jeongjaesoon.github.io/werft/ko/reference/api-guide/) |
| 바뀐 점과 운영자가 할 일을 본다 | [변경 기록](CHANGELOG.md) |

## 기여

코드를 바꾸는 사람이 읽는 저장소 문서입니다. 일부는 시험과 CI가 읽습니다. 전체 색인은 [docs/README.md](docs/README.md)입니다.

| 문서 | 내용 |
| --- | --- |
| [원칙](docs/principles/product.md) | 제품이 무엇을 위한 것인지, [화면과 말투](docs/principles/design.md), [보안](docs/principles/security.md) |
| [Quickstart](docs/quickstart.md) | 로컬 스택을 띄우고 curl로 세션 한 바퀴 |
| [모듈 지도](docs/architecture/modules.md) | 패키지와 도메인 폴더가 어느 모듈에 속하는지 |
| [표 주인](docs/architecture/table-owners.md) | DB 표마다 어느 폴더가 쓰기를 맡는지 |
| [CI check 목록](docs/ci/checks.md) | 필수 check와 그 밖의 gate, 재시도와 흔들리는 시험의 규칙 |

## 라이선스

[PolyForm Small Business License 1.0.0](LICENSE)을 따르는 source-available 저장소입니다. 아래 두 디렉터리만 예외로 [Apache License 2.0](packages/sdk/LICENSE)을 따릅니다.

- `packages/sdk` (npm `@werft-ai/sdk`): Apache-2.0. npm 배포본에는 `packages/client`의 코드와 `packages/contracts`의 타입이 함께 묶이며, 배포본 전체가 Apache-2.0입니다([NOTICE](packages/sdk/NOTICE))
- `examples/`: Apache-2.0([examples/LICENSE](examples/LICENSE))
- 그 밖의 모든 경로(서버, 웹 콘솔, `packages/client`·`packages/contracts`·`packages/ui`를 포함한 나머지 패키지): PolyForm Small Business 1.0.0

`LICENSE`의 "Small Business" 절을 요약하면 다음과 같습니다. 효력은 영문 원문에 따릅니다.

- 회사의 이익을 위한 사용은 그 회사가 직원과 독립 계약자를 합쳐 100명 미만이고 직전 과세연도 총매출이 100만 달러(2019년 기준, 미국 노동통계국 CPI로 물가 보정) 미만이면 허용된 목적입니다. 회사에는 그 회사를 지배하거나, 그 회사가 지배하거나, 같은 지배를 받는 조직이 포함됩니다.
- 그 밖의 사용은 허용된 목적인지 `LICENSE` 원문으로 확인하고, 해당하지 않으면 별도 라이선스를 문의해 주세요.
- 복사본을 다른 사람에게 넘길 때는 라이선스 전문(또는 URL)과 `LICENSE` 첫 줄의 `Required Notice:`를 함께 넘깁니다.

As an additional permission, freee K.K. and organizations it controls may use, copy and modify the software for their own internal business operations regardless of size or revenue; see [LICENSE-FREEE.md](LICENSE-FREEE.md).

평가·상용 라이선스 문의: jaesoon@94soon.dev
