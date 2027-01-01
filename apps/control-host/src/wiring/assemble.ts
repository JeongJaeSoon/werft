/** What the features added so far give, each built from those before it. */
export type Assembly<Parts extends object> = {
  add<Given extends object | void>(
    feature: (parts: Parts) => Given | Promise<Given>,
  ): Assembly<Parts & (Given extends object ? Given : unknown)>;
  ready: Promise<Parts>;
};

/**
 * Builds the features one after another, in the order they are added. A
 * feature names in its own parameter what it takes, so taking one thing more
 * changes that feature's file alone.
 */
export function assemble<Parts extends object>(
  ready: Promise<Parts>,
): Assembly<Parts> {
  return {
    ready,
    add: (feature) =>
      assemble(
        ready.then(async (parts) => ({
          ...parts,
          ...(await feature(parts)),
        })) as never,
      ),
  };
}
