import { z } from "zod";
const id = z.string().min(1).max(200);
const pos = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const action = z.enum(["approve", "reject"]);
const override = z.enum(["avoid-route", "block-route", "exclude-vehicle"]).optional();
const vehicle = z.object({ vehicle: id });
const injection = z.discriminatedUnion("kind", [
  vehicle.extend({ kind: z.literal("battery"), energy: z.number().min(0).max(1) }),
  ...["motor", "sensor", "radio", "gnss", "destroyed", "repair"].map((kind) => vehicle.extend({ kind: z.literal(kind) })),
  z.object({ kind: z.literal("jamming"), center: pos, radiusM: z.number().positive().max(100_000), effects: z.array(z.enum(["gnss", "radio"])).min(1), name: z.string().max(100).optional() }),
  z.object({ kind: z.literal("stop-jamming"), zone: id }),
  z.object({ kind: z.literal("request"), to: id, priority: z.number().int().min(1).max(4), cargo: z.object({ kind: id, kg: z.number().positive().max(100_000) }), label: id }),
]);
const payload = z.discriminatedUnion("type", [
  z.object({ type: z.literal("setSpeed"), speed: z.number().min(0).max(120) }),
  z.object({ type: z.literal("reset") }),
  z.object({ type: z.literal("seek"), t: z.number().min(0).max(86_400) }),
  z.object({ type: z.literal("decide"), proposalId: id, changeId: id, action, override, alternative: id.optional() }),
  z.object({ type: z.literal("decide-issue"), proposalId: id, issueId: id, action, override }),
  z.object({ type: z.literal("approve-all"), proposalId: id }),
  z.object({ type: z.literal("remove-constraint"), id }),
  z.object({ type: z.literal("acknowledge-anomaly"), id }),
  z.object({ type: z.literal("retry-planner") }),
  z.object({ type: z.literal("fire-script"), index: z.number().int().min(0).max(1000) }),
  z.object({ type: z.literal("set-authority"), level: z.enum(["ask-all", "routine", "auto"]) }),
  z.object({ type: z.literal("inject"), injection }),
]);
export const ClientSchema = z.intersection(payload, z.object({ session: id }));
