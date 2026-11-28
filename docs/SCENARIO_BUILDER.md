# Assisted scenarios in Injector Engine

Open the local Injector at <http://localhost:5174>, then **BUILDER**. Selecting a
base does not reset the exercise. Name the draft, set duration, difficulty and
allowed events, and describe the exercise. **Generate with AI** returns a separate
proposal: review it and **Accept into draft** or discard it. Revision requests
create complete replacement proposals. Manual edits are never silently replaced.

Expand timeline entries to edit relative seconds, targets, parameters and
rationale. Add/remove events or sort by time. **Validate** separates blocking
errors from advisory warnings. **Save new version** creates an immutable ID.
Export the scenario JSON and metadata separately. **Launch saved scenario** asks
for confirmation, then uses the existing WebSocket `reset` path. Saving and
generating do not touch the active simulation. Drafts persist across Injector
tabs, but unsaved drafts are discarded on reload or exercise-session changes.

## Install and select one provider

Use the project's Node 22+ runtime. `npm install` installs pinned optional
packages `@openai/codex-sdk@0.172.0` (upstream Node >=18) and
`@anthropic-ai/claude-agent-sdk@0.3.332` (upstream Node >=18.14), including their
platform CLI dependencies. `npm install --omit=optional` leaves the simulator
and manual builder usable without AI. Run `npm install` to restore optional SDKs.

AI is **disabled by default**. Set environment variables in the server shell
before startup. PowerShell, Codex example:

```powershell
$env:SHEPHERD_SCENARIO_PROVIDER = 'codex'
$env:OPENAI_API_KEY = '<your server API key>'
# Optional: $env:SHEPHERD_CODEX_MODEL = '<model available to your account>'
npm run dev
```

Or, in a fresh shell, Claude Agent SDK:

```powershell
$env:SHEPHERD_SCENARIO_PROVIDER = 'claude'
$env:ANTHROPIC_API_KEY = '<your server API key>'
# Optional: $env:SHEPHERD_CLAUDE_MODEL = '<model available to your account>'
npm run dev
```

Keep keys on the server, outside git and frontend variables. Do not put keys in
the exercise description. The adapters use officially supported API-key
authentication; they do not read cached personal Codex/Claude login tokens.
The application does not load `.env` automatically. Unset model variables use
the SDK default; metadata omits an unknown model. Missing SDKs/keys show an error.
Only the selected provider runs; there is no REST substitute or fallback.

| Variable | Meaning / default |
|---|---|
| `SHEPHERD_SCENARIO_PROVIDER` | `disabled`, `codex` or `claude` |
| `SHEPHERD_CODEX_MODEL` / `SHEPHERD_CLAUDE_MODEL` | Optional selected model |
| `SHEPHERD_SCENARIO_TIMEOUT_MS` | `120000`, bounded to 1–600 seconds |
| `SHEPHERD_GENERATED_SCENARIO_DIR` | `data/scenarios/generated` |

Builder API requests must come from loopback with the current
`x-shepherd-session` header. Browser Origins are limited to
`http://localhost:5174` and `http://127.0.0.1:5174`. Remote simulator consoles
continue working, but AI/draft storage is local to this PC. This is a local demo
boundary, not multi-user authentication. A proxy that maps remote clients to
loopback requires its own authentication; do not enable proxy trust casually.

## Format, validation and persistence

Fleet, sites, geography, seed, objectives and extra base fields are preserved.
Only name, generated ID and script are replaced. Supported events are the
existing simulator's `battery-fault`, `jamming` of existing zones, and `new-task`
delivery requests. Other live injections (motor, weather, search, new zones) are
outside the current saved script format. Initial vehicle orders remain intact.

Events use integer relative seconds; the server assembles `HH:MM:SS` clocks.
Duration is 1–360 minutes, within the base's local calendar day. Base starts need
an explicit timezone and zero seconds because the simulator's start-clock parser
ignores seconds. Invalid imported times/deadlines must be repaired or replaced;
they are never silently clamped. Duration limits events/deadlines, not runtime.

Deterministic checks enforce schema, references, unique IDs, chronological order,
duration/deadline limits, battery/cargo/priority bounds and allowed event kinds.
Cargo warnings use existing vehicle profiles. Close events, short deadlines,
very low batteries and incompatible loads warn about difficulty. Routes, energy
availability and maintaining a reserve vehicle are not proved feasible. A
preliminary simulation is a possible later extension, not a first-version gate.

Saved files are `<id>.scenario.json` and `<id>.meta.json`; the scenario is
published last, so an incomplete pair is not listed. Metadata contains original
prompt, accepted generation requests, provider, explicitly selected model when
known, date, base snapshot/hash, settings, event rationales, validation and output
hash. Manual edits remain in the saved draft; generation records hash the original
proposals. Saved files in the default directory are gitignored. Replay comes from
the saved JSON, not from expecting the same prompt to generate identical output.
Hash checks on reload/reset reject damaged versions; they do not break the
built-in scenario selector. Saved versions also appear in the normal selector.

## Modules and API

- `packages/shared/src/scenario-generation.ts`: common schemas, relative-time
  events, deterministic validation and assembly of final scenario JSON.
- `apps/server/src/scenario-builder/providers.ts`: common `ScenarioProvider`,
  Codex `Codex.startThread().run()` and Claude Agent SDK `query()` adapters.
- `service.ts`: async job lifecycle, cancellation, timeout, session invalidation
  and trusted generation records. No simulation or command bus reference.
- `registry.ts`: base hashes, immutable storage and verified reload.
- `routes.ts`: local API and bounded input.
- `apps/web/src/injector/ScenarioBuilder.tsx` / `scenarioDraft.ts`: separate
  draft/proposal/saved state, explicit acceptance and revision checks.

Adapters get the same context and output JSON Schema. They use fresh temporary
working directories outside the repository and an environment allowlist. Codex
has a fresh `CODEX_HOME`, read-only sandbox, no approvals, disabled shell/unified
exec, apps, multi-agent, memories, code mode and web search, with no configured
MCP. Image viewing/generation, computer/browser use, plugins/hooks, skill
discovery, workspace dependencies, goals and sleep tools are also disabled;
the flag names were checked with the pinned native CLI's `features list`.
Claude uses a fresh `CLAUDE_CONFIG_DIR` and disables built-in tools, settings
sources, plugins, skills and MCP.
Its permission callback denies operations, permitting only internal
`StructuredOutput` data transport. Operational tool records reject the proposal.
Restrictions depend on the pinned SDK/CLI; repeat checks before upgrading.

Only one SDK job runs at a time; at most 50 jobs are retained. Cancel/timeout
abort the SDK and ignore late output. The slot stays occupied until the SDK
actually exits, preventing overlap if cancellation is ignored; a stuck SDK may
require restarting the server. Browser checks also reject results after draft,
base, revision or session changes. A structurally valid proposal with semantic
errors may be accepted for manual repair, but cannot be saved/launched until
fixed. Save important work before long sessions exceed the 50-job history.

All routes below use `/api/scenario-builder` and require the session header:

| Method / path | Contract |
|---|---|
| `GET /config` | Provider/key presence and SDK installed status; no credentials |
| `GET /bases/:id` | Base scenario and content hash |
| `POST /jobs` | `{draft, instruction}` → job snapshot (202) |
| `GET /jobs/:id` | Status, proposal, errors/warnings |
| `DELETE /jobs/:id` | Cancel generation |
| `POST /validate` | `{draft}` → errors/warnings |
| `POST /save` | `{draft, generationIds}` → ID, scenario, metadata |
| `GET /saved/:id` | Verified scenario and metadata |

Launch uses normal WebSocket `reset`, which now validates and constructs the
replacement sim/graphics before closing the current planner. There is no new
AI launch endpoint.

## Verification and real-account smoke tests

Automated tests use SDK mocks and dummy keys, without AI calls:

```powershell
npm run typecheck
npm test
npm run test:web
npm run build -w @shepherd/web
npm run build:injector -w @shepherd/web
```

Coverage includes both adapter contracts/restrictions, invalid output, missing
authentication, deterministic validation, base preservation, manual edits and late
responses, timeout/cancel/reset, local origin/session checks, storage/tampering,
active-state isolation and a real HTTP/WebSocket save → load → reset sequence.
Import checks alone do not verify model inference.

Test each real provider separately with your own account:

1. Configure one SDK/key, restart, open local Injector → BUILDER → active base.
   Set 45 minutes; ask for two battery faults at 10 and 25 minutes. Generate.
2. Confirm the active exercise has not reset. Review, accept, edit an event.
3. Ask to reduce early intensity. Edit the draft while it runs: the returned
   proposal must be obsolete and cannot replace your edit.
4. Generate again, cancel, check for no late proposal. Optionally test a short
   timeout; let the SDK exit before another generation.
5. Generate/accept, validate, save and export both files. Check provider metadata.
   Launch explicitly and inspect the new scripted schedule.
6. Repeat in a fresh shell with the other provider. Bad/missing keys must give
   an error and never invoke the alternative SDK.

Report real inference/account/model availability and browser visual QA separately
from passing mock tests/builds.

Implementation verification: 117 server tests and 15 frontend tests passed,
along with typecheck and both Vite builds. Both installed SDK modules import;
native versions are Codex CLI 0.172.0 and Claude Code 2.1.332. No real inference
was performed. Browser visual QA could not run because the browser access host
was unavailable. Vite still reports large bundles. `npm audit --omit=dev` reports
advisories in existing MapLibre, uuid/drei and Zod dependencies; those unrelated
major-version migrations are outside this change.

Official references used for the pinned adapters:

- [Codex TypeScript SDK](https://github.com/openai/codex/tree/main/sdk/typescript)
- [Codex authentication](https://developers.openai.com/codex/auth)
- [Codex configuration](https://developers.openai.com/codex/config-reference)
- [Claude Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript)
- [Claude Agent SDK authentication](https://code.claude.com/docs/en/agent-sdk/quickstart)
- [Claude structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs)
- [Claude configuration directories](https://code.claude.com/docs/en/settings)
