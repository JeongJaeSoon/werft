/**
 * Fails when a pull request changes the product and neither adds a changelog
 * fragment nor says that there is nothing to write. The dependency bot needs
 * none, nor does the release pull request, which collects the fragments.
 *
 * usage: PR_BODY=<body> PR_AUTHOR_TYPE=<user.type> PR_AUTHOR_LOGIN=<user.login> \
 *          PR_HEAD=<head repository>:<head branch> GH_REPO=<this repository> \
 *          bun .github/scripts/changelog-fragment.ts <lines of git diff --name-status...>
 * exit:  0 there is a fragment, or none is needed; 1 not
 */

const NOTHING_TO_WRITE = /^변경 기록: *없음 *\([^)\n]*[^)\s][^)\n]*\)/m;
/** What GitHub does not show, one left open too. */
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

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
        `변경 기록이 빠졌습니다. 제품 코드(${product})를 바꾸는 PR입니다. changelog.d/<티켓이나 PR 번호>.md를 더하거나, 적을 것이 없으면 PR 본문에 \`변경 기록: 없음 (까닭)\`을 씁니다. 본문을 고치면 저절로 다시 봅니다.`,
      ];
}

if (import.meta.main) {
  const env = (name: string) => process.env[name] ?? "";
  const author = [env("PR_AUTHOR_TYPE"), env("PR_AUTHOR_LOGIN")] as const;
  if (env("PR_HEAD") === `${env("GH_REPO")}:release/next`) {
    console.log("릴리스 PR이라 변경 기록 검사 생략");
  } else if (!isDependencyBot(...author)) {
    const found = fragmentProblems(env("PR_BODY"), process.argv.slice(2));
    for (const problem of found) console.error(`::error::${problem}`);
    if (found.length > 0) process.exit(1);
  }
}
