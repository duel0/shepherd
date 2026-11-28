import type { FastifyInstance } from "fastify";
import { ScenarioBuilderService, BuilderError } from "./service";
import { providerFromEnvironment, providerStatus, type ScenarioProvider } from "./providers";
import type { ScenarioRegistry } from "./registry";

export function registerScenarioBuilder(app: FastifyInstance, registry: ScenarioRegistry, getSession: () => string,
  options: { provider?: ScenarioProvider; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) {
  const env = options.env ?? process.env;
  let provider = options.provider;
  let configurationError: string | undefined;
  try { provider ??= providerFromEnvironment(env); } catch (e) { configurationError = (e as Error).message; }
  const configuredTimeout = Number(env.SHEPHERD_SCENARIO_TIMEOUT_MS ?? 120000);
  const service = new ScenarioBuilderService(registry, provider, getSession,
    options.timeoutMs ?? (Number.isFinite(configuredTimeout) ? Math.max(1000, Math.min(configuredTimeout, 600000)) : 120000));
  const origins = new Set(["http://localhost:5174", "http://127.0.0.1:5174"]);
  // The surrounding demo has no authentication. AI billing and saved drafts are local-only.
  app.register(async (routes) => {
    routes.addHook("onRequest", async (request, reply) => {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip)) return reply.code(403).send({ error: "Scenario Builder is available on this PC only." });
      const origin = request.headers.origin;
      if (origin && !origins.has(origin)) return reply.code(403).send({ error: "Open Scenario Builder from the local Injector on port 5174." });
      if (request.headers["x-shepherd-session"] !== getSession()) return reply.code(409).send({ error: "Exercise session changed. Reload the draft." });
    });
    routes.setErrorHandler((error, _request, reply) => {
      const known = error instanceof BuilderError;
      reply.code(known ? error.status : 400).send({ error: known ? error.message : "Invalid scenario data or unavailable saved scenario." });
    });
    routes.get("/config", async () => ({ ...providerStatus(env), configurationError }));
    routes.get<{ Params: { id: string } }>("/bases/:id", async (request) => registry.base(request.params.id));
    routes.post<{ Body: { draft?: unknown; instruction?: unknown } }>("/jobs", { bodyLimit: 256 * 1024 }, async (request, reply) => {
      const status = providerStatus(env);
      if (!options.provider && (!status.installed || !status.configured)) throw new BuilderError(configurationError ?? `Selected provider ${status.provider}: install its SDK and configure its server API key.`, 503);
      return reply.code(202).send(service.start(request.body?.draft, request.body?.instruction));
    });
    routes.get<{ Params: { id: string } }>("/jobs/:id", async (request) => service.get(request.params.id));
    routes.delete<{ Params: { id: string } }>("/jobs/:id", async (request) => service.cancel(request.params.id));
    routes.post<{ Body: { draft?: unknown } }>("/validate", { bodyLimit: 256 * 1024 }, async (request) => service.validate(request.body?.draft));
    routes.post<{ Body: { draft?: unknown; generationIds?: unknown } }>("/save", { bodyLimit: 256 * 1024 }, async (request) => service.save(request.body?.draft, request.body?.generationIds ?? []));
    routes.get<{ Params: { id: string } }>("/saved/:id", async (request) => ({ scenario: registry.load(request.params.id), metadata: registry.metadata(request.params.id) }));
  }, { prefix: "/api/scenario-builder" });
  return service;
}
