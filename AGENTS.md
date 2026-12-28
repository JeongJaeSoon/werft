# 에이전트 안내

일을 시작하기 전에 아래 셋을 읽습니다. 오너에게 묻기 전에 여기서 답을 찾고, 답이 없으면 지어내지 말고 묻습니다.

- [제품 원칙](docs/principles/product.md)
- [화면과 말투 원칙](docs/principles/design.md)
- [보안 원칙](docs/principles/security.md)

나머지 문서는 [docs/README.md](docs/README.md)에서 찾습니다.

- 사용자에게 보이는 변경은 [verify-werft](.claude/skills/verify-werft/SKILL.md)의 확인 등급을 따릅니다.
- ID나 상태 기계를 다루는 코드는 [코드 규칙](docs/architecture/code-rules.md)을 따릅니다.
- push하기 전에 [CI check 목록의 "push 전에"](docs/ci/checks.md#push-전에)를 봅니다.
- PR 본문은 [PR 템플릿](.github/pull_request_template.md)을, 변경 기록은 [changelog.d](changelog.d/README.md)를 따릅니다.
- 업그레이드 문서의 할 일과 worker 규약 예외는 공용 파일을 고치지 않고 [릴리스 조각](docs/ci/release-fragments.md)으로 씁니다.
- 저장소는 공개입니다. 고치지 않은 보안 빈틈, 내부 주소, 개인 정보를 적지 않습니다.
