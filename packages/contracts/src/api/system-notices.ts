import { z } from "zod";
import { userLocaleSchema } from "../access-control/auth.ts";

export const listSystemNoticesQuerySchema = z.object({
  locale: userLocaleSchema,
});

const partsSchema = z.array(
  z.union([
    z.object({ text: z.string() }),
    z.object({
      person: z.object({
        user: z.uuid().nullable(),
        name: z.string(),
        off: z.boolean(),
      }),
    }),
    z.object({ at: z.iso.datetime({ offset: true }), day: z.boolean() }),
    z.object({ channel: z.string() }),
  ]),
);

export const listSystemNoticesResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      kind: z.string(),
      created_at: z.iso.datetime(),
      read: z.boolean(),
      band: z.enum(["first", "rest"]).nullable(),
      icon: z.string(),
      short: z.string(),
      who: partsSchema,
      fact: partsSchema,
      todo: z.string().nullable(),
      title: partsSchema,
      lines: z.array(z.object({ label: z.string(), value: partsSchema })),
      note: z.string().nullable(),
      more: z.array(
        z.object({
          title: z.string(),
          note: z.string(),
          open: z.object({ label: z.string(), path: z.string() }).optional(),
        }),
      ),
      links: z.array(z.object({ label: z.string(), url: z.string() })),
      open: z.object({ label: z.string(), path: z.string() }).nullable(),
      ref: z.string().nullable(),
    }),
  ),
});

/** As many as one list holds and more, so that one request reads them all. */
export const markSystemNoticesReadRequestSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
});

export type ListSystemNoticesQuery = z.infer<
  typeof listSystemNoticesQuerySchema
>;
export type ListSystemNoticesResponse = z.infer<
  typeof listSystemNoticesResponseSchema
>;
export type SystemNoticeItem = ListSystemNoticesResponse["items"][number];
export type MarkSystemNoticesReadRequest = z.infer<
  typeof markSystemNoticesReadRequestSchema
>;
