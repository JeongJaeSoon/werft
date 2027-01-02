# @werft-ai/ui

웹 콘솔(I1)·받은편지함(I2)·연결(I3)·기억(I4) 화면이 공유하는 표현 계층이다.

## 경계

이 패키지는 **서버가 준 상태를 그리는 일만 한다**.

- fetch·권한 판정·상태 전이 정책을 넣지 않는다. URL도 만들지 않는다(`href`는 화면이 준다).
- API 계약 패키지를 모른다. 계약 타입을 받는 조각은 `@werft-ai/react/components`에 있다.
- `react`·`react-dom`은 쓰는 쪽 앱의 것을 쓴다(peerDependencies). 두 벌이 되면 hook이 깨진다.
- 런타임 의존성은 shadcn/ui가 쓰는
  `@radix-ui/react-checkbox`·`@radix-ui/react-dialog`·`@radix-ui/react-radio-group`·`@radix-ui/react-slot`·`@radix-ui/react-tabs`·`class-variance-authority`·`clsx`·`tailwind-merge`,
  아이콘 `lucide-react`, 명령과 코드에 색을 나누는 `unbash`·`highlight.js`뿐이다. 런타임에 import하는 패키지는 devDependencies가 아니라 여기에 둔다.
  예외는 `fonts.css`가 `@import`하는 `pretendard`다. 배포물에는 폰트를 싣지 않으므로(아래 "배포 산출물") devDependencies에 둔다.
- Radix는 `src/primitives/` 안에서만 import한다. Dialog 구현이 둘이 되지 않게 하려는 것이다.
- `src/package.test.ts`가 이 경계를 검사한다. 새 의존성을 넣으려면 그 테스트를 먼저 고쳐야 한다.
  control-host 이미지가 싣는 웹 콘솔 번들에 이 패키지의 dependencies가 들어가므로, 새 의존성은 `bun scripts/third-party-notices.ts`로
  `THIRD_PARTY_NOTICES.md`도 다시 만든다.

## shadcn/ui

`src/primitives/`는 shadcn/ui(new-york, Radix 판, Tailwind 4) 항목을 복사해 들인 것이다. 설정은 `components.json`에 있다.
새 항목을 들일 때는 이 디렉터리에서 `bunx shadcn@<버전> add <이름>`으로 받은 뒤, 이 저장소 규칙에 맞게
import를 상대 경로(`../foundations/cn.ts`)로 바꾸고 `src/primitives/index.ts`로 내보낸다.
upstream과 다른 점은 각 파일 머리 주석에 적었다. 공통으로 `dark:` variant를 쓰지 않는다. 다크는 토큰이 바꾸고,
Tailwind의 `dark:`는 수동 전환(`data-theme`)을 보지 못하기 때문이다.

- **색.** shadcn 의미 이름(`primary`·`border`·`ring`…)은 런타임 변수로 두지 않는다. `theme.css`의 Tailwind 키
  (`--color-primary` 등)가 `--werft-*` 토큰을 바로 가리킨다. 그래서 키트는 접두사 없는 `--primary`·`--border`를 선언하지
  않고, 같은 이름을 쓰는 앱(shadcn을 쓰는 앱 등)의 변수와 부딪치지 않는다. shadcn의 `accent`는 hover용 조용한 바탕이고, 우리 브랜드 색은
  `primary`(= `--werft-color-accent`)다. 상태 색처럼 도메인 전용 색은 `--werft-tone-*`을 직접 쓴다.
- **Tailwind 연결.** `src/foundations/theme.css`가 토큰을 유틸리티에 잇는 유일한 곳이다. 색(`bg-primary`·`bg-sidebar`…),
  글자 크기(`text-control`·`text-description`·`text-title` 등), `font-sans`·`font-mono`, `rounded-control|card`, `shadow-pop`이
  여기서 나온다. 쓰는 쪽 CSS는
  `tailwindcss`·`styles.css`·`theme.css` 순으로 import하고 `@source`로 이 패키지의 `src`를 스캔해야 한다
  (`apps/web/src/styles.css`가 예다). Tailwind 없이 쓰면 primitive는 모양 없이 그려진다.
- **cascade layer.** `tokens.css`와 `styles.css`의 규칙은 모두 `@layer werft` 안에 있다. `tokens.css`가
  `@layer theme, base, components, utilities, werft;`로 순서를 정하므로, 이 파일과 Tailwind 중 무엇을 먼저 import하든 `werft-*`
  규칙은 Tailwind 유틸리티를 이기고 쓰는 쪽 앱의 layer 밖 규칙에는 진다. 쓰는 쪽 앱이 이 파일보다 먼저 layer 순서를
  선언하면 그 순서가 이긴다. 그때도 `werft`는 `utilities` 뒤에 두어야 한다. `ConfirmDialog`는 앞의 성질로 shadcn Dialog 위에서 기존 모양과
  reduced-motion 규칙을 유지한다. 그래서 `werft-*` 클래스를 그리는 컴포넌트(`ConfirmDialog`·
  `EmptyState`·`ErrorState`·`Skeleton`, 그리고 `@werft-ai/react/components`의 `StatusLabel`)에 `className`으로 넘긴 유틸리티는
  BEM 규칙과 같은 속성이면 적용되지 않는다. 바꾸려면 쓰는 쪽 앱의 layer 밖 CSS로 덮는다. BEM 클래스는 화면을 옮기면서
  (W11·W17) 지운다.
- **box-sizing.** `styles.css`가 키트 요소(`werft-*` 클래스와 `data-slot`)에만 `border-box`를 건다. Tailwind preflight가 없는
  앱에서도 `Input` 높이가 콘솔과 같다.

## 공개 API

`package.json`의 `exports`가 경계다. 여기 없는 경로(`src/primitives/button.tsx` 같은 파일 경로)는 import하지 않는다.

| 진입점 | 내용 |
|---|---|
| `@werft-ai/ui` | 세 층 전부. 지금 import는 대부분 이것이다 |
| `@werft-ai/ui/primitives` | primitives 층만 |
| `@werft-ai/ui/patterns` | patterns 층만 |
| `@werft-ai/ui/styles.css` | 워크스페이스에서는 소스 그대로 폰트·토큰·`werft-*` 규칙. 배포물에서는 미리 빌드한 CSS(폰트 없음, 전역 `border-color` 포함. 아래 "배포 산출물") |
| `@werft-ai/ui/theme.css` | Tailwind v4가 토큰을 유틸리티로 쓰게 잇는 `@theme inline` |
| `@werft-ai/ui/tokens.css` | `--werft-*` 변수만 |

- 층 index에 없는 이름은 내부다. shadcn 파일이 export해도(`badgeVariants`·`DialogPortal` 등) index에 올리지 않았으면 공개 API가 아니다.
  쓰는 곳이 생기면 그때 index에 올린다.
- `"sideEffects": ["*.css"]`: JS 모듈은 import만으로 하는 일이 없어 번들러가 쓰지 않는 것을 버린다. CSS는 import 자체가 일이라 남긴다.
  모듈 최상위에서 무언가를 등록하는 코드를 넣으면 이 선언이 그 모듈을 버리게 하니 넣지 않는다.
- `./test-support/dom`·`./test-support/html`은 이 저장소의 테스트(`apps/*`·`packages/*`)만 쓰는 도우미다. 공개 API가 아니고,
  배포용 package.json에서는 뺀다.
- 패키지는 아직 `private`다. exports가 `src`를 가리켜 워크스페이스는 빌드 없이 소스를 읽는다.

## 배포 산출물

```bash
bun run --cwd packages/ui build:package   # → packages/ui/dist
npm pack --dry-run ./packages/ui/dist     # tarball에 들어갈 파일
bun scripts/ui-pack-smoke.ts              # 빈 Vite+React 앱에 설치해 렌더 (node·npm·Chrome 필요)
```

`scripts/build-package.ts`가 `dist/`를 처음부터 다시 만든다. 게시는 하지 않는다. 레지스트리 설정이 없고, 게시는 사람이 정한다.

- JS·d.ts: tsdown(unbundle)이 소스 파일마다 `.js`·`.d.ts` 하나씩 만든다. `__fixtures__`·`test-support`·테스트는 빠진다.
- `styles.css`: Tailwind CLI로 미리 빌드한 CSS. 토큰·`werft-*` 규칙·키트가 쓰는 유틸리티가 들어 있어 Tailwind 없는 앱도
  `import "@werft-ai/ui/styles.css"` 한 줄로 그려진다. preflight는 넣지 않는다. 다만 함께 빌드되는 `theme.css`의
  `@layer base` 규칙이 모든 요소(`*`·`::before`·`::after`)의 `border-color`를 `--werft-color-border`로 정한다. 쓰는 쪽 앱의
  전역 스타일 중 이것 하나는 바뀌며, 앱의 layer 밖 CSS는 이 규칙을 이긴다.
  대신 키트가 기대하는 preflight 규칙(box-sizing·border 너비와 모양·margin·padding, 링크·목록·제목·미디어, 폼 요소의
  font·color·배경·radius)을 키트 요소(`werft-*` 클래스와 `[data-slot]`)와 그 안쪽에만 specificity 0으로 건다. 이게 없으면
  브라우저 기본 스타일이 `<button>`에 2px outset 테두리나 회색 배경을, `asChild` 링크에 밑줄을 그린다. 키트 안에 넣은
  앱 마크업도 브라우저 기본 margin·밑줄이 빠지지만, 앱 CSS는 레이어 밖이라 항상 이긴다. 테두리 색은 `theme.css` 기본값을 쓴다.
- `tokens.css`·`theme.css`: 소스 그대로. Tailwind v4 앱은 `styles.css` 뒤에 `theme.css`를 import하면 같은 유틸리티 이름을 쓸 수 있다.
- 폰트는 싣지 않는다. `styles.css`의 `fonts.css` import를 빼고 빌드하므로 `--werft-font-sans`·`--werft-font-mono`는 쓰는 쪽 앱이
  Geist·Pretendard를 로드하지 않으면 시스템 폰트로 떨어진다. `pretendard`도 배포 package.json의 의존성이 아니다.
  `--werft-font-sans`는 `werft-*` 요소에만 걸리고 버튼 같은 컨트롤은 앱 글꼴을 물려받으므로, 앱이 `body`(또는 `:root`)에
  글꼴을 주지 않으면 브라우저 기본 serif로 그려진다. 앱 CSS에 `body { font-family: var(--werft-font-sans); }` 한 줄을 둔다.
- `package.json`: 저장소 것에서 만든다. exports는 `dist` 파일을 가리키고 `./test-support/*`는 뺀다. `react`·`react-dom`은 peer 그대로다.
- `LICENSE`·`LICENSE-FREEE.md`: 저장소 루트 것을 복사한다.

키트 요소에 거는 preflight 대체 규칙은 `src/foundations/scoped-preflight.css` 한 곳에 있다. 빌드가 배포 `styles.css`에 넣는다.
워크스페이스 `styles.css`는 import하지 않는다(콘솔은 Tailwind preflight를 쓴다).

저장소 밖 앱에서는 저장소 루트에서 `bun run --cwd packages/ui build:package`와 `npm pack ./packages/ui/dist`로 만든 tarball을 `npm install`로 설치하고, 앱 진입점에서 `@werft-ai/ui/styles.css`를 한 번 import한다.

### 릴리스 절차

`.github/workflows/ui-release.yml`이 태그 push·수동 실행에서 빌드·smoke·pack을 하고 tarball을 artifact `ui-package`로 남긴다. PR consumer 검사는 ci.yml의 `ui-pack`이 담당한다.
수동 실행은 pack에서 멈춘다. 이것이 dry run이다. 게시(`publish` job)는 `ui-v*` 태그의 **push**이고 그 커밋이
main에 있을 때만 돈다. 지금 이 job이 쓰는 `release` environment는 `ui-v*` 태그를 받지 않아 게시가 거부된다. 처음 게시하기 전에
승인자가 있는 자기 environment를 따로 만든다. 그 job만 `packages: write`를 받고, 인증은 자동 `GITHUB_TOKEN`이다.

아직 게시하지 않는다. 첫 게시 전에 사람이 정할 것:

1. **D-7a 라이선스.** 정했다: PolyForm Small Business 1.0.0. 배포 package.json의 `license`는 저장소 것을 그대로 쓰고, `LICENSE` 사본이 전문과 `Required Notice:` 줄을 싣는다.
2. **D-7b 게시 위치와 토큰.** 스코프 `@werft-ai`는 GitHub 조직 `Werft-ai`의 것이고 저장소는 사용자 소유다. 이 저장소의
   `GITHUB_TOKEN`이 조직 패키지에 쓸 수 있는지 확인하고, 안 되면 저장소를 조직으로 옮기거나 조직 범위 PAT를 등록한다.
   PAT를 쓰면 `publish` job의 `NODE_AUTH_TOKEN` 한 줄만 바꾼다.
3. **게시 승인.** 1·2가 끝난 뒤 소유자가 게시를 승인한다.

그 뒤 한 번 게시하는 순서:

1. `packages/ui/package.json`의 `version`을 올리는 PR을 land한다(`private: true`는 그대로다. 배포용 package.json은 빌드가 만든다).
2. main의 그 커밋에 `ui-vX.Y.Z` 태그를 push한다. 태그 이름과 `version`이 다르면 build job이 실패한다.
3. 오너가 태그 게시를 결정한 경우에만 environment를 새로 만들고 `publish` job이 그것을 쓰게 한다. 필수 승인자를 두고, 받는 곳은 `ui-v*` 태그만으로 한다. tag ruleset으로 태그 생성자를 제한하는 것을 권장한다.
4. 승인자는 이벤트가 `push`인지, 태그가 패키지 버전과 일치하는지 직접 확인한다. 신뢰할 수 있는 checkout에서 `git fetch origin main` 뒤 `git merge-base --is-ancestor <태그의 커밋 SHA> origin/main` 또는 GitHub compare로 main 소속을 독립 확인한다. 태그의 workflow를 고치면 smoke 로그도 임의로 만들 수 있으므로 로그만 승인 근거로 삼지 않는다. 태그 패턴을 허용한 environment는 해당 태그 ref의 workflow를 고친 수동 실행도 통과시킬 수 있으므로 이벤트·ref·커밋을 별도로 확인한다.

`ui-v*` 태그는 `images.yml`을 시작하지 않는다. `tests/ui-release.test.ts`가 이 게이트를 검사한다.

이 게이트는 워크플로 파일 안의 조건이다. 이 저장소의 브랜치는 PR에서 워크플로를 고쳐 job에 `packages: write`를 직접 요청할 수
있으므로(`images.yml`도 같다), 파일만으로는 병합 전 게시를 막지 못한다. 막는 것은 저장소 설정이다. 브랜치를 push할 수 있는
사람(저장소 write 권한)을 좁게 두고 PR은 리뷰 뒤에 병합한다. 첫 게시 뒤에는 패키지 설정의 Manage Actions access를 이 저장소로
한정한다. 모두 사람이 하는 설정이다.

## 토큰

색·간격·타이포·radius·shadow·모션은 `src/foundations/tokens.css` **한 곳**에만 있다. 라이트가 기본이고,
다크는 시스템 설정(`prefers-color-scheme`)과 수동 전환(`:root[data-theme="dark"]`) 양쪽으로 온다.

기준은 [콘솔 기준 시안](https://files.94soon.dev/artifacts/2026-12-25-anstrich-reference/index.html)의 "규칙"이다. 폰에서 창이 열리는 모습은 [폰의 창 시안](https://files.94soon.dev/artifacts/2026-12-27-phone-windows/index.html)을 본다.

| 무엇 | 값 |
|---|---|
| 글자 크기/줄 높이 | 12/16 표지·시각·표 머리글·그래프의 축·경로, 14/20 본문과 설명과 단추와 입력칸, 16/24 부분 제목(굵게), 24/32 페이지 제목과 숫자, 32/40 화면에 하나뿐인 합계. 10(`--werft-text-3xs`)은 사진 없는 얼굴의 글자와 아이콘 모서리의 개수 배지에만. 설명은 크기가 아니라 흐린 색으로 구별한다 |
| 폰(768px 미만)의 글자 | 줄의 이름·본문·입력칸·부분 제목과 화면 제목 16/24, 설명·단추·표지·시각 14/20, 숫자 24/32, 합계 32/40, 아래 메뉴의 이름만 12 |
| 굵기 | 본문 400, 단추와 지금 줄 500, 제목과 숫자 600 |
| 간격 | 4·8·12·16·24·32·64. 탭 사이만 20, 화면의 맨 위만 48. 다른 값은 아래 "세로 리듬과 좌측선"의 예외에만 |
| 모서리 | 키 표시 4, 작은 표지와 구간 6, 컨트롤 8, 행 바탕과 코드 상자 10, 메뉴 12(`rounded-menu`), 카드·창·말풍선 16, 알약 |
| 바탕 | 페이지 `canvas` 하나. 화면과 묶음은 바탕과 틀 없이 위의 선과 간격으로 나눈다. `surface`에 서는 것은 [틀이 있는 것](#틀이-있는-것)뿐이고 다크에서 한 단계 밝다. 회색에는 푸른 기가 없다 |
| 파랑 | 누를 수 있거나 고른 것, 그리고 진행 중인 일의 점에만 |
| 그림자 | 대화 안의 카드와 수신함의 카드 `shadow-card`, 단추와 입력칸 `shadow-control`, 떠 있는 것 `shadow-pop`, 창 끝에 붙은 패널 `shadow-drawer` |

글자 크기와 줄 높이를 화면에 숫자로 적지 않는다. 토큰을 쓰면 폰에서 따로 고치지 않아도 커진다.

Tailwind 4의 `@theme` 블록 대신 `--werft-` 접두사를 붙인 평범한 커스텀 프로퍼티를 쓴다.
`@theme`는 Tailwind 컴파일러를 거쳐야만 살아남는데, 이 패키지는 Tailwind 없이도 렌더돼야 하기 때문이다.
Tailwind에는 `theme.css`가 이어 붙인다(`--color-surface: var(--werft-color-surface)` 식). 접두사가 없으면
`--color-surface: var(--color-surface)`가 되어 순환한다. 접두사는 그것을 막는다.

## 화면 구성 원칙

화면은 정보를 위에서 아래로 한 줄씩 쌓아 만들지 않는다. 값은 위 표를 따른다.

- 같은 대상에 대한 정보는 한 덩어리로 묶는다. 제목·개수·링크·카드를 각각 한 줄씩 쌓지 않는다.
- 개수·상태는 제목 옆 배지로, 대상 이름·기한은 카드 첫 줄 한 줄로 둔다.
- 짧은 항목이 여러 개면 가로로 놓는다(한 줄 메타, 2~3열 그리드, 오른쪽 정렬 버튼). 세로로 나열하는 것은 순서에 의미가 있을 때뿐이다.
- 같은 정보를 한 화면에 두 번 보이지 않는다.
- 버튼·드롭다운·입력칸·분할 단추는 높이가 같다: `--werft-control-height`(PC와 태블릿 32px, 폰 36px). 줄 안의 것은 `--werft-control-height-sm`(28px, 폰 32px)다. `size="sm"` 버튼은 줄(표의 줄, 목록의 `li`, `data-slot`이 `-row`로 끝나는 것) 안에서만 낮고 밖에서는 다른 버튼과 같은 높이로 선다(`styles.css`). 드롭다운과 분할 단추의 `sm`은 줄 안에서만 쓴다. 화면에서 높이를 따로 적지 않는다. 태블릿과 폰에서는 그림보다 넓게 44px까지 눌리고(`TOUCH_CLASS`, 입력칸은 `werft-line-field`), 아이콘 단추 둘이 나란하면 `TOUCH_GAP`으로 띄워 누를 자리가 겹치지 않게 한다. 폰의 글자는 버튼과 드롭다운이 14px, 입력칸이 16px이다(더 작으면 iPhone이 화면을 확대한다).
- 버튼은 내용 폭이다. 폭을 채우는 버튼은 390px 폭 화면의 주 동작에만 쓴다.
- 섹션 사이는 `--werft-space-section`(32px), 같은 섹션 안 블록 사이는 `--werft-space-block`(16px)이다. 한 섹션 안에 블록이 셋을 넘으면 묶을 수 있는지 먼저 본다.
- PR마다 1440px 스크린샷에서 위에서 아래로 나열만 된 곳이 있는지 본다.

예를 들어 제목, "N건" 줄, 대상 ID 줄, 반폭 카드, 표를 차례로 쌓고 같은 대상을 표에 또 보이는 영역은 첫째·둘째·넷째 원칙을 어긴다.
개수는 제목 옆 배지로, ID는 카드 첫 줄로 옮기고, 표에서는 그 대상을 뺀다.

### 칸

모든 화면은 열두 칸을 나눠 쓴다. 한 칸은 84px, 칸 사이는 32px이라 줄이 116px마다 선다. 네 칸은 432px, 여섯은 664px, 여덟은 896px, 열은 1128px, 열둘은 1360px이다. 창이 1200px부터는 들어가는 칸만큼만 쓰고 가운데에 놓인다(1440에서 열 칸, 1920부터 열두 칸). 그보다 좁으면 한 칸이고 여백은 24px, 768px 미만은 16px이다. 값은 `tokens.css`의 `--werft-w-page`, `--werft-w-settings`, `--werft-column-gap`, `--werft-line-side`, `--werft-line-read`에만 있다. `tests/web-e2e/frame.web.ts`가 1440, 1920, 2560에서 잰다.

| 화면 | 열두 칸 | 열 칸 | 1200 미만 |
|---|---|---|---|
| 대화, 세션, 에이전트 개요 | 8 + 4 | 7 + 3 | 오른쪽 칸은 버튼으로 연다 |
| 수신함 | 6 + 6 | 5 + 5 | 눌러서 연다 |
| 기억 | 2 + 6 + 4 | 2 + 6 + 2 | 정보 칸부터 접힌다 |
| 세션, 에이전트, 대화 기록의 목록 | 12 | 10 | 전체 |
| 사용량, 성과 | 숫자 3씩, 그림 6 + 6 | 5 + 5 | 전체 |
| 설정, 내 계정, 순서대로 하는 화면 | 가운데 8 | 가운데 8 | 전체 |

- 오른쪽 칸은 왼쪽 선 하나로 나뉜다. 선은 칸의 줄보다 24px 왼쪽에 서고, 글이 칸의 줄에서 시작한다.
- 숫자 카드처럼 같은 것을 견주는 줄은 폭을 고르게 나눈다. 아래에 오른쪽 칸이 있으면 마지막 카드를 그 줄에 맞춘다.
- 표의 열은 칸의 줄을 따르지 않는다. 내용의 길이가 정한다.
- 이름과 값이 있는 줄은, 바꾸는 단추가 있으면 값이 단추 바로 앞에, 읽기만 하면 이름 옆의 정한 자리에 선다.
- 폰에서는 모든 것이 왼쪽 16px에서 시작하고, 목록과 오른쪽 칸은 단추로 연다. 글 아래로 내려간 단추는 오른쪽 끝에 선다.

### 틀이 있는 것

화면과 묶음을 감싸는 테두리와 그림자는 없다. 묶음은 위의 선 하나와 간격으로 나눈다. 틀이 있는 것은 글 쓰는 칸과 승인, 입력칸과 버튼, 코드와 복사하는 값, 창과 그 위에 뜨는 것, 대화 안의 카드(`Card`의 `framed`), 색이 있는 안내, 수신함의 카드뿐이다.

### 묶음의 이름

줄을 묶는 이름은 `RowGroup` 하나다(사이드바는 같은 값을 쓰는 `AppNavGroup`). 위의 줄에서 이름의 글까지 24px, 이름에서 첫 줄까지 8px이고 선은 없다. 글자는 12/16 굵은 흐린 색, 폰에서는 14/20이다. 개수는 목록에서만 이름 뒤에 보통 굵기로 두고, 접는 것도 목록에서만 한다.

### 한 화면의 부분

화면 안에 목차를 두지 않는다. 한 번에 읽기 긴 화면은 몇 부분으로 나누고, 사이드바의 그 화면 줄 아래에 부분의 이름을 둔다. 주소의 `#구역`이 그 구역이 있는 부분을 연다. 사이드바를 접으면 아이콘을 눌러 옆에 뜬 목록에서 고른다. 폰에서는 부분이 셋부터 목록을 먼저 보인다. 보이지 않는 부분도 그려 두어 쓰던 글을 잃지 않는다. 어느 화면을 어떻게 나누는지는 `apps/web/src/menu/parts.tsx`에만 있다.

### 폰의 한 틀

768px 미만의 모든 화면은 같은 틀에 선다. 틀은 공용 부품과 콘솔 셸이 그리고, 화면은 자리와 높이를 다시 적지 않는다. `tests/web-e2e/phone.web.ts`가 390과 360에서 모든 화면을 잰다.

| 자리 | 값 |
|---|---|
| 제목 줄 | 0–48px. 주 동작 하나는 아이콘만, 나머지는 `RowMenu`의 ⋯ 안(`Page`·`PageHeader`의 `phoneActions`) |
| 탭 줄 | 48–93px. 제목 줄 바로 아래에 붙는다. line 탭만 이 자리로 간다 |
| 첫 내용 | 제목 줄이나 탭 줄에서 16px 아래. 설명이 있으면 설명이 첫 줄이다 |
| 줄의 높이 | 두 줄 `--werft-phone-row-two`(72px), 한 줄 `--werft-phone-row-one`(56px) |
| 줄의 그림과 글자 | 그림은 32px이고 왼쪽 16px에, 글자는 60px에서 시작한다. 그림이 없으면 글자가 16px에서 시작한다 |

- `stackOnPhone`인 표는 폰에서 늘 줄이다. 줄은 이름과 `TableFacts` 한 줄이고, 나머지 값은 눌러서 여는 화면에 둔다.
- 다른 높이를 쓰는 곳은 기억의 나무, 카드 안의 목록, 위험 구역의 줄, 값마다 제 줄이 있는 기록뿐이다.
- 아래 메뉴는 글을 적는 동안, 비서가 아닌 대화, 스레드 안에서 숨는다.

### 폰에서 창이 열리는 방법

768px 미만에서 창은 두 가지로만 열리고, 가운데에 뜨는 창은 작은 확인 창까지 하나도 없다. [시안](https://files.94soon.dev/artifacts/2026-12-27-phone-windows/index.html)

- **있는 것을 보는 창**은 화면 전체로 열린다(`DialogContent`·`SheetContent`의 `phone="page"`, `DetailPanel`). 왼쪽 위 화살표로 돌아가고, 주소가 있어 링크로도 열린다(`apps/web`의 `useOpened`).
- **무엇을 하는 창**(만들기, 고치기, 고르기, 확인)은 아래에서 올라온다. 따로 정하지 않으면 이쪽이다. 입력이 길면 키만 커진다.
- 단추 옆에 뜨는 ⋯ 메뉴와 설명 풍선은 창이 아니다.
- 창에서 이어지는 창은 같은 자리에서 내용이 바뀌고, 휴대폰의 뒤로 가기는 맨 위의 창 하나만 닫는다.
- 화면 전체로 열리는 창의 제목은 화살표 옆에 두 줄까지 선다. `DialogTitle`이 스스로 그리로 간다.
- 닫는 자리는 창마다 꼭 하나다. 취소 단추가 있으면 ×를 두지 않고, 없으면 폰에서 `closeLabel`로 ×를 둔다. 글을 적기 시작한 창은 바깥을 눌러도 닫히지 않는다. 되돌릴 수 없는 창은 빨간 단추를 고른 채로 열지 않고, 열린 뒤 0.3초 동안 누름을 받지 않는다.

창은 `Dialog`와 `Sheet`로만 그린다(`apps/web/src/phone-windows.test.ts`가 본다). 선 자리와 글자 크기, 누를 자리(44px)는 `tests/web-e2e/phone.web.ts`가 390과 360에서 잰다.

### 폭에 따라 놓는 법

768px과 1024px에서 갈린다. 아래는 모두 공용 부품이 스스로 하며, 화면에서 다시 적지 않는다. `tests/web-e2e/sizes.web.ts`가 390, 820, 1440에서 잰다.

- 설정 줄(`SettingRow`)은 어느 화면에서나 같은 모양이고, 높이는 무엇이 들었는지와 상관없이 휴대폰 56px, 768px부터 64px이다(`--werft-setting-row-height`). 화면은 높이와 여백을 적지 않고, 적을 길도 없다.
  - 768px부터: 이름, 설명 한 줄, 오른쪽 끝에 값, 스위치나 고르기, [변경], ⋯ 차례. 넘치는 이름과 설명은 잘리고, 잘렸거나 `details`가 있으면 [자세히]가 창에서 모두 보여 준다.
  - 휴대폰: 이름, 지금 값, ›. 자리가 모자라면 이름이 두 줄이 되고 값은 온전히 남는다. 그래도 이름이 두 줄에 들어가지 않을 때만 값이 잘린다. 줄 어디를 눌러도 아래에서 창이 올라오고 설명, 고르기, 단추가 모두 거기에 있다. 켜고 끄기와 하나 고르기는 고르면 바로 저장하고 닫힌다.
  - 바꿀 수 없는 사람에게는 `locked`로 까닭을 준다. 줄에는 자물쇠가 서고, 까닭은 PC에서는 설명의 맨 앞에, 휴대폰에서는 창에 나온다. 뒤에 설명이 이어지므로 링크로 끝나도 마침표까지 있는 문장으로 쓴다. 값이 말하지 않는 것("셸 제외")은 `warning`으로 값 뒤에 두되 PC에서 바로 옆의 설명이 같은 말이면 휴대폰에만 두고, 누르기 전에 알아야 할 것은 `badge`로 이름 옆에 둔다. 비용이나 없어지는 것을 설명에 적으면 세 언어 모두 1440px에서 한 줄에 다 보이게 쓰고, `tests/web-e2e/setting-rows.web.ts`의 목록에 올린다.
  - 위험 구역의 줄(`danger`)만 높이가 글을 따른다. 설명이 휴대폰에서도 줄에 모두 보인다.
  - 저장한 결과와 거절은 `result`로 줄 아래에 선다.
- 설정 줄 사이에 서는 접는 카드의 머리(`FOLD_HEAD`)는 설정 줄과 같은 높이다. 이름 아래에 한 줄이 더 있으면(`data-lines`) 휴대폰에서 72px이다. 화살표는 오른쪽 끝에 있다.
- 설정의 입력칸(`SettingInput`)의 폭은 값의 종류가 정한다. 화면은 폭을 적지 않는다.

  | 종류 | 부품 | 768px부터 | 휴대폰 |
  |---|---|---|---|
  | 숫자와 단위 | 숫자 칸, 바로 옆에 단위 | 160px | 160px |
  | 짧은 글, 주소, 비밀 값 | 한 줄 입력칸 | 448px | 칸 전체 |
  | 여러 줄 | 여러 줄 입력칸 | 448px | 칸 전체 |
  | 창 안의 하나 고르기 | 고르기 칸 | 448px | 칸 전체 |
  | 줄에서 바로 하나 고르기(`SettingRow`의 `choice`) | 고르기 칸 | 256px | 창에서 고름 |
- 필터는 `FilterBar`에 담는다. 폰에서는 검색과 구간 단추가 한 줄씩, 나머지는 한 줄에 둘씩 서고 홀로 남은 마지막 것은 한 줄을 쓴다.
- 페이지 제목의 단추(`PageHeader`의 `actions`)는 폰에서 제목 줄의 끝에 선다([폰의 한 틀](#폰의-한-틀)).
- `stackOnPhone`인 표는 태블릿(768–1023px)에서 열이 다 들어가지 않을 때만 줄로 바뀐다. 폭이 아니라 내용을 재서 정하므로, 줄일 때의 모양은 `max-md:`가 아니라 `as-rows:`로 적는다. PC 표의 얼굴과 아이콘은 `TableCell`의 `lead`로 주면 줄에서도 이름 앞에 남는다. 태블릿의 줄에도 남길 칸에는 `keepOnTablet`을 준다.

### 버튼을 눌렀을 때

누르는 동안에도, 거절된 뒤에도 버튼은 제자리에 있다. `tests/web-e2e/steady.web.ts`가 1440과 390에서 잰다. 누르는 동안 버튼만 0.96배(폭을 채우는 버튼은 0.98배)로 작게 그려지고 누를 자리는 그대로다. 글처럼 보이는 `link` 버튼과 움직임을 줄인 설정에서는 작아지지 않는다.

- 기다리는 동안 글을 바꾸지 않는다. `Button`의 `busy`가 같은 크기 안에서 표시를 돌린다.
- 미리 알 수 있는 거절은 누르기 전에 말한다. 칸의 규칙은 `packages/contracts`의 것을 서버와 함께 쓴다.
- 거절된 이유는 `RefusalNote`로 누른 버튼 곁에, 고칠 칸이 하나면 `over`로 그 칸 위에 띄운다. 떠 있어서 아무것도 밀지 않는다. 붉은 줄이나 상자를 화면 안에 새로 넣지 않는다.
- 쪽지는 다시 누르거나, Escape를 누르거나, 보낸 값을 고치면 사라진다. 칸의 붉은 표시도 고치면 함께 사라진다.
- 누른 버튼이 화면에서 사라졌으면 이유는 아래 알림에 나오고, 닫을 때까지 남는다. 휴대폰에서 설정 줄의 창에서 누른 것은 그 줄 곁에 띄운다.
- mutation이 아닌 쓰기는 `apps/web`의 `useSentPress`가 누른 버튼을 기억한다.

`tests/architecture.refusal-places.test.ts`가 다른 방법으로 거절을 그리는 곳의 수를 센다.

### 긴 목록

서버가 세는 목록은 이전/다음으로 넘기고 "242개 가운데 1–12"를 적는다(`apps/web`의 `useCursorPage`·`useClientPage`·`ListPagination`). 한 쪽은 창 높이에 맞춰 10~50행, 폰은 12행이다. 첫 줄 번호가 주소의 `?from=`에 남는다. 시간순으로 이어 읽는 기록과 창 안의 짧은 목록은 "더 보기"를 쓴다. 어느 화면이 어느 쪽인지는 기준 시안의 "규칙"에 있다.

### 세로 리듬과 좌측선

설정 화면의 섹션은 제목·설명으로 시작하고, 그 아래의 행 묶음이나 입력칸은 위의 선 하나 아래에 선다. 제목에서 본문까지 `--werft-space-heading`, 섹션 사이에는 `--werft-space-section`, 안쪽 블록에는 `--werft-space-block`을 쓴다. `SettingsSection`을 재사용한다.

표와 목록은 틀 없이 행 사이 선으로만 구분하고, 대화 안의 표만 카드에 담는다(`TableContainer`의 `framed`). 선은 줄과 줄 사이에만 있고 마지막 줄 아래에는 없다. 파란 단추는 화면에 하나이고 제목 줄에 선다. 구획의 추가 단추는 흰색(`outline`)이다. 이 규칙과 아래 표의 자리는 `tests/web-e2e/frame.web.ts`가 메뉴의 모든 화면에서 잰다. 안내 문단과 요약·검토 구역도 별도 테두리로 감싸지 않는다. 오류·위험 안내는 글자·아이콘·의미 있는 배경색을 유지하며 장식 테두리만 뺀다. 대화상자·시트의 경계와 내부 입력 컨트롤은 유지한다.

왼쪽 색 세로선·그라데이션·글로우·이모지 라벨·대문자 작은 라벨·알약 남발 같은 AI가 만든 티를 쓰지 않는다. 구분은 배경 톤·아이콘·제목 굵기로 하고, 얇은 전체 테두리는 앞 문단대로 조작 대상(기다리는 요청의 상자처럼 누를 것이 있는 상자 포함)과 대화 안에서 에이전트가 만든 것(명령, 결과, 파일)에만 쓴다. 알약 모양은 상태 표지와 개수 배지에만 쓴다. 대화에서 사람의 글은 오른쪽 회색 말풍선, 일하는 에이전트의 글은 바탕 없이 왼쪽이다. 누가 보든 같다.

간격은 상자 경계에서 잰다. 이웃한 것 사이와 좌우 여백은 4의 배수다. 줄의 이름과 설명 사이는 4(`--werft-row-line-gap`)다. 줄·단추·입력칸은 높이가 4의 배수면 되고, 안의 위아래 여백은 글을 가운데 놓고 남는 값이라 정하지 않는다. 아직 할 말이 없는 자리(읽어 주는 글, 나중에 나올 알림)는 간격을 차지하지 않는다. px 값을 직접 적지 않고 토큰이나 Tailwind 눈금(`gap-2`, `px-3`)을 쓴다. `tests/web-e2e/frame.web.ts`가 모든 화면에서 글자 크기와 함께 재고, `tests/architecture.raw-ui-values.test.ts`가 반 칸 눈금(`gap-1.5`)을 새로 쓰지 못하게 한다.

화면(`apps/web`)은 간격을 스스로 정하지 않는다. 부품(`Section`, `FieldGroup`, `RowList`, `FilterBar`, `FormActions`)이나, 무엇을 쌓는지로 고르는 `STACK`(`name` 4, `lines` 8, `titled` 12, `blocks` 16, `groups` 24, `sections` 32)을 쓴다. 화면에 간격을 새로 적거나, 일곱 값이 아닌 간격을 쓰거나, 본문의 자리와 너비를 따로 정하면 `tests/architecture.screen-gaps.test.ts`가 실패한다. 아직 화면에 남은 수와 본문의 자리를 스스로 정하는 네 파일의 까닭은 `tests/screen-gaps-allowlist.ts`에 있고, 그 수는 줄기만 한다.

부품이 적은 사이는 일곱 값과 탭의 20뿐이다. 화면에서 글자와 글자 사이를 재면 다른 수가 나오는데, 아래 셋이 더해진 값이라 부품의 값을 고치지 않는다.

| 재면 나오는 수 | 적힌 값과 더해진 것 |
|---|---|
| 묶음 이름의 위와 아래(위 44–53, 아래 10·21·29) | 이름 줄은 높이가 32px(휴대폰 28px)이고 이름은 그 가운데에 선다. 운영 화면의 묶음은 위의 선까지 24, 선에서 24다 |
| 태블릿과 휴대폰에서 단추·입력칸의 위와 아래(6·8·10·14·18·26·28) | 누르는 자리 44px이 줄의 높이 밖으로 위아래 6px씩 나간다. 자리는 줄의 높이만 차지한다 |
| 저장 줄이나 쪽 번호의 아래(22·48·60·80) | 그 줄의 안쪽 여백 16과 줄의 가운데 맞춤이 다음 묶음과의 32나 64에 더해진다 |

까닭이 있어 다르게 둔 것:

| 무엇 | 값 | 까닭 |
|---|---|---|
| 구간 단추의 홈 | 2px | 높이 32 안에 28인 칸이 들어간다 |
| 선이 있는 상자의 안쪽 | 1px 적게 | 선 1px을 더하면 4의 배수가 된다 |
| 첫 줄 옆의 아이콘 | 2px 아래 | 16px 아이콘을 20px 글줄의 가운데에 놓는다 |
| 막대그래프 | 폭에 따라 | 날짜의 수만큼 폭을 나눈다 |
| 아이콘 모서리의 개수 | 좌우 3px | 14px 표지다. 4로 하면 한 자리 수가 동그라미가 아니라 타원이 된다 |

| 사이 | 값 |
|---|---|
| 화면 위 → 페이지 머리 | `--werft-space-page-top` 48px. 48은 여기에만 쓴다. 768px 미만은 상하좌우 모두 16px |
| 마지막 섹션 → 페이지 끝 | `--werft-space-page-bottom` 64px. 768px 미만은 16px. 세션 상세의 대화 탭만 24px: 화면 높이를 채워 입력창을 화면 끝에 두는 틀이다 |
| 제목 위 경로 → 제목 | 8px. 경로 줄은 글자 12/16, 항목 사이 4px |
| 페이지 머리(제목·설명) → 첫 섹션 | `--werft-space-page-head` 16px. 머리의 높이는 제목만 있어도 72px이다. 머리 안 설명 글 → 단추도 16px |
| 섹션 ↔ 섹션 | `--werft-space-section` 32px |
| 섹션 제목 → 내용 | `--werft-space-heading` 12px |
| 섹션 안 블록 ↔ 블록 | `--werft-space-block` 16px |
| line 탭 ↔ 탭, line 탭 → 내용 | `--werft-space-tab-gap` 20px |
| 화면 위 → 제목, 첫 내용 | 64px, 136px. 1024px부터 모든 화면이 같다. 두 줄 설명은 첫 내용을 그만큼 내린다. 설정 화면은 구획의 이름이 136~140px, 이름이 없으면 줄이나 표가 136~148px |
| 줄의 높이 | 화면 자체인 목록 48px, 제목 아래의 표 40px(머리 36px), 두 줄 칸이 있으면 56px. 설정 줄은 설명이 없어도 64px(휴대폰은 56px). 위험 구역의 줄만 글을 따른다 |
| 설정 화면의 위험 구역 위 | `--werft-space-danger-zone` 64px |
| 폼 필드 ↔ 필드 | 16px. 라디오·체크박스 묶음 안은 12px |
| 카드 안 | padding 16px, 목록 행 padding 12px 16px |

- 페이지 틀은 하나다(`PageFrame`, V4-PAGE-FRAME). 목록·설정·폼·상세 모두 좌우 여백 16px(768px부터 `--werft-gutter` 24px) 안에서 `--werft-w-page`(1360px)까지 넓어진 뒤 가운데에 놓인다. 화면마다 폭이나 여백을 따로 적지 않는다. 설정 화면은 그 틀의 가운데에 선 `--werft-w-settings`(896px) 한 단이고, 제목 줄·탭·구획·표·목록이 모두 이 폭이다(`PageFrame`의 `fit="settings"`, 값은 `settings-fit.ts` 한 곳). 어느 화면이 설정인지는 `apps/web`의 `keepsSettingsColumn`이 메뉴 표로 정한다. 첫 구획의 제목은 어느 설정 화면에서나 같은 높이에 선다. 입력칸처럼 길어지면 읽기 어려운 요소만 각자 최대 폭(`max-w-80`, `--werft-layout-reading-width` 등)을 둔다. 구획의 설명(`SettingsSection` `description`)은 폭을 두지 않고 단 끝까지 흐른다. 구획의 제목이 페이지 제목이나 열린 탭과 같아 보이지 않을 때는 그 설명과 링크가 페이지 제목 아래 설명 줄로 올라간다(`Section`·`SettingsSection`이 스스로 한다). 세션 상세는 대화 탭이 화면 높이를 쓰므로 같은 `PageFrame`을 자기가 그린다.
- 화면마다 콘텐츠 왼쪽 선은 하나다. 제목, 설명, 탭 글자, 표 첫 열 글자, 줄의 글자와 선이 같은 x에 선다. line 탭은 좌우 padding 없이 20px씩 띄워 첫 탭 글자가 선 위에 온다. 표는 행의 바탕이 글자보다 12px 넓게 칠해지도록 양쪽으로 12px씩 나가고, 글자는 그 선에 남는다.
- 768px부터 화면 위를 가로지르는 줄(topbar)은 없다. 페이지 머리가 화면 위 48px에서 시작한다. 768px 미만에는 위에 화면 이름과 뒤로 가기가 있는 줄, 아래에 탭 줄(`phone-nav.tsx`)이 선다.
- 위로 올라갈 곳은 제목 위 경로 한 줄(`PageBreadcrumb`)에 둔다. 위쪽 길만 적고 지금 쪽은 적지 않는다(바로 아래 제목이 그 이름이다). 사이드바 항목 자신의 화면에는 경로가 없지만 제목은 경로가 있는 화면과 같은 높이에 선다. 제목 왼쪽에 그림이 서는 것은 얼굴이나 로고를 가진 것뿐이다: 에이전트와 사람의 얼굴, Slack과 GitHub의 로고(`PageIconProvider`. 폰의 윗줄도 같다). 메뉴의 선 아이콘은 제목에 두지 않는다. 콘솔 셸은 주소에서 구한 경로를 `PageBreadcrumbProvider`로 넘기고, 자기 경로를 주는 화면은 그것이 셸의 것을 대신해 늘 한 줄이다. 대화 화면(세션 상세, DM)의 머리 `ChatHead`에는 경로가 없다. 목록은 사이드바에 있고, 폰에서는 윗줄의 뒤로 가기가 맡는다.
- 사이드바(`AppNav`)는 안쪽 8px에서 머리(높이 36px, 아래 선 없음)로 시작하고, 검색 줄·목록이 8px씩 떨어져 선다. 줄은 높이 32px(태블릿은 접은 꼴도 44px)·모서리 8px이고 줄 사이는 띄우지 않으며, 묶음 머리말은 [묶음의 이름](#묶음의-이름)과 같은 값으로 줄과 구분한다. 낮은 창에서 아래에 줄이 남아 있으면 목록의 발에 그늘이 진다. 줄 가운데 굵게(500) 쓰는 것은 지금 쪽 줄과 채운 줄 단추뿐이고, 그 밖에는 조직 이름·제목 줄·묶음 머리말이 굵다. 접으면 폭이 `--werft-layout-sidebar-width`(236px)에서 `--werft-layout-sidebar-rail-width`(48px)로 줄고, 글자는 옅어진다. 오른쪽 선 1px이 48px 안에 있으므로 접으면 오른쪽 안쪽을 7px로 줄여 칸(줄 폭 32px)의 가운데를 x24에 두고, 조직 표지, 접기 단추, 줄의 16px 아이콘은 그 한 세로선에 그대로 선다. 24px 아바타만 왼쪽으로 4px 옮겨(펼칠 때 같은 길이로 돌아온다) 그 선에 선다. 펼친 꼴에서는 줄 안쪽 8px에서 시작한다(표지는 위 14px·왼쪽 12px). 발은 접으면 아바타 하나다. 답을 기다리는 일은 알림 종이 아니라 수신함 줄의 배지가 알린다. 접기 단추는 표지 아래로 내려가 머리가 68px가 되고, 펼친 때만 있는 줄은 닫힌다. 폭·글자·닫히는 줄이 같은 `--werft-motion-normal`로 움직인다. 접은 줄의 개수 배지(높이 14px)는 자리 계산에서 빠져(절대 위치) 아이콘 오른쪽 위에 얹히므로 배지가 있어도 아이콘 자리는 같고, 접었을 때만 있는 목록 줄의 배지는 한 자리 배지의 왼쪽 끝에서 빈 쪽으로 자라며 세 글자부터는 사이드바 끝 2px 안쪽에 멈춘다. 머리말 아래 목록은 묶음마다 줄을 6개까지(쓰는 쪽이 `useAppNavRows`에 다르게 줄 수 있고, 콘솔의 에이전트는 20개다) 보이고, 넘칠 때만 끝에 "N개 더 보기" 줄(`AppNavMore`, 흐린 보통 굵기 글자, ⋯는 24px 아바타 자리 가운데라 글자가 이름들과 같은 x에서 시작)을 두며 그 줄은 머리말의 "전체"와 같은 곳으로 간다. 다 보일 때는 그 줄이 없다. 머리말에 [전체]가 늘 있는 콘솔의 에이전트 목록은 그 줄을 두지 않는다. 창이 낮아 목록이 스크롤되면 `useAppNavRows`가 모든 묶음의 보이는 줄 수를 함께 하나씩(1개까지) 줄여 끝 줄이 목록 안에 남게 하고, N은 그만큼 늘어난다. 접힌 꼴에서는 이 줄도 닫힌다.
- 표의 열은 글이면 시작(`GridTable` `align="start"` / `Table` `default`·`text`·`nowrap`), 숫자(`align="end"` / `numeric`, `tabular-nums`)·설정 스위치(`align="end"` / `switch`)·행 동작(`align="action"` / `actions`)이면 끝에 붙고, 머리글은 그 열의 셀과 같은 쪽에 선다(가운데 정렬 금지). 짧은 열은 `max-content`, 가장 긴 글 열은 `minmax(0,1fr)`로 두고, `narrowCards`로 카드를 쌓을 때는 모든 열을 시작에 붙인다.

## 들어 있는 것

`src`는 아는 것에 따라 층으로 나뉜다. 층마다 `index.ts`가 있고, 루트 `src/index.ts`가 층 index를 다시 내보낸다.
층 안의 파일끼리는 index를 거치지 않고 파일 경로로 import한다.

| 층 · 디렉터리 | 아는 것 | 들어 있는 것 |
|---|---|---|
| foundations · `src/foundations/` | 없음 | `tokens.css`·`styles.css`·`theme.css`·`fonts.css`(+`fonts/`), `cn`, `useReducedMotion`, `useMediaQuery`, `formatTimestamp` |
| primitives · `src/primitives/` | foundations | shadcn 항목 `Button`·`Badge`·`Card*`·`Input`·`Textarea`·`NativeSelect*`·`Checkbox`·`RadioGroup*`·`Tabs*`·`Dialog*`·`Field*`, 그리고 `Skeleton`. 도메인을 모른다. 의미 있는 상태는 `Badge`가 아니라 `StatusLabel`로 |
| patterns · `src/patterns/` | primitives | `ConfirmDialog`(결과 설명이 필수다), `EmptyState`, `ErrorState`(제목·할 일·원문·재시도·증거 링크. 할 일 문구는 쓰는 쪽이 준다), 페이지 틀 `PageFrame`(여백 + 1440px 가운데 열)과 그 안의 `Page`(머리 + 32px 간격 섹션), 페이지 머리 `PageHeader`(제목 위 경로 + h1 + 설명 + 동작 여러 개), 목록 위 필터 줄 `FilterBar`, `Stepper`, 대화 머리 `ChatHead`, 채팅 `ChatList`·`ChatMessage`(보는 사람의 글만 오른쪽 회색 말풍선이고 시간은 그 왼쪽. 에이전트와 다른 사람의 글은 바탕 없이 왼쪽에 얼굴, 이름, 시간)·`ChatNotice`(대화에서 Werft가 알리는 말. 얼굴과 이름 없이 가운데에 작은 회색 글자로 서고, 누를 링크가 있으면 보통 글자다)·`ChatDay`(날이 바뀌는 곳의 줄)·`CHAT_INDENT`(말이 아닌 줄을 글과 같은 자리에서 시작시키는 여백)·`ChatToolGroup`·`ChatToolItem`(이어진 도구 호출을 한 줄로 접고 펼치면 목록), 기다리는 요청의 상자 `RequestStack`(입력칸 바로 위에 붙고 창의 3분의 2를 넘지 않는다)과 그 안의 요청 한 줄 `RequestLine`(제목을 누르면 접고 편다. 답은 `RequestAnswers`·`RequestAnswer`·`RequestSplitAnswer`이고, 넓으면 제목 옆에, 좁으면 카드 맨 아래에 반씩 선다)·`RequestCommand`(한 줄에서 잘리는 명령)·`RequestMark`(누구 차례인지, 어떻게 끝났는지의 아이콘)·`RequestPages`(여럿을 하나씩 넘긴다)·`RequestNotice`(요청은 아니지만 보는 사람이 할 일이 있는 안내. 답 하나, 접지 않음. 링크로 답하면 `REQUEST_ANSWER_LINK`), 명령과 결과 `CallBox`·`CommandPart`·`OutputPart`(명령은 글자 그대로 전체, 긴 결과는 앞을 접는다), 눈에 안 보이는 글자를 드러내는 `VisibleText`, 줄 수 `DiffStat`(+초록 −빨강), 앱 사이드바 `AppNav`(머리 `AppNavHead`, 목록 `AppNavList`와 줄 `AppNavItem`(기본·채움·검색·돌아가기 꼴)·키 표시 `AppNavKey`, 묶음 `AppNavGroup`, 묶음 끝 "N개 더 보기" 줄 `AppNavMore`와 창 높이에 맞춘 보이는 줄 수 `useAppNavRows`, 제목 줄 `AppNavTitle`, 발 `AppNavFoot`. 줄 구성·주소·접힘 기억은 쓰는 쪽이 준다. 쓰는 쪽이 접힘을 정할 때 볼 두 폭은 `useMediaQuery`에 넘길 미디어 쿼리로 내보낸다: 본문 옆에 서는 폭 `APP_NAV_BESIDE`(Tailwind `md`, 48rem), 펼친 꼴이 들어가는 폭 `APP_NAV_ROOMY`(`xl`, 80rem. 더 좁으면 접고 접기 단추를 주지 않는다)) |

계약 타입을 받는 도메인 조각은 `packages/react/src/components`(`@werft-ai/react/components`)에 있다: `StatusLabel`(admission·turn·receipt·execution **네 축**을 따로 그린다), `guidanceFor`(`error.code`별 "할 일"), `Session*`·`Message`·`Composer`·`ApprovalCard`·`QuestionCard`.

디렉터리가 곧 계층이다. 새 파일은 아는 것이 가장 적은 자리에 둔다.

| 계층 | 디렉터리 | 그 안에서 한 계층 위인 것 |
|---|---|---|
| tokens | `packages/ui/src/foundations` | |
| atoms | `packages/ui/src/primitives` | `dialog`·`sheet`·`table`·`grid-table`·`row-list`·`field`는 molecules |
| molecules | `packages/ui/src/patterns`, `packages/react/src/components` | `app-nav`·`phone-nav`·`chat`·`request-stack`·`command-search`는 organisms. `page-frame`·`page-header`·`detail-panel`은 templates |
| organisms | `packages/react/src/blocks`, `apps/web/src/components` | `main`·`auth-page`·`connection-page`는 templates |
| pages | `apps/web/src/routes` | |

글(`messages`·`i18n`)과 서버 상태를 읽는 hook은 계층에 들지 않는다. `packages/ui`는 그리기만 하고 `packages/react`는 계약 타입과 서버 상태를 안다. 이 경계와 그것을 지키는 `package.test.ts`는 그대로 둔다: 부품을 데이터 없이 그려 볼 수 있어야 시안과 시험이 실제 부품을 쓴다.

### 시안은 실제 부품으로만 만든다

- 시안은 실제 `@werft-ai/ui`·`@werft-ai/react` 부품을 조립하고 데모 데이터를 넣어 만든다.
- 따로 그린 HTML 캔버스 시안은 만들지 않는다.
- 시안에서 고른 모양은 먼저 부품에 넣고(ui-kit), 화면은 그 부품으로 조립한다(web-ui).
- 시안에 필요한 모양이 부품에 없으면 부품 추가 요청이다. 시안 안에서 따로 그리지 않는다.

## 테스트

`bun test packages/ui` — happy-dom + Testing Library. 두 가지 규칙이 있다.

1. **DOM은 파일마다 붙였다 뗀다.** `bun test`는 저장소 전체를 한 프로세스에서 돌리는데,
   happy-dom 등록은 DOM뿐 아니라 `fetch`·`Request`·`setTimeout`까지 바꾼다. 그대로 두면
   뒤따라 도는 API·worker 스위트가 가짜 네트워크를 받는다.
2. **DOM을 건드리는 모듈은 `setupDom()` 뒤에 import한다.** Radix는 import 시점에 DOM 유무를 보고
   `useLayoutEffect`를 no-op으로 바꾼다(그러면 포털이 영영 안 붙는다). Testing Library도 `document`를
   그때 캡처한다. 그래서 `setupDom()`이 Testing Library를 직접 돌려주고, Radix를 쓰는 컴포넌트는
   `await import(...)`로 가져온다. 자세한 사정은 `src/test-support/dom.ts`에 적어 뒀다.

레이아웃 엔진이 없는 환경이라 "360px에서 가로 스크롤 없음"과 "`prefers-reduced-motion` 존중"은
렌더로 관측할 수 없다. 둘 다 `src/foundations/styles.test.ts`가 스타일시트의 성질로 검사한다.

## 눈으로 보기

```bash
bun run --cwd packages/ui demo   # http://localhost:5173/demo.html
```

shadcn primitive가 Tailwind를 거쳐야 그려지므로 데모는 apps/web과 같은 Vite + `@tailwindcss/vite`로 띄운다.

`?theme=dark`·`?theme=light`로 테마를, `?dialog=confirm`·`?dialog=destructive`로 다이얼로그를 연다.
스타일시트 검사가 못 보는 것(실제 폭에서의 넘침, 대비, 모션)은 여기서 본다 —
실제로 이 미리보기가 360px에서 다이얼로그가 18px 넘치던 `box-sizing` 문제를 잡았다.
