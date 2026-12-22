import { permissionMatrix } from "../packages/platform/src/access-control/permission-policy.ts";

console.log("# 워크스페이스 권한 매트릭스\n");
console.log(
  "역할과 범위는 요청에 필요한 조건입니다. 대상의 소속, 세션 공유, 채널과 승인자 조건은 요청마다 확인합니다.\n",
);
console.log(
  "| 동작 | 기본 역할 | 범위 | 에이전트 관리자 | Primary Owner 전용 | 공유 밖 사유 필요 | 할당 가능 | 판정 |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
const mark = (yes: boolean) => (yes ? "예" : "—");
for (const row of permissionMatrix) {
  const cells = [
    row.action,
    row.roles.join(", ") || "—",
    row.scope ?? "—",
    row.agent_inside ? "예(담당 팀 포함)" : mark(row.agent_admin),
    mark(row.primary_owner),
    mark(row.outside_share),
    mark(row.assignable),
    row.check,
  ];
  console.log(`| ${cells.join(" | ")} |`);
}
