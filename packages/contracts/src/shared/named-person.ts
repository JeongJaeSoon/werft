import { z } from "zod";
import { userIdSchema } from "./ids.ts";

/**
 * Where a person's photo is read. Declare it beside the id and name of every
 * person an answer names: the API fills it in wherever a response declares it,
 * so no service sets it.
 */
export const photoUrlSchema = z.string().exactOptional().meta({
  description:
    "The path of the person's photo, `GET /v1/members/{user_id}/photo`. It changes when the photo does. Absent when they have none or are not named here, and from an API older than this field.",
});

/** One person an answer names, for whoever may read that answer. */
export const personSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string(),
    photo_url: photoUrlSchema,
  })
  .strict();

/**
 * Someone the rows of an answer name by id, for whoever may read those rows:
 * their display name and photo, and nothing else of the member list.
 */
export const namedPersonSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string().nullable().meta({
      description: "Null for a person with no display name of their own.",
    }),
    photo_url: photoUrlSchema,
    active: z.boolean().meta({
      description:
        "False once their membership of the workspace, or their account, is disabled.",
    }),
  })
  .strict();
export type NamedPerson = z.infer<typeof namedPersonSchema> & {
  nickname: string;
};

/** The people an answer's rows name; one of no membership here has no entry. */
export const namedPeopleSchema = z.array(namedPersonSchema).optional().meta({
  description:
    "The members of this workspace the rows above name by id, each once, by display name and photo alone: never an email or a role. Empty when the caller is not told who they are; someone who is no member of the workspace has no entry. Absent from a server older than the field.",
});
