// How a request changes a setting, so that what someone else saved meanwhile
// is not written over: with the values it changes, with what it adds to and
// takes out of a list, or with the revision of what it was decided on.

/**
 * For a request of the first kind: a value left out stays as it is. What was
 * seen (`expected_…`) is none of the values.
 */
export const namesOne = (body: object): boolean =>
  Object.keys(body).some((name) => !name.startsWith("expected_"));
export const NAMES_ONE = { message: "Name at least one value to change" };

/** Said of the field that carries what the sender saw of a value made of several. */
export const EXPECTED =
  "What you last read. When it is not what is saved now, the request answers 409 REVISION_CONFLICT with `details.reason_code` `settings_changed` and changes nothing. A request without it is taken only when it changes nothing.";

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
