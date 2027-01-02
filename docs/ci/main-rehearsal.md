# main의 예행

`main-rehearsal.yml`은 릴리스가 commit에 묻는 것을 main에서 미리 모두 돌린다. 릴리스는 이것을 통과한 commit의 이미지와 chart를 그대로 내보내고, 여기서 본 것을 다시 돌리지 않는다([릴리스 내는 법](release-fragments.md#릴리스-내는-법)).

- 한 번에 하나만 돈다. 병합은 예행을 기다리지 않는다. 도는 동안 들어온 push 가운데 가장 새 것이 다음에 돈다.
- 문서만 바꾼 push는 이미지를 만들지 않으므로 예행도 하지 않는다.
- PR에서는 돌지 않는다. DB, 올리기, 복원을 바꾼 PR은 짧은 시험(앞 판의 schema에 저장한 세션과 결과물을 두고 올리기 전 검사, 읽기, migration)으로 먼저 본다.

## 무엇을 보나

| job | 보는 것 |
| --- | --- |
| `images` | 그 commit의 Images push run이 낸 이미지. 그 run이 끝나기를 기다린다 |
| `sources` | 이미지에 든 Debian 꾸러미의 소스가 모두 있다. 하나라도 확인하지 못하면 실패다 |
| `worker-compat` | 앞 판의 worker가 새 서버에서 이어 일하고, 새 worker가 앞 판의 checkpoint를 이어받는다([`worker-compat.yml`](checks.md#필수가-아닌-gate)) |
| `package` | 릴리스가 낼 chart를 만들어 kind에 설치한다. 이미지는 로그인 없이 받아진다 |
| `upgrade` | 세션, 결과물, 저장소, 여러 사람이 있는 앞 판의 설치를 Compose와 Kubernetes에서 각각 문서대로 올리고 되돌린다. 올린 직후와 되돌린 뒤의 첫 메시지까지 본다 |
| `suite` | `ci.yml`의 무거운 묶음. 한 번에 둘만 돈다 |
| `ci`, `rest` | 그 commit의 `ci.yml` push run의 결과. 그 run이 더 새 push에 밀려 취소됐으면 `check`와 `integration`을 직접 돌린다 |
| `passed` | 위의 job이 시험하는 step까지 모두 통과했다. 릴리스는 이 job을 읽는다 |

정본은 workflow와 `.github/scripts/main-rehearsal.sh`의 `wanted`다. 둘이 어긋나면 `tests/main-rehearsal.test.ts`가 실패한다.

## commit 하나를 예행하기

- main에 있는 commit: 그 commit의 `Main rehearsal` push run을 다시 돌린다.
- 그 밖의 commit: 브랜치를 그 commit에 두고 `gh workflow run main-rehearsal.yml --ref <브랜치>`로 연다. 낸 이미지가 없으므로 그 checkout에서 빌드해 본다. 이 run은 릴리스의 근거가 되지 않는다.

## 통과하지 못했을 때

`main-failure.yml`이 이슈 `ci-main-rehearsal-failure`에 commit, 그 commit의 PR, 실패한 job을 적는다. 12시간 동안 답이 없으면(시작하지 않았거나, 멈췄거나, 러너를 기다리면) 같은 이슈로 알린다. 4시간마다 본다.

1. **그날 까닭을 찾는다.** 예행은 commit을 건너뛰므로, 까닭은 마지막으로 통과한 commit 뒤의 어느 PR에나 있을 수 있다. 좁혀야 하면 사이의 commit을 위의 방법으로 예행한다.
2. **까닭이 된 PR을 고치거나 되돌린다.** 그날 고칠 수 없으면 되돌린다. migration처럼 되돌리면 이미 올린 설치가 깨지는 것은 되돌리지 않고 고친다.
3. **다른 PR의 병합은 멈추지 않는다.** 그동안 릴리스는 마지막으로 통과한 commit에서만 낼 수 있다.
4. 까닭이 바깥에 있었으면(러너, registry) 실패한 job만 다시 돌린다. 모두 통과하면 이슈가 닫힌다.

릴리스를 내려는데 통과한 commit이 없으면 릴리스 PR이 열리지 않는다. 검사를 건너뛰고 내는 길은 없다.

## PR의 러너가 모자랄 때

예행이 한 번에 쓰는 자리부터 줄인다. `main-rehearsal.yml`에서 `suite`의 `max-parallel`을 1로 낮춘다. PR의 검사는 줄이지 않는다.
