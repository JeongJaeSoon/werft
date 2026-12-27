# 릴리스 조각

여러 PR이 한 파일의 같은 자리에 줄을 더하면 main을 받을 때마다 충돌한다. 그래서 다음 릴리스에 붙는 글은 PR마다 자기 파일에 쓴다. 릴리스 때 script가 모은다.

| 무엇 | PR이 더하는 것 | 모으거나 지우는 명령 |
| --- | --- | --- |
| 변경 기록 | `changelog.d/<티켓>.md` ([쓰는 법](../../changelog.d/README.md)) | `bun .github/scripts/changelog-release.ts vX.Y.Z` |
| 업그레이드 문서의 할 일 | `apps/docs/content/upgrade.d/<티켓>/` 폴더 | 같은 명령 |
| worker 규약 예외 | `scripts/lib/worker-protocol-accepted/<티켓>.ts` | `bun scripts/worker-protocol-baseline.ts --ref vX.Y.Z` |

## 업그레이드 문서의 할 일

`upgrade-compose`와 `upgrade-kubernetes` 문서를 직접 고치지 않는다. 티켓 이름의 폴더에, 글이 들어갈 문서와 같은 이름의 파일을 둔다.

```text
apps/docs/content/upgrade.d/94S-<번호>/
  upgrade-compose.mdx      upgrade-compose.en.mdx      upgrade-compose.ja.mdx
  upgrade-kubernetes.mdx   upgrade-kubernetes.en.mdx   upgrade-kubernetes.ja.mdx
```

한쪽 문서에만 쓸 것이 있으면 그 문서의 파일만 둔다. 둔 문서에는 세 언어가 모두 있어야 한다.

- 앞머리(frontmatter) 없이 절부터 쓴다. 절의 제목은 `upgrade-compose`에서는 `####`, `upgrade-kubernetes`에서는 `###`이다.
- 영어와 일본어의 제목 끝에는 한국어 제목의 anchor를 붙인다: `#### Release that … [#한국어-제목의-anchor]`.
- 직전 판의 번호는 `vPREVIOUS`로 쓴다. 릴리스 때 `v0.6.21` 같은 번호로 바뀐다. PR이 다음 판으로 미뤄져도 고칠 것이 없다.
- `upgrade-compose`에서 첫 절 앞에 쓴 글은 그 판의 머리말이 된다. "먼저 올릴 판"과 "되돌릴 수 있는 판"처럼 판 전체에 걸리는 것만 쓴다. 두 PR이 같은 글을 쓰면 하나만 남는다.
- 링크는 문서 사이트의 주소로 쓴다. 다른 문서에서 이 절로 거는 링크도 지금 걸 수 있다: `/run-server/self-hosting/upgrade-compose#한국어-제목의-anchor`.

```mdx
**이 판에서 되돌릴 때는 `vPREVIOUS`로만 되돌린다.**

#### 새 표를 만드는 릴리스

`vPREVIOUS`로 되돌릴 수 있다. 새 표는 그대로 남는다.
```

절은 티켓 번호가 큰 것부터 놓인다. 사이트의 빌드는 두 문서의 `<NextRelease />` 자리에 조각을 넣어 보여 준다. PR과 main의 빌드(`bun run --cwd apps/docs dev`)에서는 다음 판의 할 일이 보인다. 공개 사이트는 릴리스 태그에서 배포되므로 나온 판의 할 일만 보인다. 나오기 전에 읽을 곳은 `main`의 `apps/docs/content/upgrade.d`다.

빠진 번역과 틀린 모양은 `tests/upgrade-notes.test.ts`가, 번역의 어긋남과 끊긴 링크는 `tests/docs-*.test.ts`가 막는다.

## worker 규약 예외

`tests/worker-protocol-compat.test.ts`가 실패했는데 그 차이가 직전 판의 worker에 닿을 수 없으면 예외로 적는다. 먼저 expand → contract 순서로 풀 수 있는지 본다.

```ts
import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  conversation-runtime/next-turn response $.turn<0>.new_field: the receiver refuses this key (additionalProperties: false)",
    why: "handed only to a runtime that names it in takes",
    proof: "packages/platform/src/conversations/conversation-turns.test.ts",
  },
] satisfies Accepted[];
```

- `problem`은 시험이 찍은 줄을 앞의 빈칸까지 그대로 옮긴다.
- `the closest one refuses:`로 끝나는 줄은 적지 않는다. 그 아래의 줄을 모두 적으면 함께 풀린다.
- `proof`는 그 차이가 직전 판의 worker에 가지 않는 것을 보이는 시험의 경로다.

기준을 새 태그로 옮기는 명령이 그 판에 들어간 예외 파일을 지운다.

## 릴리스 PR

`changelog-release.ts vX.Y.Z` 한 번이 변경 기록과 업그레이드 문서를 함께 만들고 조각을 지운다. 틀린 조각이 하나라도 있으면 아무것도 바꾸지 않고 실패한다. 만들어진 글은 전처럼 그 PR에서 다듬는다.

문서를 쓰는 도중에 실패했으면 `git checkout -- CHANGELOG.md changelog.d apps/docs/content`로 되돌린 뒤 다시 돌린다. 그냥 다시 돌리면 먼저 써진 문서에 같은 글이 두 번 적힌다. 이 명령은 commit하지 않은 고침도 되돌리므로, 손으로 고친 것은 script를 돌리기 전에 commit해 둔다.

릴리스 PR이 열린 동안 main에서 새 조각이 들어왔으면, 변경 기록의 조각은 [전처럼 손으로 옮기고](../../CHANGELOG.md#쓰는-방식) 같은 명령을 다시 돌린다. 업그레이드 조각이 이미 만든 절에 더해진다. 조각이 남은 채 병합하면 릴리스가 시작되지 않는다.

## 이미 절을 써 둔 브랜치가 옮기는 법

업그레이드 문서나 `scripts/lib/worker-protocol-accepted.ts`를 직접 고친 브랜치는 main을 받을 때 한 번 옮긴다. 공용 파일은 main의 것을 쓰고, 내 글만 조각으로 옮긴다.

1. main을 받기 전에 내가 더한 글을 저장소 밖에 떠 둔다.

   ```sh
   git fetch origin main
   base=$(git merge-base HEAD origin/main)
   git diff "$base" HEAD -- 'apps/docs/content/docs/run-server/self-hosting/upgrade-*.mdx' > /tmp/<티켓>-upgrade.diff
   git diff "$base" HEAD -- scripts/lib/worker-protocol-accepted.ts > /tmp/<티켓>-accepted.diff
   ```

2. main을 받고, 충돌이 나든 나지 않든 공용 파일을 main의 것으로 되돌린다. 충돌 없이 합쳐진 글도 나온 판의 절에 들어갔을 수 있다.

   ```sh
   git merge --no-commit origin/main
   git checkout origin/main -- 'apps/docs/content/docs/run-server/self-hosting/upgrade-*.mdx' scripts/lib/worker-protocol-accepted.ts
   ```

   이 문서들의 다른 자리도 고친 브랜치는 그 고침만 다시 넣는다.

3. 떠 둔 `upgrade.diff`에서 `+` 줄의 절을 `apps/docs/content/upgrade.d/<티켓>/`의 여섯 파일로 옮긴다. `v0.6.20` 같은 직전 판의 번호는 `vPREVIOUS`로 바꾼다. 제목 위에 `<a id="…" />`가 있으면 그대로 두어도 된다. 판의 머리말을 고쳤으면 더한 문장만 첫 절 앞에 쓴다.
4. 떠 둔 `accepted.diff`에서 `+`로 더한 항목을 `scripts/lib/worker-protocol-accepted/<티켓>.ts`로 옮긴다. `the closest one refuses:` 항목은 버린다.
5. 확인하고 commit한다.

   ```sh
   git add -A
   bun test tests/upgrade-notes.test.ts tests/docs-self-hosting-facts.test.ts tests/docs-self-hosting-urls.test.ts tests/worker-protocol-compat.test.ts
   git commit --no-edit
   ```

예외가 더는 필요 없다고 시험이 말하면(`toContain` 실패) 그 항목을 지운다. 기준이 새 태그로 옮겨져 차이가 없어진 것이다.
