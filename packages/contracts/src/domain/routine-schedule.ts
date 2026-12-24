import { z } from "zod";

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const routineScheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("once"), date: localDate, time: localTime }),
  z.object({ kind: z.literal("daily"), time: localTime }),
  z.object({ kind: z.literal("weekdays"), time: localTime }),
  z.object({
    kind: z.literal("weekly"),
    days: z.array(z.int().min(0).max(6)).min(1),
    time: localTime,
  }),
  z.object({
    kind: z.literal("monthly"),
    day: z.int().min(1).max(31),
    time: localTime,
  }),
  z.object({
    kind: z.literal("every_hours"),
    hours: z.int().min(1),
    date: localDate,
    time: localTime,
  }),
]);
export type RoutineScheduleInput = z.infer<typeof routineScheduleSchema>;
