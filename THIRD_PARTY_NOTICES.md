# 제3자 구성요소 고지

배포 이미지(control-host·worker·egress-proxy)에 들어가는 제3자 구성요소와 그 라이선스다. npm 패키지의 라이선스 전문은 패키지가 싣고 있으면 이미지 안 `/app/node_modules/<패키지>/`에 함께 들어 있다. 싣지 않은 패키지는 아래 "라이선스 파일이 없는 npm 패키지" 절이 전문을 대신 싣는다.

이 파일은 `bun scripts/third-party-notices.ts`가 `bun.lock`에서 만든다. 손으로 고치지 않는다. CI의 `check (static)`이 `--check`로 최신인지 확인한다.

## 베이스 이미지와 OS 패키지

세 이미지 모두 `oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18`(Dockerfile의 `BUN_IMAGE`) 위에 만든다. 이 베이스는 Debian 13(trixie) slim이다. 빌드할 때 `apt-get upgrade`로 Debian 보안 수정을 올리므로 이미지의 Debian 패키지 버전은 베이스 digest의 것보다 새로울 수 있다.

### Bun 1.4.5 (`/usr/local/bin/bun`)

- **라이선스.** Bun 자체는 MIT다. 함께 링크된 라이브러리와 각각의 라이선스는 https://github.com/oven-sh/bun/blob/bun-v1.4.5/LICENSE.md 에 있다. 이미지에는 Oven이 배포한 실행 파일이 수정 없이 들어 있다.
- **빌드.** oven-sh/bun commit `a7733435cf40429e3b35c36072769df2052b80f1`(`bun --revision`)이다. images.yml이 빌드한 이미지(linux/amd64, linux/arm64)마다 이 값을 확인한다.
- **LGPL-2.1 구성요소.** Bun은 아래 라이브러리를 정적으로 링크한다. LGPL-2.1 전문은 이미지 안 `/usr/share/common-licenses/LGPL-2.1`에 있다.
  - JavaScriptCore·WebCore(WebKit): https://github.com/oven-sh/WebKit/tree/d6375c72affe0f70222cdcb45012b10f0bf3a9d5
  - TinyCC: https://github.com/oven-sh/tinycc/tree/05f0fafaa3be31e31d7b4b5c17dc60f62c991171
- **대응 소스와 재링크.** 이 실행 파일 전체의 소스는 https://github.com/oven-sh/bun/tree/bun-v1.4.5 이다. 위 라이브러리를 고쳐 Bun을 다시 링크하는 절차는 https://github.com/oven-sh/bun/blob/bun-v1.4.5/CONTRIBUTING.md 의 "Building WebKit locally"다. WebKit을 위 commit으로 받아 `bun run build:local`로 빌드한다. LICENSE.md에 적힌 `make jsc`·`zig build`는 옛 절차다.

### Debian 패키지와 대응 소스

- **라이선스.** 각 패키지의 저작권 표시와 라이선스 조건은 이미지 안 `/usr/share/doc/<패키지>/copyright`에 있다. GPL·LGPL·Apache-2.0처럼 여러 패키지가 쓰는 라이선스는 이 파일이 전문 대신 `/usr/share/common-licenses/`의 사본을 가리킨다. images.yml이 빌드한 이미지마다 설치된 모든 패키지에 copyright 파일이 있는지 확인한다.
- **대응 소스.** 이미지마다 `/app/DEBIAN_SOURCES.md`가 설치된 모든 Debian 패키지의 source package 이름과 정확한 버전, 그 소스가 보관된 https://snapshot.debian.org/ 주소를 적는다. GPL·LGPL 패키지도 모두 여기에 들어 있다. 이 목록은 빌드할 때 그 이미지의 dpkg 데이터베이스에서 만든다(`bun scripts/third-party-notices.ts --debian-sources`). images.yml은 빌드한 이미지마다 목록이 실제 설치 상태와 같은지 확인하고, 게시할 때 snapshot.debian.org가 각 소스를 실제로 갖고 있는지 확인한다. 없다고 답한 소스가 있으면 게시하지 않는다. 답을 받지 못한 소스는 main 게시에서 경고로 남고, 릴리스(tag)에서는 게시를 막는다. `apt-get upgrade` 때문에 빌드마다 버전이 달라질 수 있어, 목록은 저장소가 아니라 이미지에 둔다.
- **Dockerfile이 추가로 설치하는 Debian 패키지.** control-host는 ca-certificates(MPL-2.0·GPL-2.0+)·git(GPL-2.0)·tini(MIT), worker는 ca-certificates·git·tini·xfsprogs(GPL-2.0·LGPL-2.1)와 스킬 스크립트용 python3(PSF-2.0)·poppler-utils(GPL-2.0·GPL-3.0)·gpg(GPL-3.0+, poppler가 요구하는 것을 gnupg 묶음 대신 지정), 글꼴을 찾는 fontconfig(HPND 계열), 세션이 저장소를 빌드하고 시험할 때 쓰는 curl(curl 라이선스)·jq(MIT)·make(GPL-3.0+)·gcc와 g++(GPL-3.0+, 실행 파일에 들어가는 런타임은 GCC Runtime Library Exception)·libc6-dev(LGPL-2.1+)·python3-pip(MIT)·python3-venv와 python3-dev(PSF-2.0)다. 이들이 끌어오는 의존 패키지도 위 copyright 파일과 대응 소스 목록에 들어 있다. egress-proxy는 추가 패키지가 없다.

### PyPI wheel (worker, `/usr/local/lib/python3.13/dist-packages`)

- **무엇.** 스킬 스크립트가 import하는 Python 패키지와 그 의존이다. 모두 PyPI의 wheel이고 Debian에서 받지 않는다: pdfplumber 0.11.11(MIT), pdfminer.six 20260107(MIT), pypdf 7.2.0(BSD-3-Clause), pypdfium2 5.15.2(BSD-3-Clause·Apache-2.0), reportlab 5.1.3(BSD-3-Clause 계열 ReportLab 라이선스), pdf2image 1.17.1(MIT), Pillow 13.0.0(MIT-CMU), openpyxl 3.1.5(MIT), et-xmlfile 2.0.0(MIT·PSF-2.0), XlsxWriter 3.3.5(BSD-2-Clause), python-docx 1.2.0(MIT), python-pptx 1.0.2(MIT), lxml 6.2.1(BSD-3-Clause), defusedxml 0.7.1(PSF-2.0), cryptography 51.0.0(Apache-2.0 또는 BSD-3-Clause), cffi 2.1.1(MIT-0), pycparser 3.12(BSD-3-Clause), charset-normalizer 3.5.3(MIT), typing-extensions 4.16.0(PSF-2.0). 판과 wheel의 sha256은 `apps/worker/python-requirements.txt`에 고정했고, 빌드할 때 PyPI의 그 wheel을 넣는다. 고치는 것은 하나다: reportlab wheel의 Monotype·Adobe Type 1 글꼴 파일은 지운다.
- **라이선스.** 각 패키지의 저작권 표시와 라이선스 전문은 이미지 안 `/usr/local/lib/python3.13/dist-packages/<패키지>-<판>.dist-info/`에 있다.
- **wheel에 함께 든 것.** pypdfium2는 PDFium(BSD-3-Clause)과 그것이 링크한 라이브러리를, Pillow는 `pillow.libs`의 라이브러리를 담고, 그 라이선스는 각 dist-info에 있다. lxml은 zlib·libiconv·libxml2·libxslt·libexslt를 정적으로 링크하며 문구는 lxml dist-info의 `licenses/LICENSES.txt`에 있다. libiconv는 LGPL-2.1이고 전문은 `/usr/share/common-licenses/LGPL-2.1`에 있다. lxml을 고친 libiconv로 다시 링크하려면 같은 판의 lxml 소스 배포본을 그 라이브러리로 빌드한다. cryptography는 OpenSSL(Apache-2.0)과 Rust crate를 정적으로 링크하며 crate 목록은 dist-info의 `sboms/`에 있다. cffi가 링크한 libffi(MIT)의 문구는 `/usr/share/doc/libffi8/copyright`에 있다. reportlab의 `reportlab/fonts/`에는 Bitstream Vera(`bitstream-vera-license.txt`), DarkGarden(GPL-2.0+와 글꼴 예외, `DarkGarden-copying.txt`, 원본 `DarkGarden.sfd`), callig15(파일 안의 문구), Noto Sans Khmer 일부인 `hb-test.ttf`(OFL-1.1, `/usr/share/common-licenses/OFL-1.1`)가 있다.
- **대응 소스.** 각 패키지의 같은 판 소스 배포본이 https://pypi.org/project/<패키지>/<판>/ 에 있다. lxml wheel에 든 libiconv의 소스는 https://ftp.gnu.org/pub/gnu/libiconv/ 에 있다.

### Git LFS 3.8.1 (worker, `/usr/local/bin/git-lfs`)

- **라이선스.** Git LFS 자체는 MIT다. 저작권 표시와 허가문 전문은 이미지 안 `/usr/local/share/doc/git-lfs/LICENSE.md`(https://github.com/git-lfs/git-lfs/blob/v3.8.1/LICENSE.md)에 있다. 이미지의 실행 파일은 worker Dockerfile이 git-lfs 프로젝트의 v3.8.1 소스 릴리스(sha256 고정)에서 Go 1.27.5로 직접 빌드한 것이다. git-lfs 소스는 고치지 않았다. 바꾼 것은 의존 모듈 버전뿐이다: `golang.org/x/net`을 v0.64.0으로, `github.com/klauspost/compress`를 v1.20.2로 올렸고, 그에 따라 `golang.org/x/crypto`·`x/sync`·`x/sys`·`x/text`도 올라갔다(빌드가 go.mod·go.sum을 sha256으로 확인한다).
- **정적으로 링크된 Go 코드.** 이 실행 파일은 Go 표준 라이브러리를 링크한다. 그 BSD-3-Clause 문구도 같은 LICENSE.md에 있다. https://github.com/git-lfs/git-lfs/blob/v3.8.1/go.mod 에 적힌 모듈(위에서 올린 버전 포함)도 링크하며, 각 모듈의 라이선스는 그 모듈의 소스에 있다. 링크한 모듈과 버전은 실행 파일에 기록되어 있어, 이미지 밖의 Go로 `go version -m <실행 파일>`을 실행하면 보인다.
- **대응 소스.** https://github.com/git-lfs/git-lfs/tree/v3.8.1 와 apps/worker/Dockerfile의 `git-lfs` stage(모듈 버전 변경)

### GitHub CLI 2.107.0 (worker, `/usr/local/bin/gh`)

- **라이선스.** GitHub CLI는 MIT다. 저작권 표시와 허가문 전문은 이미지 안 `/usr/local/share/doc/gh/LICENSE`(https://github.com/cli/cli/blob/v2.107.0/LICENSE)에 있다. 이미지의 실행 파일은 worker Dockerfile이 cli/cli 프로젝트의 v2.107.0 태그 소스(sha256 고정)에서 Go 1.27.5로 직접 빌드한 것이다. GitHub CLI 소스는 고치지 않았다. 바꾼 것은 의존 모듈 버전뿐이다: `golang.org/x/net`을 v0.64.0으로 올렸다(빌드가 go.mod·go.sum을 sha256으로 확인한다).
- **정적으로 링크된 Go 코드.** 이 실행 파일은 Go 표준 라이브러리와 https://github.com/cli/cli/blob/v2.107.0/go.mod 에 적힌 모듈(위에서 올린 버전 포함)을 링크한다. 각 모듈의 라이선스는 그 모듈의 소스에 있다. 링크한 모듈과 버전은 실행 파일에 기록되어 있어, 이미지 밖의 Go로 `go version -m <실행 파일>`을 실행하면 보인다.
- **대응 소스.** https://github.com/cli/cli/tree/v2.107.0 와 apps/worker/Dockerfile의 `gh` stage(모듈 버전 변경)

### Node.js 26.15.1 (worker, `/usr/local/bin/node`)

- **라이선스.** Node.js는 MIT다. 저작권 표시, 허가문, 함께 링크된 라이브러리(V8, OpenSSL, ICU 등)의 라이선스 전문은 이미지 안 `/usr/local/share/doc/node/LICENSE`에 있다. 실행 파일과 헤더(`/usr/local/include/node`)는 Node.js 프로젝트가 https://nodejs.org/dist/v26.15.1/ 에 배포한 것(sha256 고정)이며 고치지 않았다.
- **대응 소스.** https://github.com/nodejs/node/tree/v26.15.1

### npm 11.21.3 (worker, `/usr/local/lib/node_modules/npm`)

- **라이선스.** npm은 Artistic-2.0이다. 저작권 표시와 전문은 이미지 안 `/usr/local/lib/node_modules/npm/LICENSE`에 있다. npm이 싣는 패키지(`/usr/local/lib/node_modules/npm/node_modules`)는 MIT·ISC·Apache-2.0·BlueOak-1.0.0·BSD-2-Clause·BSD-3-Clause·CC-BY-3.0·CC0-1.0이고, 문구는 각 패키지 폴더에 있다.
- **라이선스 파일이 없는 패키지.** npm이 싣는 것 가운데 아래는 라이선스 파일이 없다. images.yml이 이미지마다 이 목록이 맞는지 확인한다. ISC의 허가문은 이미지 안 `/usr/local/share/doc/node/LICENSE`에, Apache-2.0 전문은 `/usr/share/common-licenses/Apache-2.0`에 있다.
  - `@npmcli/agent@4.0.2`: ISC, GitHub Inc., https://github.com/npm/agent
  - `@sigstore/verify@3.1.1`: Apache-2.0, bdehamer@github.com, https://github.com/sigstore/sigstore-js
  - `spdx-exceptions@2.5.0`: CC-BY-3.0(https://creativecommons.org/licenses/by/3.0/), The Linux Foundation, https://github.com/jslicense/spdx-exceptions.json
  - `spdx-license-ids@3.0.23`: CC0-1.0, https://github.com/jslicense/spdx-license-ids
- **대응 소스.** https://github.com/npm/cli/tree/v11.21.3

### Go 1.27.5 (worker, `/usr/local/go`)

- **라이선스.** Go는 BSD-3-Clause다. 저작권 표시와 전문은 이미지 안 `/usr/local/go/LICENSE`에, 특허 허락은 `/usr/local/go/PATENTS`에 있다. Go 프로젝트가 https://go.dev/dl/ 에 배포한 것(sha256 고정)이고, `api`·`doc`·`test` 폴더만 뺐다.
- **대응 소스.** 표준 라이브러리와 도구의 소스가 이미지 안 `/usr/local/go/src`에 함께 있다. 전체 소스는 https://github.com/golang/go/tree/go1.27.5 이다.

### mise 2026.12.21 (worker, `/usr/local/lib/werft/mise`)

- **라이선스.** mise는 MIT다. 저작권 표시와 전문은 이미지 안 `/usr/local/share/doc/mise/LICENSE`에 있다. mise 프로젝트가 https://github.com/jdx/mise/releases/tag/v2026.12.21 에 배포한 실행 파일(sha256 고정)이며 고치지 않았다.
- **정적으로 링크된 Rust 코드.** https://github.com/jdx/mise/blob/v2026.12.21/Cargo.lock 에 적힌 crate를 링크한다. 각 crate의 라이선스는 그 crate의 소스에 있다.
- **대응 소스.** https://github.com/jdx/mise/tree/v2026.12.21

### ripgrep 16.0.0 (worker, `/usr/local/bin/rg`)

- **라이선스.** ripgrep은 MIT 또는 Unlicense다. 저작권 표시와 전문은 이미지 안 `/usr/local/share/doc/ripgrep/`에 있다. ripgrep 프로젝트가 https://github.com/BurntSushi/ripgrep/releases/tag/16.0.0 에 배포한 실행 파일(sha256 고정)이며 고치지 않았다.
- **정적으로 링크된 코드.** musl(MIT)과 https://github.com/BurntSushi/ripgrep/blob/16.0.0/Cargo.lock 에 적힌 crate를 링크한다. 각 crate의 라이선스는 그 crate의 소스에 있다.
- **대응 소스.** https://github.com/BurntSushi/ripgrep/tree/16.0.0

### Sarasa UI J 1.0.44 (worker, `/usr/share/fonts/truetype/sarasa`)

- **라이선스.** SIL Open Font License 1.1이다. Copyright (c) 2015-2025, Renzhi Li (aka. Belleve Invis). Portions Copyright (c) 2016 The Inter Project Authors. Portions Copyright (c) 2014-2021 Adobe Systems Incorporated, with Reserved Font Name 'Source'. Portions Copyright (c) 2012 Google Inc. 저작권 표시와 전문은 이미지 안 `/usr/local/share/doc/sarasa/LICENSE`(https://github.com/be5invis/Sarasa-Gothic/blob/v1.0.44/LICENSE)에 있다. 이 라이선스는 다른 소프트웨어와 함께 나눠 주는 것을 허락하고, 이 글꼴로 만든 문서에는 조건을 걸지 않으므로 PDF에 글꼴을 넣어도 된다. 글꼴만 따로 파는 것은 허락하지 않는다.
- **무엇.** 프로젝트가 v1.0.44 릴리스로 배포한 `SarasaUiJ-TTF-Unhinted` 묶음(sha256 고정)의 Regular와 Bold이며 고치지 않았다.
- **소스.** https://github.com/be5invis/Sarasa-Gothic/tree/v1.0.44

### secret-filter (control-host, worker, egress-proxy)

- **라이선스.** `@94soon/secret-filter`는 MIT다. 전문은 이미지 안 `/app/node_modules/@94soon/secret-filter/dist/LICENSE`에 있다. 비밀 값을 찾는 규칙의 일부는 gitleaks(MIT)에서 왔고 Unicode 자료도 쓴다. 이들과 함께 묶인 구성요소의 고지는 같은 폴더의 `THIRD_PARTY_NOTICES`에 있다.

### Claude Code 실행 파일 (worker)

- **권리와 조건.** `@anthropic-ai/claude-agent-sdk@0.3.358`과 그 플랫폼 빌드가 싣는 `claude` 실행 파일은 오픈소스가 아니다. © Anthropic PBC. All rights reserved. 이용 조건은 Anthropic Commercial Terms of Service(https://www.anthropic.com/legal/commercial-terms)와 Claude Code 법률 고지(https://code.claude.com/docs/en/legal-and-compliance)를 따른다.
- **싣는 방식.** Anthropic이 npm에 게시한 실행 파일을 수정하지 않고 그대로 싣는다. musl 빌드만 이미지에서 뺀다.
- **내장 런타임.** 이 실행 파일은 Bun 1.5.0 런타임을 내장한다. 따라서 JavaScriptCore(LGPL-2.1)도 정적으로 링크되어 있다. images.yml이 worker 이미지(linux/amd64, linux/arm64)마다 실행 파일 안의 `Bun v<버전>` 표시로 이 버전을 확인한다.

## 배포 조건이 붙은 구성요소

허용 목록(MIT·Apache-2.0·BSD 계열·ISC 등) 밖의 라이선스다. 각각 스크립트의 `REVIEWED`에 검토 사유가 있다.

- `@anthropic-ai/claude-agent-sdk@0.3.358` (SEE LICENSE IN README.md): Anthropic 독점 소프트웨어다(패키지 LICENSE.md: © Anthropic PBC. All rights reserved). Anthropic Commercial Terms와 Claude Code를 제품에 싣는 조건을 따른다(위 "Claude Code 실행 파일" 절). worker 이미지에만 들어간다.
- `@anthropic-ai/claude-agent-sdk-linux-arm64@0.3.358` (SEE LICENSE IN LICENSE.md): 위 SDK가 싣는 플랫폼별 Claude Code 실행 파일이고, 조건도 같다. 수정하지 않고 그대로 싣는다. musl 빌드는 worker Dockerfile이 지운다.
- `@anthropic-ai/claude-agent-sdk-linux-x64@0.3.358` (SEE LICENSE IN LICENSE.md): 위 SDK가 싣는 플랫폼별 Claude Code 실행 파일이고, 조건도 같다. 수정하지 않고 그대로 싣는다. musl 빌드는 worker Dockerfile이 지운다.

Apache-2.0 패키지가 NOTICE 파일을 싣고 있으면 그 전문을 아래 "NOTICE 전문"에 옮긴다.

## npm 패키지 (production closure)

| 패키지 | 버전 | 라이선스 | 이미지 |
|---|---|---|---|
| @94soon/secret-filter | 0.4.0 | MIT | control-host, worker, egress-proxy |
| @anthropic-ai/claude-agent-sdk | 0.3.358 | SEE LICENSE IN README.md | worker |
| @anthropic-ai/claude-agent-sdk-linux-arm64 | 0.3.358 | SEE LICENSE IN LICENSE.md | worker |
| @anthropic-ai/claude-agent-sdk-linux-x64 | 0.3.358 | SEE LICENSE IN LICENSE.md | worker |
| @anthropic-ai/sdk | 0.125.0 | MIT | worker |
| @asteasolutions/zod-to-openapi | 9.1.0 | MIT | control-host |
| @aws-sdk/checksums | 3.1001.0 | Apache-2.0 | control-host, worker |
| @aws-sdk/client-kms | 3.1131.0 | Apache-2.0 | control-host |
| @aws-sdk/client-s3 | 3.1131.0 | Apache-2.0 | control-host, worker |
| @aws-sdk/core | 3.978.0 | Apache-2.0 | control-host, worker |
| @aws-sdk/core | 3.978.1 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-env | 3.972.71 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-env | 3.972.72 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-http | 3.972.73 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-http | 3.972.74 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-ini | 3.973.16 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-ini | 3.973.17 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-login | 3.972.78 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-login | 3.972.79 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-node | 3.972.83 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-node | 3.972.84 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-process | 3.972.71 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-process | 3.972.72 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-sso | 3.973.15 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-sso | 3.973.16 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-web-identity | 3.972.77 | Apache-2.0 | control-host, worker |
| @aws-sdk/credential-provider-web-identity | 3.972.78 | Apache-2.0 | control-host, worker |
| @aws-sdk/middleware-sdk-s3 | 3.972.76 | Apache-2.0 | control-host, worker |
| @aws-sdk/nested-clients | 3.997.45 | Apache-2.0 | control-host, worker |
| @aws-sdk/nested-clients | 3.997.46 | Apache-2.0 | control-host, worker |
| @aws-sdk/signature-v4-multi-region | 3.996.46 | Apache-2.0 | control-host, worker |
| @aws-sdk/signature-v4-multi-region | 3.996.47 | Apache-2.0 | control-host, worker |
| @aws-sdk/token-providers | 3.1129.0 | Apache-2.0 | control-host, worker |
| @aws-sdk/token-providers | 3.1138.0 | Apache-2.0 | control-host, worker |
| @aws-sdk/types | 3.974.5 | Apache-2.0 | control-host, worker |
| @aws-sdk/types | 3.974.6 | Apache-2.0 | control-host, worker |
| @aws-sdk/xml-builder | 3.972.40 | Apache-2.0 | control-host, worker |
| @aws-sdk/xml-builder | 3.972.41 | Apache-2.0 | control-host, worker |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 | control-host, worker |
| @babel/runtime | 7.29.7 | MIT | worker |
| @floating-ui/core | 1.8.0 | MIT | control-host |
| @floating-ui/dom | 1.8.0 | MIT | control-host |
| @floating-ui/react-dom | 2.1.9 | MIT | control-host |
| @floating-ui/utils | 0.2.12 | MIT | control-host |
| @hono/node-server | 2.1.1 | MIT | worker |
| @hono/zod-openapi | 1.6.3 | MIT | control-host |
| @hono/zod-validator | 0.9.1 | MIT | control-host |
| @modelcontextprotocol/sdk | 1.32.1 | MIT | worker |
| @octokit/auth-app | 8.3.1 | MIT | control-host |
| @octokit/auth-oauth-app | 9.0.5 | MIT | control-host |
| @octokit/auth-oauth-device | 8.0.5 | MIT | control-host |
| @octokit/auth-oauth-user | 6.0.4 | MIT | control-host |
| @octokit/auth-token | 6.0.0 | MIT | control-host |
| @octokit/core | 7.0.8 | MIT | control-host |
| @octokit/endpoint | 11.0.5 | MIT | control-host |
| @octokit/graphql | 9.0.5 | MIT | control-host |
| @octokit/oauth-authorization-url | 8.0.0 | MIT | control-host |
| @octokit/oauth-methods | 6.0.5 | MIT | control-host |
| @octokit/openapi-types | 28.0.0 | MIT | control-host |
| @octokit/openapi-types | 29.0.1 | MIT | control-host |
| @octokit/plugin-retry | 8.1.1 | MIT | control-host |
| @octokit/plugin-throttling | 11.0.5 | MIT | control-host |
| @octokit/request | 10.0.16 | MIT | control-host |
| @octokit/request-error | 7.1.2 | MIT | control-host |
| @octokit/types | 17.0.0 | MIT | control-host |
| @octokit/types | 18.0.0 | MIT | control-host |
| @opentelemetry/api | 1.9.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/api-logs | 0.223.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/core | 2.12.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/otlp-transformer | 0.223.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/resources | 2.12.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/sdk-logs | 0.223.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/sdk-metrics | 2.12.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/sdk-trace | 2.12.0 | Apache-2.0 | control-host, worker |
| @opentelemetry/semantic-conventions | 1.45.0 | Apache-2.0 | control-host, worker |
| @radix-ui/primitive | 1.1.7 | MIT | control-host |
| @radix-ui/react-arrow | 1.1.15 | MIT | control-host |
| @radix-ui/react-checkbox | 1.3.11 | MIT | control-host |
| @radix-ui/react-collection | 1.1.15 | MIT | control-host |
| @radix-ui/react-compose-refs | 1.1.5 | MIT | control-host |
| @radix-ui/react-context | 1.2.2 | MIT | control-host |
| @radix-ui/react-dialog | 1.1.23 | MIT | control-host |
| @radix-ui/react-direction | 1.1.4 | MIT | control-host |
| @radix-ui/react-dismissable-layer | 1.1.19 | MIT | control-host |
| @radix-ui/react-focus-guards | 1.1.6 | MIT | control-host |
| @radix-ui/react-focus-scope | 1.1.16 | MIT | control-host |
| @radix-ui/react-id | 1.1.4 | MIT | control-host |
| @radix-ui/react-popover | 1.1.23 | MIT | control-host |
| @radix-ui/react-popper | 1.3.7 | MIT | control-host |
| @radix-ui/react-portal | 1.1.17 | MIT | control-host |
| @radix-ui/react-presence | 1.1.10 | MIT | control-host |
| @radix-ui/react-primitive | 2.1.10 | MIT | control-host |
| @radix-ui/react-radio-group | 1.4.7 | MIT | control-host |
| @radix-ui/react-roving-focus | 1.1.19 | MIT | control-host |
| @radix-ui/react-slot | 1.3.3 | MIT | control-host |
| @radix-ui/react-switch | 1.3.7 | MIT | control-host |
| @radix-ui/react-tabs | 1.1.21 | MIT | control-host |
| @radix-ui/react-use-callback-ref | 1.1.4 | MIT | control-host |
| @radix-ui/react-use-controllable-state | 1.2.6 | MIT | control-host |
| @radix-ui/react-use-effect-event | 0.0.5 | MIT | control-host |
| @radix-ui/react-use-is-hydrated | 0.1.3 | MIT | control-host |
| @radix-ui/react-use-layout-effect | 1.1.4 | MIT | control-host |
| @radix-ui/react-use-rect | 1.1.4 | MIT | control-host |
| @radix-ui/react-use-size | 1.1.4 | MIT | control-host |
| @radix-ui/rect | 1.1.3 | MIT | control-host |
| @smithy/core | 3.34.1 | Apache-2.0 | control-host, worker |
| @smithy/core | 3.35.0 | Apache-2.0 | control-host, worker |
| @smithy/credential-provider-imds | 4.5.2 | Apache-2.0 | control-host, worker |
| @smithy/fetch-http-handler | 5.8.0 | Apache-2.0 | control-host, worker |
| @smithy/node-http-handler | 4.12.1 | Apache-2.0 | control-host, worker |
| @smithy/signature-v4 | 5.7.3 | Apache-2.0 | control-host, worker |
| @smithy/types | 4.18.0 | Apache-2.0 | control-host, worker |
| @smithy/types | 4.19.0 | Apache-2.0 | control-host, worker |
| @stablelib/base64 | 1.0.1 | MIT | worker |
| accepts | 2.0.0 | MIT | worker |
| ajv | 8.20.0 | MIT | worker |
| ajv-formats | 3.0.1 | MIT | worker |
| aria-hidden | 1.2.6 | MIT | control-host |
| before-after-hook | 4.0.0 | Apache-2.0 | control-host |
| body-parser | 2.4.0 | MIT | worker |
| bottleneck | 2.19.5 | MIT | control-host |
| bowser | 2.14.1 | MIT | control-host, worker |
| bytes | 3.1.2 | MIT | worker |
| call-bind-apply-helpers | 1.0.2 | MIT | worker |
| call-bound | 1.0.4 | MIT | worker |
| character-entities | 2.0.2 | MIT | control-host |
| class-variance-authority | 0.7.1 | Apache-2.0 | control-host |
| clsx | 2.1.1 | MIT | control-host |
| content-disposition | 1.1.0 | MIT | worker |
| content-type | 1.0.5 | MIT | worker |
| content-type | 2.1.0 | MIT | worker |
| content-type | 3.1.1 | MIT | control-host |
| cookie | 0.7.2 | MIT | worker |
| cookie-signature | 1.2.2 | MIT | worker |
| cors | 2.8.6 | MIT | worker |
| cross-spawn | 7.1.2 | MIT | worker |
| csstype | 3.2.3 | MIT | control-host |
| debug | 4.4.3 | MIT | control-host, worker |
| decode-named-character-reference | 1.3.0 | MIT | control-host |
| depd | 2.0.0 | MIT | worker |
| dequal | 2.0.3 | MIT | control-host |
| detect-node-es | 1.1.0 | MIT | control-host |
| devlop | 1.1.0 | MIT | control-host |
| drizzle-orm | 0.45.2 | Apache-2.0 | control-host |
| dunder-proto | 1.0.1 | MIT | worker |
| ee-first | 1.1.1 | MIT | worker |
| encodeurl | 2.0.0 | MIT | worker |
| entities | 9.0.0 | BSD-2-Clause | control-host |
| es-define-property | 1.0.1 | MIT | worker |
| es-errors | 1.3.0 | MIT | worker |
| es-object-atoms | 1.1.2 | MIT | worker |
| escape-html | 1.0.3 | MIT | worker |
| etag | 1.8.1 | MIT | worker |
| eventsource | 3.0.7 | MIT | worker |
| eventsource-parser | 3.1.1 | MIT | worker |
| express | 5.2.1 | MIT | worker |
| express-rate-limit | 8.7.0 | MIT | worker |
| fast-deep-equal | 3.1.3 | MIT | worker |
| fast-sha256 | 1.3.0 | Unlicense | worker |
| fast-uri | 3.1.7 | BSD-3-Clause | worker |
| finalhandler | 2.1.1 | MIT | worker |
| forwarded | 0.2.0 | MIT | worker |
| fresh | 2.0.0 | MIT | worker |
| function-bind | 1.1.2 | MIT | worker |
| get-intrinsic | 1.3.0 | MIT | worker |
| get-nonce | 1.0.1 | MIT | control-host |
| get-proto | 1.0.1 | MIT | worker |
| gopd | 1.2.0 | MIT | worker |
| has-symbols | 1.1.0 | MIT | worker |
| hasown | 2.0.4 | MIT | worker |
| highlight.js | 11.12.0 | BSD-3-Clause | control-host |
| hono | 4.13.26 | MIT | control-host, worker |
| http-errors | 2.0.1 | MIT | worker |
| iconv-lite | 0.7.3 | MIT | worker |
| inherits | 2.0.4 | ISC | worker |
| ip-address | 10.7.0 | MIT | worker |
| ipaddr.js | 1.9.1 | MIT | worker |
| is-promise | 4.0.0 | MIT | worker |
| isexe | 2.0.0 | ISC | worker |
| jose | 6.2.12 | MIT | worker |
| json-schema-to-ts | 3.1.1 | MIT | worker |
| json-schema-traverse | 1.0.0 | MIT | worker |
| json-schema-typed | 8.0.2 | BSD-2-Clause | worker |
| json-with-bigint | 3.5.12 | MIT | control-host |
| lucide-react | 1.53.0 | ISC | control-host |
| math-intrinsics | 1.1.0 | MIT | worker |
| media-typer | 1.1.1 | MIT | worker |
| merge-descriptors | 2.0.0 | MIT | worker |
| micromark | 4.0.3 | MIT | control-host |
| micromark-core-commonmark | 2.0.4 | MIT | control-host |
| micromark-factory-destination | 2.0.1 | MIT | control-host |
| micromark-factory-label | 2.0.1 | MIT | control-host |
| micromark-factory-space | 2.1.0 | MIT | control-host |
| micromark-factory-title | 2.0.1 | MIT | control-host |
| micromark-factory-whitespace | 2.0.1 | MIT | control-host |
| micromark-util-character | 2.1.1 | MIT | control-host |
| micromark-util-chunked | 2.0.1 | MIT | control-host |
| micromark-util-classify-character | 2.0.1 | MIT | control-host |
| micromark-util-combine-extensions | 2.0.1 | MIT | control-host |
| micromark-util-decode-numeric-character-reference | 2.0.2 | MIT | control-host |
| micromark-util-edit-map | 1.0.0 | MIT | control-host |
| micromark-util-encode | 2.0.1 | MIT | control-host |
| micromark-util-html-tag-name | 2.0.1 | MIT | control-host |
| micromark-util-normalize-identifier | 2.0.1 | MIT | control-host |
| micromark-util-resolve-all | 2.0.1 | MIT | control-host |
| micromark-util-sanitize-uri | 2.0.1 | MIT | control-host |
| micromark-util-subtokenize | 2.1.0 | MIT | control-host |
| micromark-util-symbol | 2.0.1 | MIT | control-host |
| micromark-util-types | 2.0.3 | MIT | control-host |
| mime-db | 1.54.0 | MIT | worker |
| mime-types | 3.0.2 | MIT | worker |
| ms | 2.1.3 | MIT | control-host, worker |
| negotiator | 1.1.0 | MIT | worker |
| object-assign | 4.1.1 | MIT | worker |
| object-inspect | 1.13.4 | MIT | worker |
| on-finished | 2.4.1 | MIT | worker |
| once | 1.4.0 | ISC | worker |
| openapi-fetch | 0.17.0 | MIT | control-host |
| openapi-typescript-helpers | 0.1.0 | MIT | control-host |
| openapi3-ts | 4.6.1 | MIT | control-host |
| parse5 | 8.1.1 | MIT | control-host |
| parseurl | 1.3.3 | MIT | worker |
| path-key | 3.1.1 | MIT | worker |
| path-to-regexp | 8.4.2 | MIT | worker |
| pg | 8.16.3 | MIT | control-host |
| pg-cloudflare | 1.4.0 | MIT | control-host |
| pg-connection-string | 2.14.0 | MIT | control-host |
| pg-int8 | 1.0.1 | ISC | control-host |
| pg-pool | 3.14.0 | MIT | control-host |
| pg-protocol | 1.16.0 | MIT | control-host |
| pg-types | 2.2.0 | MIT | control-host |
| pgpass | 1.0.5 | MIT | control-host |
| pkce-challenge | 5.0.1 | MIT | worker |
| postgres-array | 2.0.0 | MIT | control-host |
| postgres-bytea | 1.0.1 | MIT | control-host |
| postgres-date | 1.0.7 | MIT | control-host |
| postgres-interval | 1.2.0 | MIT | control-host |
| proxy-addr | 2.0.8 | MIT | worker |
| qs | 6.16.1 | BSD-3-Clause | worker |
| range-parser | 1.3.0 | MIT | worker |
| raw-body | 3.0.2 | MIT | worker |
| react | 19.3.0 | MIT | control-host |
| react-dom | 19.3.0 | MIT | control-host |
| react-remove-scroll | 2.7.2 | MIT | control-host |
| react-remove-scroll-bar | 2.3.8 | MIT | control-host |
| react-style-singleton | 2.2.3 | MIT | control-host |
| require-from-string | 2.0.2 | MIT | worker |
| router | 2.2.0 | MIT | worker |
| safer-buffer | 2.1.2 | MIT | worker |
| scheduler | 0.28.0 | MIT | control-host |
| send | 1.2.1 | MIT | worker |
| serve-static | 2.2.1 | MIT | worker |
| setprototypeof | 1.2.0 | ISC | worker |
| shebang-command | 2.0.0 | MIT | worker |
| shebang-regex | 3.0.0 | MIT | worker |
| side-channel | 1.1.1 | MIT | worker |
| side-channel-list | 1.0.1 | MIT | worker |
| side-channel-map | 1.0.1 | MIT | worker |
| side-channel-weakmap | 1.0.2 | MIT | worker |
| split2 | 4.2.0 | ISC | control-host |
| standardwebhooks | 1.1.1 | MIT | worker |
| statuses | 2.0.2 | MIT | worker |
| tailwind-merge | 3.5.0 | MIT | control-host |
| toad-cache | 3.7.4 | MIT | control-host |
| toidentifier | 1.0.1 | MIT | worker |
| ts-algebra | 2.0.0 | MIT | worker |
| tslib | 2.8.1 | 0BSD | control-host, worker |
| type-is | 2.1.0 | MIT | worker |
| unbash | 6.0.6 | ISC | control-host |
| undici-types | 8.9.0 | MIT | control-host |
| universal-github-app-jwt | 2.2.2 | MIT | control-host |
| universal-user-agent | 7.0.3 | ISC | control-host |
| unpipe | 1.0.0 | MIT | worker |
| use-callback-ref | 1.3.3 | MIT | control-host |
| use-sidecar | 1.1.3 | MIT | control-host |
| vary | 1.1.2 | MIT | worker |
| which | 2.0.2 | ISC | worker |
| wrappy | 1.0.2 | ISC | worker |
| xtend | 4.0.2 | MIT | control-host |
| yaml | 2.9.1 | ISC | control-host, worker |
| zod | 4.6.7 | MIT | control-host, worker, egress-proxy |
| zod-to-json-schema | 3.25.2 | ISC | worker |

## 라이선스 파일이 없는 npm 패키지

아래 패키지는 배포본에 라이선스 파일도 저작권 표시도 싣지 않는다. package.json이 밝힌 라이선스와 author(저작자 표기)·저장소를 적고, 라이선스 전문은 이 절에 대신 싣는다. author는 package.json의 표기일 뿐 확인된 저작권자가 아니다. 실제 저작권 표시는 각 저장소에서 확인해야 한다. images.yml은 이미지의 `/app/node_modules`에서 라이선스 파일이 없는 패키지가 모두 여기에 있는지 확인한다.

- `@aws-sdk/credential-provider-http@3.972.73` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@aws-sdk/credential-provider-http@3.972.74` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@aws-sdk/credential-provider-login@3.972.78` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@aws-sdk/credential-provider-login@3.972.79` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@aws-sdk/nested-clients@3.997.45` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@aws-sdk/nested-clients@3.997.46` (Apache-2.0): AWS SDK for JavaScript Team, https://github.com/aws/aws-sdk-js-v3.git
- `@hono/zod-openapi@1.6.3` (MIT): 저작자 표기 없음, https://github.com/honojs/middleware.git
- `@hono/zod-validator@0.9.1` (MIT): 저작자 표기 없음, https://github.com/honojs/middleware.git
- `drizzle-orm@0.45.2` (Apache-2.0): Drizzle Team, https://github.com/drizzle-team/drizzle-orm.git
- `pg-types@2.2.0` (MIT): Brian M. Carlson, git://github.com/brianc/node-pg-types.git
- `pgpass@1.0.5` (MIT): Hannes Hörl, https://github.com/hoegaarden/pgpass.git
- `react-remove-scroll-bar@2.3.8` (MIT): Anton Korzunov, https://github.com/theKashey/react-remove-scroll-bar
- `standardwebhooks@1.1.1` (MIT): Standard Webhooks, https://github.com/standard-webhooks/standard-webhooks

### MIT 전문

위 MIT 패키지의 허락 조건이다. "<저작권자>"는 각 패키지의 저작권자이며, 위 목록의 author는 그 표기다.

```text
MIT License

Copyright (c) <저작권자>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Apache-2.0 전문

이미지 안 `/usr/share/common-licenses/Apache-2.0`에 있다(Debian base-files). https://www.apache.org/licenses/LICENSE-2.0 과 같은 글이다.

## 저장소에 옮겨 온 외부 데이터

### AffectUI 무료 컴포넌트 (`apps/web/src/vendor/affectui/free/`)

- **출처.** AffectUI가 MIT로 공개한 무료 컴포넌트. 지금은 옮겨 온 파일이 없다.
- **라이선스.** MIT. 첫 조각을 들일 때 upstream LICENSE 원문을 저작권 줄까지 그대로 `apps/web/src/vendor/affectui/free/LICENSE`에 복사한다.
- **쓰임.** 그대로 옮긴 파일은 위 폴더에 두며, 웹 콘솔이 import하면 control-host 이미지의 웹 bundle에 들어간다. Radix와 werft 토큰으로 다시 짠 파일은 packages/ui에 둘 수 있고, 파일 머리에 이 LICENSE를 가리키는 고지 한 줄을 둔다.

### 패키지 보안 목록 (`package-advisories-v1.gz`, control-host와 egress-proxy)

악성으로 알려진 패키지 버전과, 심각·높음 취약점을 고친 버전의 목록이다. 이미지에 들어가고, 설치한 Werft가 6시간마다 새것을 받는다. OSV(https://osv.dev)가 내는 파일에서 패키지 이름, 버전, 권고 번호만 뽑아 만든다. 줄마다 권고 번호가 있어 어디서 온 것인지 알 수 있다.

- `MAL-`: OpenSSF Malicious Packages, Apache-2.0, https://github.com/ossf/malicious-packages
- `GHSA-`: GitHub Advisory Database, CC BY 4.0(https://creativecommons.org/licenses/by/4.0/), https://github.com/github/advisory-database
- OSV가 함께 싣는 PyPI Advisory Database(https://github.com/pypa/advisory-database)와 Go Vulnerability Database(https://github.com/golang/vulndb)도 CC BY 4.0이다.

### 도구 버전 목록 (`tool-versions-v1.gz`, control-host와 egress-proxy)

세션이 저장소에 적힌 버전대로 쓸 수 있는 도구의 버전, 파일 이름, sha256, 공개된 때의 목록이다. nodejs.org와 각 도구의 GitHub 릴리스가 공개한 값만 뽑아 만들고, 도구의 파일은 담지 않는다. 이미지에 들어가고, 설치한 Werft가 6시간마다 새것을 받는다.

### 받는 파일 목록 (`fetched-files-v1.gz`, control-host와 egress-proxy)

공개 패키지를 설치할 때 등록소 밖에서 받는 파일의 주소와 sha256의 목록이다. Werft가 직접 받아 만들고, 파일은 담지 않는다. 이미지에 들어가고, 설치한 Werft가 6시간마다 새것을 받는다.

## 로고와 상표

웹 콘솔에 보이는 아래 로고는 각 회사의 상표이고, 그 회사의 것이다. Werft의 라이선스는 이 로고를 쓰는 권리까지 주지 않는다. Werft는 이 회사들과 제휴하거나 이 회사들의 보증을 받은 제품이 아니다.

- 연결한 서비스를 가리키는 로고(`packages/ui/src/patterns/brand-marks.tsx`): Slack, GitHub, Google Drive
- 모델을 만든 회사를 가리키는 로고(`packages/ui/src/patterns/model-makers/`): Anthropic, OpenAI, Google. 모델 이름 옆에만 쓴다.

## NOTICE 전문

없음.
