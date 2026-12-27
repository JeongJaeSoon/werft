/**
 * Fails when a pull request body names no 94S ticket, or when the pull request
 * changes the product and neither adds a changelog fragment nor says that
 * there is nothing to write. Bot authors and the release pull request, which
 * collects the fragments, are exempt.
 *
 * usage: PR_BODY=<body> PR_AUTHOR_TYPE=<user.type> PR_AUTHOR_LOGIN=<user.login> \
 *          PR_HEAD=<head repository>:<head branch> GH_REPO=<this repository> \
 *          bun .github/scripts/pr-ticket-ref.ts <changed paths...>
 * exit:  0 exempt, or the body and the changes are complete; 1 not
 */

const TICKET_REF = /\b(?:fixes|part of|refs) 94S-\d+\b/i;
const NOTHING_TO_WRITE = /^변경 기록: *없음 *\([^)\n]*[^)\s][^)\n]*\)/m;

export function hasTicketRef(body: string): boolean {
  return TICKET_REF.test(body);
}

export function isBotAuthor(type: string, login: string): boolean {
  return type === "Bot" || login.endsWith("[bot]");
}

/** Whether an installation runs this file: no test, no document. */
export const isProduct = (path: string) =>
  /^(apps|packages|deploy|infra)\//.test(path) &&
  !/^(apps\/docs|packages\/testkit)\//.test(path) &&
  !/\.test\.|\.mdx?$|\/(tests?|testing|e2e|__\w+__)\//.test(path);

/** What a person has to put right, one line each. */
export function problems(body: string, changed: string[]): string[] {
  const found: string[] = [];
  if (!hasTicketRef(body)) {
    found.push(
      "PR body needs a line like `Fixes 94S-123`, `Part of 94S-123` or `Refs 94S-123`.",
    );
  }
  const product = changed.find(isProduct);
  if (
    product !== undefined &&
    !changed.some((path) => /^changelog\.d\/(?!README\.md$)/.test(path)) &&
    !NOTHING_TO_WRITE.test(body)
  ) {
    found.push(
      `제품 코드(${product})를 바꾸는데 변경 기록 조각이 없습니다. changelog.d/<티켓>.md를 더하거나, 적을 것이 없으면 PR 본문에 \`변경 기록: 없음 (까닭)\`을 씁니다.`,
    );
  }
  return found;
}

if (import.meta.main) {
  const env = (name: string) => process.env[name] ?? "";
  if (isBotAuthor(env("PR_AUTHOR_TYPE"), env("PR_AUTHOR_LOGIN"))) {
    console.log("bot PR이라 티켓 검사 생략");
  } else if (env("PR_HEAD") === `${env("GH_REPO")}:release/next`) {
    console.log("릴리스 PR이라 티켓 검사 생략");
  } else {
    const found = problems(env("PR_BODY"), process.argv.slice(2));
    for (const problem of found) console.error(`::error::${problem}`);
    if (found.length > 0) process.exit(1);
  }
}
