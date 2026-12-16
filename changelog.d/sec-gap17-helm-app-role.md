### 보안

- **Kubernetes(chart) 설치의 앱이 표의 주인이 아니라 행 권한만 가진 role `werft_app`으로 DB에 붙는다.** 전에는 migrate Job과 앱(api·scheduler·reconciler·slack·metrics·CronJob·끊긴 turn hook)이 같은 Secret 키 `DATABASE_URL`을 받아, 앱을 거쳐 DB에 닿은 SQL이 표를 바꾸거나 지우고 감사 행(`authz_decisions`, `tool_call_audits`, `receipts`)을 지우거나 고칠 수 있었다. 이제 앱은 새 Secret 키 `APP_DATABASE_URL`을 자기 `DATABASE_URL`로 받고, `DATABASE_URL`은 migrate와 업그레이드 전 검사만 쓴다. migrate는 migration 뒤 매번 Compose와 같은 권한을 `werft_app`에 준다. Compose 설치는 달라지는 것이 없다.

### 운영자가 할 일

- **깨지는 업그레이드 안내: Kubernetes(chart) 설치는 올리기 전에 role `werft_app`을 만들고 Secret에 `APP_DATABASE_URL`을 더한다.** 값이 없으면 migrate Job이 `APP_DATABASE_URL is required`로 실패해 업그레이드가 멈추고, 앞선 release가 그대로 돈다.
  - DBA가 `CREATE ROLE werft_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '<app-password>'`로 만든다. 비밀번호는 영문, 숫자, `.` `_` `~` `-`만 쓰고(`openssl rand -hex 16`) `DATABASE_URL`의 비밀번호와 다르게 한다. 다른 role의 구성원으로 두지 않고 role 설정도 두지 않는다.
  - Secret에 `APP_DATABASE_URL=postgresql://werft_app:<app-password>@<host>:5432/<db>`(host와 DB는 `DATABASE_URL`과 같음)를 더한다. External Secrets를 쓰면 저장소 항목에 같은 이름의 속성을 더한다.
  - `DATABASE_URL`의 role이 superuser가 아니면 migrate는 `werft_app`을 만들거나 바꾸지 않고, 이 role이 없거나 `SUPERUSER`·`CREATEROLE`·`CREATEDB`·`REPLICATION`·`BYPASSRLS` 가운데 하나를 가졌거나 다른 role의 구성원이거나 설정을 저장해 두었으면 그 이름을 대며 멈춘다. DBA가 고친 뒤 다시 올린다. 절차는 Kubernetes 업그레이드 문서의 준비물과 DB 레퍼런스의 "앱이 DB에 붙는 role"에 있다.
  - migrate는 권한을 준 끝에 `werft_app`이 실제로 가진 권한을 서버에 물어, 허용 밖의 것이 있으면 객체·권한 이름과 DBA가 실행할 `REVOKE` 문을 대며 멈춘다. 허용 밖은 `public`·`drizzle` schema의 일반·분할 표의 `TRUNCATE`·`TRIGGER`·`REFERENCES`(열 하나에 준 `REFERENCES` 포함), 감사 표의 `DELETE`, `drizzle` 표의 쓰기(열 하나에 준 `INSERT`·`UPDATE` 포함), `public`·`drizzle` schema와 DB의 `CREATE`, `werft_app`이 주인인 객체다. 다른 schema, view와 foreign table, large object의 권한은 보지 않는다. 그래서 `werft_app`에 손으로 권한을 준 기존 설치(다른 role이 준 `TRUNCATE`, DB의 `CREATE`, `werft_app`이 만든 표 등)는 업그레이드가 멈춘다. 메시지의 문장을 DBA가 실행한 뒤 다시 올린다. 다른 role이 준 권한은 그 role로 `SET ROLE`한 뒤 `REVOKE`해야 거둬진다(메시지가 순서를 적는다). 그 권한을 `PUBLIC`이 가졌으면 `REVOKE … FROM PUBLIC`으로 거둔다.
  - 운영자 CLI(`kubectl exec`로 api Pod에서 돌리는 `keys`·`grants`·`settings` 등)도 이제 `werft_app`으로 붙는다. Compose와 같다.
  - 앞선 release로 되돌리면 앱은 다시 `DATABASE_URL`로 붙는다. `werft_app`과 그 권한은 남지만 쓰이지 않는다.
