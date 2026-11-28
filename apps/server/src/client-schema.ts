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
  // environment (weather, river, roads): exercise control only
  z.object({ kind: z.literal("weather"), name: z.string().max(100).optional(), center: pos.optional(), radiusM: z.number().positive().max(200_000).optional(),
    windKmh: z.number().min(0).max(200).optional(), windFromDeg: z.number().min(0).max(360).optional(), rain: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
    fog: z.boolean().optional(), temperatureC: z.number().min(-50).max(50).optional() }),
  z.object({ kind: z.literal("clear-weather"), id }),
  z.object({ kind: z.literal("river-current"), waterway: id, currentKmh: z.number().min(0).max(40) }),
  z.object({ kind: z.literal("road-condition"), center: pos, radiusM: z.number().positive().max(20_000), condition: z.enum(["rough", "blocked"]), name: z.string().max(100).optional() }),
  z.object({ kind: z.literal("clear-road-condition"), id }),
  z.object({ kind: z.literal("search-request"), center: pos, radiusM: z.number().min(200).max(10_000), priority: z.number().int().min(1).max(4), label: z.string().max(100).optional() }),
]);
const payload = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign-control"), requestId: id, vehicle: id, operator: z.enum(["operator-a", "operator-b", "supervisor"]).nullable(), revision: z.number().int().nonnegative(), reason: z.string().min(1).max(240) }),
  z.object({ type: z.literal("assign-mission"), requestId: id, task: id, operator: z.enum(["operator-a", "operator-b", "supervisor"]), revision: z.number().int().nonnegative(), reason: z.string().min(1).max(240) }),
  z.object({ type: z.literal("request-loan"), requestId: id, vehicle: id, task: id, purpose: z.enum(["mission", "relay"]), durationS: z.number().int().min(60).max(21600), revision: z.number().int().nonnegative(), reason: z.string().min(1).max(240) }),
  z.object({ type: z.literal("decide-loan"), requestId: id, loan: id, revision: z.number().int().nonnegative(), action: z.enum(["accept", "reject", "cancel", "return"]), reason: z.string().min(1).max(240) }),
  z.object({ type: z.literal("group-command"), requestId: id,
    vehicles: z.array(id).min(1).max(200).refine((ids) => new Set(ids).size === ids.length),
    action: z.enum(["rtb", "assign"]), tasks: z.array(id).min(1).max(200).refine((ids) => new Set(ids).size === ids.length).optional() }),
  z.object({ type: z.literal("setSpeed"), speed: z.number().min(0).max(120) }),
  z.object({ type: z.literal("reset"), scenario: z.string().regex(/^[a-z0-9-]{1,80}$/).optional() }),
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
