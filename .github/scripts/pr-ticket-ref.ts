/**
 * Fails when a pull request body names no 94S ticket, or when the pull request
 * changes the product and neither adds a changelog fragment nor says that
 * there is nothing to write. A bot needs no ticket, the dependency bot no
 * fragment either, and the release pull request, which collects the
 * fragments, neither.
 *
 * usage: PR_BODY=<body> PR_AUTHOR_TYPE=<user.type> PR_AUTHOR_LOGIN=<user.login> \
 *          PR_HEAD=<head repository>:<head branch> GH_REPO=<this repository> \
 *          bun .github/scripts/pr-ticket-ref.ts <lines of git diff --name-status...>
 * exit:  0 the body and the changes are complete, or need not be; 1 not
 */

const TICKET_REF = /\b(?:fixes|part of|refs) 94S-\d+\b/i;
const NOTHING_TO_WRITE = /^변경 기록: *없음 *\([^)\n]*[^)\s][^)\n]*\)/m;
/** What GitHub does not show, one left open too. */
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

export function hasTicketRef(body: string): boolean {
  return TICKET_REF.test(body);
}

export function isBotAuthor(type: string, login: string): boolean {
  return type === "Bot" || login.endsWith("[bot]");
}

/** .github/dependabot.yml's. No other bot updates dependencies here. */
export const isDependencyBot = (type: string, login: string) =>
  type === "Bot" && login === "dependabot[bot]";

/**
 * Whether an installation runs this file: no test, no document. The scripts
 * are those the single-server bundle carries (test-ops-bundle.sh).
 */
export const isProduct = (path: string) =>
  /^scripts\/(test-ops\.sh|prepare-xfs\.sh|lib\/(backup-lib\.sh|test-ops\.ts))$/.test(
    path,
  ) ||
  (/^(apps|packages|deploy|infra)\//.test(path) &&
    !/^(apps\/docs|packages\/testkit)\//.test(path) &&
    !/\.test\.|\.mdx?$|\/(tests?|testing|e2e|__\w+__)\//.test(path));

export function ticketProblems(body: string): string[] {
  return hasTicketRef(body)
    ? []
    : [
        "PR body needs a line like `Fixes 94S-123`, `Part of 94S-123` or `Refs 94S-123`.",
      ];
}

/** `changes` are lines of `git diff --name-status`: "A\tpath". */
export function fragmentProblems(body: string, changes: string[]): string[] {
  const product = changes
    .map((line) => line.split("\t")[1] ?? "")
    .find(isProduct);
  return product === undefined ||
    changes.some((line) => /^A\tchangelog\.d\/(?!README\.md$)/.test(line)) ||
    NOTHING_TO_WRITE.test(body.replace(COMMENT, ""))
    ? []
    : [
        `제품 코드(${product})를 바꾸는데 새 변경 기록 조각이 없습니다. changelog.d/<티켓>.md를 더하거나, 적을 것이 없으면 PR 본문에 \`변경 기록: 없음 (까닭)\`을 씁니다.`,
      ];
}

if (import.meta.main) {
  const env = (name: string) => process.env[name] ?? "";
  const author = [env("PR_AUTHOR_TYPE"), env("PR_AUTHOR_LOGIN")] as const;
  if (env("PR_HEAD") === `${env("GH_REPO")}:release/next`) {
    console.log("릴리스 PR이라 티켓 검사 생략");
  } else {
    const found: string[] = [];
    if (isBotAuthor(...author)) console.log("bot PR이라 티켓 검사 생략");
    else found.push(...ticketProblems(env("PR_BODY")));
    if (!isDependencyBot(...author)) {
      found.push(...fragmentProblems(env("PR_BODY"), process.argv.slice(2)));
    }
    for (const problem of found) console.error(`::error::${problem}`);
    if (found.length > 0) process.exit(1);
  }
}
