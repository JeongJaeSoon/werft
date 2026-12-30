// How a request changes a setting, so that what someone else saved meanwhile
// is not written over: with the values it changes, with what it adds to and
// takes out of a list, or with the revision of what it was decided on.

/** For a request of the first kind: a value left out stays as it is. */
export const namesOne = (body: object): boolean => Object.keys(body).length > 0;
export const NAMES_ONE = { message: "Name at least one value to change" };

/**
 * For one of the second kind that takes the whole list too, as a console
 * older than the two did.
 */
export const listOrChange =
  <Name extends string>(whole: Name, ...changes: Name[]) =>
  (body: { readonly [name in Name]?: unknown }): boolean =>
    (body[whole] !== undefined) !==
    changes.some((name) => body[name] !== undefined);
export const LIST_OR_CHANGE = {
  message: "Name what to add or remove, or the whole list, and not both",
};
