# 아직 공개하지 않은 문서

이 폴더의 글이 설명하는 방식은 진짜 AWS에서 아직 확인하지 않았습니다. 시험용 KMS로만 확인했습니다.

문서 사이트는 `apps/docs/content/docs`만 읽습니다. 이 폴더의 글은 빌드에 들어가지 않아 메뉴, 검색, 주소, `llms.txt`에 나오지 않습니다. 공개한 문서에서 이 폴더의 글로 링크하지 않습니다.

`docs/` 아래의 경로는 공개할 때의 경로와 같습니다. `tests/docs-unpublished.test.ts`가 형식과 링크를 공개 문서와 같은 기준으로 봅니다.

## `encryption-key` (암호화 키를 두는 곳)

공개할 때 한 PR에서 아래를 모두 합니다.

1. `docs/run-server/self-hosting/encryption-key{,.en,.ja}.mdx`를 `apps/docs/content/docs/run-server/self-hosting/`으로 옮깁니다.
2. 그 폴더의 `meta.json`, `meta.en.json`, `meta.ja.json`에서 `"backup-and-restore"` 다음에 `"encryption-key"`를 넣습니다.
3. `upgrade-compose`와 `upgrade-kubernetes`의 "되돌리기" 절에 세 언어로 한 줄을 더합니다.
   - ko: `암호화 키를 AWS KMS로 옮긴 설치는 되돌리기 전에 같은 명령으로 [키를 먼저 옮긴다](/run-server/self-hosting/encryption-key#앞선-판으로-되돌리기).`
   - en: `An installation whose encryption key is in AWS KMS [moves the key back first](/run-server/self-hosting/encryption-key#앞선-판으로-되돌리기) with the same command.`
   - ja: `暗号化キーを AWS KMS に移した設置は、戻す前に同じコマンドで[キーを先に移します](/run-server/self-hosting/encryption-key#앞선-판으로-되돌리기)。`
4. `kubernetes`와 `single-server`의 `PLATFORM_SECRET_KEY` 줄에서 이 문서로 링크합니다.
5. `apps/control-host/src/wiring/secret-box.ts`의 `PLATFORM_SECRET_KEY is required` 글에 KMS 키의 주소도 받는다고 더합니다.
6. `apps/control-host/src/cli/master-key-rewrap.ts`의 `USAGE`에서 `Each file holds one key, 64 hex characters`를 고칩니다. 파일에는 64자 16진수 키나 KMS 키의 주소가 들어갑니다. 5의 글과 이 글이 두 모양을 함께 보입니다.
7. AI 모델 화면의 키 서비스 안내(`apps/web/src/components/installation-notices.tsx`의 `KeyServiceNotice`) 끝에 이 문서로 가는 링크를 답니다. 같은 파일의 디스크 안내(`DiskQuotaNotice`)와 같은 모양입니다.
8. 이 문서의 "설정에서 어드민에게 까닭이 보인다"를 "현황의 볼 일과 AI 모델 화면에서 어드민에게 이유가 보인다"로 고칩니다. en, ja도 같이 고칩니다.
9. 이 절과 `tests/docs-unpublished.test.ts`를 지우고, `changelog.d`에 조각을 둡니다.
