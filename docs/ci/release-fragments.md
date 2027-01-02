# 릴리스 조각

여러 PR이 한 파일의 같은 자리에 줄을 더하면 main을 받을 때마다 충돌한다. 그래서 다음 릴리스에 붙는 글은 PR마다 자기 파일에 쓴다. [릴리스 PR](#릴리스-내는-법)이 모으고 지운다.

| 무엇 | PR이 더하는 것 | 릴리스 PR이 하는 것 |
| --- | --- | --- |
| 변경 기록 | `changelog.d/<티켓>.md` ([쓰는 법](../../changelog.d/README.md)) | `CHANGELOG.md`의 새 절로 모으고 지운다 |
| 업그레이드 문서의 할 일 | `apps/docs/content/upgrade.d/<티켓>/` 폴더 | 두 문서로 모으고 지운다 |
| worker 규약 예외 | `scripts/lib/worker-protocol-accepted/<티켓>.ts` | 직전 릴리스에 이미 든 것을 지운다 |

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

절은 티켓 번호가 큰 것부터 놓이고, 판의 이름으로 된 폴더(`v0.7.0`)는 맨 앞에 놓인다. 할 일이 여럿인 판은 이 폴더에 올리기 전, 올리는 순서, 올린 뒤의 절을 두고 자세한 절로 링크한다. 사이트의 빌드는 두 문서의 `<NextRelease />` 자리에 조각을 넣어 보여 준다. PR과 main의 빌드(`bun run --cwd apps/docs dev`)에서는 다음 판의 할 일이 보인다. 공개 사이트는 릴리스 태그에서 배포되므로 나온 판의 할 일만 보인다. 나오기 전에 읽을 곳은 `main`의 `apps/docs/content/upgrade.d`다.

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

시험은 가장 새 릴리스 태그의 규약과 견준다. 이미 나간 예외 파일은 시험이 읽지 않고, 다음 릴리스 PR이 지운다.

## 릴리스 내는 법

순서는 병합, 확인, 승인이다. 릴리스 PR의 head commit이 후보다. 후보는 [main의 예행](main-rehearsal.md)을 통과한 가장 새 commit 위에 모은 글만 더한 것이고, 태그도 여기에 단다. 이미지는 예행을 통과한 그것을 다시 빌드하지 않고 쓰고, chart는 판 이름만 바꾼다. 승인하면 확인한 것이 그대로 나간다. 그 뒤에 main에 들어온 것은 이 판에 없고 다음 판으로 간다.

`release-pr.yml`이 새 commit이 예행을 통과할 때마다 릴리스 PR(`release/next`) 하나를 다시 맞춘다. 변경 기록, 업그레이드 문서, 다음 번호, 번들 크기가 거기에 있다. 파일은 직접 고치지 않는다. 글이 틀렸으면 조각을 고치는 PR을 병합한다.

1. **병합한다.** PR 본문의 "병합 전 확인"을 표시한다. 번호를 올리려면 "번호"와 "까닭"을 적는다. 둘 다 PR이 다시 맞춰져도 남는다. 그다음 **Enable auto-merge**를 누른다. 그때 검사가 시작되고, 모두 초록이면 병합된다. 검사가 시작되지 않으면 **Approve workflows to run**을 누른다.
2. **확인한다.** 병합한 push의 Images run 요약에 "확인할 후보"가 나온다. 후보의 commit, 이미지 셋의 주소와 digest, chart 파일의 이름과 sha256이다. 이것으로 태그 전 확인 묶음을 돌리고 [데모를 본다](#확인하는-동안의-main과-데모). chart는 아직 registry에 없으므로 그 run의 artifact에서 받는다(`gh run download <run id> -n chart-release`).
3. **적는다.** 병합된 릴리스 PR의 "태그 전 확인"을 채운다.
   - "태그 전 확인 묶음을 통과했다"와 "데모에서 확인했다"를 표시하고, 줄 끝에 확인한 commit을 40자로 적는다.
   - 요약의 이미지와 chart 줄을 그대로 옮긴다.
   - 데모를 볼 수 없을 때만 "데모에서 확인하지 못했다"를 대신 표시하고, 아래 "까닭", "대신 본 것(링크)", "못 본 것"을 각각 같은 줄에 적는다. "대신 본 것"에는 `https://` 링크가 있어야 한다.
4. **승인한다.** 그 run의 **Review deployments**에서 `release`를 승인한다. 태그, 이미지, chart, GitHub Release, 문서 사이트가 차례로 나간다. run을 끝까지 본다.

번호는 조각의 [종류](../../changelog.d/README.md#종류)가 정한다. 첫 숫자는 저절로 오르지 않는다.

후보에 담긴 조각을 main의 다른 PR이 고치면 릴리스 PR에 충돌이 난다. 그 PR이 예행을 통과해 릴리스 PR이 다시 맞춰지면 1번을 다시 한다. 보통 PR도 릴리스 제목을 더하면서 조각을 남기면 `check`가 실패한다.

### 확인하는 동안의 main과 데모

- **main의 병합은 바로 이어진다.** 릴리스 PR이 병합되고 릴리스의 Images run이 시작되면 `release-pr.yml`이 후보의 commit에 `release/candidate-<commit 앞 12자>` 브랜치를 만든다. 그때부터 평소처럼 병합한다. 데모 확인을 기다리는 PR은 없다.
- **데모는 그 후보 브랜치를 따라간다.** 확인하는 동안에는 main을 따라가지 않는다. 그래서 그 뒤에 main에 들어온 것이 확인에 섞이지 않는다.
- **데모 확인이 끝나면 데모를 다시 main으로 돌린다.** 잊어도 드러난다. Release를 공개한 뒤 후보 브랜치가 지워지므로 데모의 갱신이 실패한다.
- 병합을 미루는 때는 [고칠 것이 나왔을 때](#고칠-것이-나왔을-때)뿐이다.

### 승인할 때

- 확인을 맡은 bot은 3번을 모두 채운 뒤에만 승인한다. 확인한 commit이 그 run의 요약에 나온 후보의 commit과 같고, 확인하는 동안 고칠 것이 나오지 않았어야 한다. 하나라도 아니면 승인하지 않는다.
- 승인한 뒤 `release-approve`가 병합된 릴리스 PR의 본문을 읽는다. 표시가 없거나, commit이나 digest가 이 run의 것과 다르거나, 본문을 읽지 못하면 태그를 만들지 않고 멈춘다. 손으로 연 run도 같다.
- `release` 환경에 승인자가 없거나 그 설정을 읽지 못해도 멈춘다. 승인자는 Settings > Environments > release에서 정한다.
- 기다리는 동안 들어온 PR의 조각은 `changelog.d`에 남아 다음 판으로 간다. 다음 릴리스 PR은 이 판이 끝난 뒤에 열린다.
- 승인은 30일까지 기다린다. 그 안에 승인하지 않으면 run이 실패하고 거절한 것과 같아진다.

### 고칠 것이 나왔을 때

그 run에서 `release`를 거절한다. 태그도, 판 이름의 이미지와 chart도, Release도 생기지 않는다. 고친 PR을 조각과 함께 병합하고 그 commit이 예행을 통과하면 릴리스 PR이 같은 번호로 다시 열린다. 조각이 없으면 모을 글이 없어 열리지 않는다. 새 후보는 1번부터 다시 하고, 앞 후보의 확인은 쓰지 않는다. 데모도 새 후보의 브랜치로 옮긴다.

새 후보에는 예행을 통과한 commit까지 그동안 main에 들어온 것이 모두 담긴다. 그래서 **고칠 것이 나온 때부터 새 후보가 병합될 때까지** 아래 PR은 병합을 미룬다. 확인을 다시 할 범위가 커지고, 번호도 바뀔 수 있기 때문이다.

- "맞지 않는 변경"이나 "운영자가 꼭 할 일" 조각이 있는 PR
- migration을 더하는 PR

고칠 것이 없는 동안에는 미루지 않는다.

### 릴리스가 멈췄을 때

태그는 검사와 준비가 모두 끝난 뒤 `release-tag` job이 만든다. GitHub Release는 이미지와 chart가 모두 올라간 뒤 공개된다.

| 멈춘 곳 | 남은 것 | 다시 내는 법 |
| --- | --- | --- |
| `release-approve`가 확인할 것이 남았다고 말할 때 | 태그도 Release도 없다 | 병합된 릴리스 PR의 "태그 전 확인"을 고치고, 그 run의 "Re-run failed jobs"를 누른 뒤 다시 승인한다 |
| `release-gate`나 `release-approve`가 승인자가 없다고 말할 때 | 태그도 Release도 없다 | `release` 환경에 승인자를 넣고 그 run의 "Re-run failed jobs"를 누른다 |
| 그 밖에 `release-tag` 전(실패, 취소, 거절) | 태그도 Release도 없다 | 까닭이 바깥에 있었으면 "Re-run failed jobs"나 `gh workflow run images.yml --ref main`. 어느 쪽이든 같은 후보를 낸다. 고쳐야 하면 고친 PR을 조각과 함께 병합한다. 예행을 통과하면 릴리스 PR이 같은 판을 다시 모으므로 그것을 병합한다 |
| `release-tag`가 `could not create refs/tags/…`와 403으로 멈출 때 | 태그도 Release도 없다 | 후보가 나온 뒤 main의 workflow 파일이 바뀌었고, 후보의 workflow 파일을 그대로 가진 브랜치가 없다. GitHub는 이때 run의 token으로 태그를 만들지 못하게 한다. 실패 글에 적힌 `git push origin <commit>:refs/heads/release/candidate-<commit 앞 12자>`를 자기 계정으로 돌리고 그 run의 "Re-run failed jobs"를 누른다. 보통은 릴리스의 Images run이 시작될 때 `release-pr.yml`이 이 브랜치를 만들고, Release를 공개한 뒤 지우므로 이 일이 생기지 않는다 |
| `release-tag` 뒤 | 태그가 있고, Release는 공개되지 않았거나 붙은 것이 모자란다 | 그 run의 "Re-run failed jobs". 같은 태그와 같은 이미지로 이어서 끝낸다 |
| `pages-release`가 문서 사이트를 올리지 못했다고 말할 때 | 판은 나갔다. 문서 사이트가 앞 판에 머물고, 새 판에는 아직 Latest 표지가 없다 | 그 run의 "Re-run failed jobs". 문서를 다시 올리고, 올라가면 Latest 표지를 붙인다 |
| 다시 돌려도 끝나지 않을 때 | 위와 같다 | 그 판을 버리고 다음 번호로 낸다. 태그는 두고, 공개하지 않은 Release만 지운다. 고친 PR을 병합하면 릴리스 PR이 다음 번호로 열린다. 버린 판의 항목이 저절로 새 판의 절에 함께 들어가고 번호에도 세며, 본문이 그 판의 이름을 말한다 |
| Release를 공개한 바로 뒤, 다시 돌린 run이 "published with a different …"로 멈출 때 | 판은 나갔다. 문서 사이트와 설치 연습만 남았다 | 공개한 파일은 바꾸지 않는다. `gh workflow run pages.yml --ref <태그>`로 문서를 올린다. `--ref main`으로 돌리면 릴리스가 아닌 main의 문서가 나간다. 설치 연습은 `gh workflow run install-rehearsal.yml --ref <태그> -f release_tag=<태그>`로 연다 |

- **잘못 낸 판은 고치지 못한다. 다음 번호로 낸다.** 저장소 규칙이 `v*` 태그를 옮기거나 지우지 못하게 막고, 공개한 Release의 파일도 바꾸지 않는다.
- 릴리스는 사람 계정이 시작한다. 사람이 릴리스 PR을 병합하거나(**Enable auto-merge** 포함) run을 손으로 연 것이어야 한다. App이나 bot이 시작했거나 누가 시작했는지 읽지 못하면 태그 앞에서 멈춘다.
- **`v*` 태그가 모두 릴리스는 아니다.** main의 `CHANGELOG.md`에 있는 판이고, 그 판을 낸 main의 commit이나 릴리스 run이 낸 후보의 commit에 있는 태그만 릴리스로 센다. 후보의 commit은 main의 commit 하나 위에 모은 글만 더한 것이어야 한다(`scripts/lib/release-tags.sh`). 다음 번호, worker 호환 기준, 직전 판에서 올리는 시험, 문서 사이트가 모두 이 기준을 쓴다. 직전 판에서 올리는 시험과 문서 사이트는 GitHub Release가 공개된 판만 센다. 셀 판이 없거나 읽지 못하면 실패한다. 그 밖의 태그는 지나가고, 이름을 릴리스 PR과 run의 경고에 적는다.
- **내려는 번호와 같은 이름의 태그가 다른 commit에 있으면 그 번호로는 내지 못한다.** 릴리스 PR의 "번호"에 더 높은 번호를, "까닭"에 한 줄을 적어 이어 간다. 이미 병합한 번호이면 다음 릴리스 PR이 비어 있는 다음 번호로 올린다. 같은 commit에 있는 태그는 위의 기준으로 셀 수 있으면 막지 않고, 셀 수 없으면 태그를 만들기 전에 멈춘다. `gh workflow run release-pr.yml --ref main`이 더 높은 번호로 릴리스 PR을 연다. 다른 릴리스 run이 만든 태그이면 같은 판을 두 번 내지 않으려고 멈춘다.
- **나간 판의 제목은 `## vX.Y.Z` 그대로 둔다.** 뒤에 글을 붙이거나, 절을 없애거나, 차례를 바꾸는 PR은 `check`가 막는다. main이 그렇게 되면 직전 판을 묻는 검사가 모두 멈춘다. 그 절을 원래 제목과 차례로 되돌리는 PR을 병합한다. 없어진 절의 글은 `git show <태그>:CHANGELOG.md`에 있다. `check`는 릴리스 run이 만든 태그나 공개된 Release가 있는 판의 제목만 되돌리게 하고, 그 PR은 새 판을 내지 않는다. 숨은 판이 여럿이면 한 PR에서 모두 되돌린다. 절 안의 글은 고쳐도 된다.
- 릴리스 PR의 검사가 "main에서 만든 것과 다릅니다"로 실패하면 `gh workflow run release-pr.yml --ref main`으로 다시 맞춘 뒤 검사를 다시 시작한다.
- 손으로 여는 run은 맨 위 `## vX.Y.Z`의 태그와 Release가 둘 다 없고 조각도 남지 않았을 때만 그 판을 낸다. 태그는 있고 공개된 Release가 없으면 이미 나간 것으로 보지 않고 실패하며, 이어 가는 법을 말한다. 그때의 main head가 아니라 병합된 릴리스 PR의 후보를 내고, 거치는 검사는 병합으로 연 릴리스와 같다.
- 릴리스 run이 돌거나 승인을 기다리는 동안에는 릴리스 PR이 새로 열리지 않는다. run이 끝나면(나갔든, 실패했든, 거절했든) 다시 맞춰진다.
- 모은 뒤에만 보이는 문서의 문제는 릴리스 PR 전에 main의 예행이 알린다. 그 run의 `release-docs`가 릴리스 PR과 같은 방법으로 조각을 모아 놓고 문서 시험을 돌린다.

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

내가 더한 예외가 더는 필요 없다고 시험이 말하면(`toContain` 실패) 그 항목을 지운다.
