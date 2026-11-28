import { test } from "node:test";
import assert from "node:assert/strict";
import { CodexScenarioProvider, ClaudeScenarioProvider, providerFromEnvironment, generationPrompt, CODEX_DISABLED_FEATURES } from "../src/scenario-builder/providers";
import { GENERATION_OUTPUT_JSON_SCHEMA } from "@shepherd/shared";
import { scenarioFixture } from "./scenario-builder-fixture";

test("Codex SDK adapter uses isolated, tool-disabled structured generation with a server key", async (t) => {
  const { base, draft } = scenarioFixture(t);
  let options: any, threadOptions: any, runOptions: any, calls = 0;
  const loader = async (name: string) => { assert.equal(name, "@openai/codex-sdk"); return { Codex: class {
    constructor(value: any) { options = value; }
    startThread(value: any) { threadOptions = value; return { run: async (prompt: string, opts: any) => {
      calls++; runOptions = opts; assert.match(prompt, /validSites/);
      return { finalResponse: JSON.stringify({ events: draft.events, explanation: "Practice" }), items: [] };
    } }; }
  } }; };
  const provider = new CodexScenarioProvider({ OPENAI_API_KEY: "test-key", SHEPHERD_CODEX_MODEL: "test-model", UNRELATED_SECRET: "hidden" }, loader);
  const result = await provider.generate({ base, draft, instruction: "Generate a fault" }, new AbortController().signal);
  assert.deepEqual(result.events, draft.events); assert.equal(result.model, "test-model"); assert.equal(calls, 1);
  assert.equal(options.apiKey, "test-key"); assert.equal(options.env.UNRELATED_SECRET, undefined);
  assert.match(options.env.CODEX_HOME, /shepherd-scenario-sdk-/);
  assert.equal(options.config.features.shell_tool, false); assert.equal(options.config.features.unified_exec, false);
  assert.equal(options.config.features.multi_agent, false); assert.deepEqual(options.config.mcp_servers, {});
  for (const feature of CODEX_DISABLED_FEATURES) assert.equal(options.config.features[feature], false, feature);
  assert.equal(options.config.features.skip_host_skill_discovery, true);
  assert.equal(threadOptions.sandboxMode, "read-only"); assert.equal(threadOptions.approvalPolicy, "never");
  assert.equal(threadOptions.networkAccessEnabled, false); assert.equal(threadOptions.webSearchMode, "disabled");
  assert.deepEqual(runOptions.outputSchema, GENERATION_OUTPUT_JSON_SCHEMA);
});

test("Claude Agent SDK adapter has the same contract and no operational tools, MCP or inherited settings", async (t) => {
  const { base, draft } = scenarioFixture(t);
  let options: any, closed = false;
  const loader = async (name: string) => {
    assert.equal(name, "@anthropic-ai/claude-agent-sdk");
    return { query: (value: any) => {
      options = value.options;
      return Object.assign((async function* () {
        yield { type: "assistant", message: { content: [{ type: "tool_use", name: "StructuredOutput" }] } };
        yield { type: "result", subtype: "success", structured_output: { events: draft.events, explanation: "Practice" } };
      })(), { close() { closed = true; } });
    } };
  };
  const provider = new ClaudeScenarioProvider({ ANTHROPIC_API_KEY: "test-key", OPENAI_API_KEY: "other-key" }, loader);
  const output = await provider.generate({ base, draft, instruction: "Generate" }, new AbortController().signal);
  assert.deepEqual(output.events, draft.events); assert.equal(closed, true);
  assert.deepEqual(options.tools, []); assert.deepEqual(options.settingSources, []); assert.deepEqual(options.skills, []);
  assert.deepEqual(options.mcpServers, {}); assert.equal(options.strictMcpConfig, true); assert.equal(options.persistSession, false);
  assert.equal(options.env.OPENAI_API_KEY, undefined); assert.equal(options.env.ANTHROPIC_API_KEY, "test-key");
  assert.match(options.env.CLAUDE_CONFIG_DIR, /shepherd-scenario-sdk-.*claude-home/);
  assert.equal((await options.canUseTool("Bash", {})).behavior, "deny");
  assert.equal((await options.canUseTool("StructuredOutput", {})).behavior, "allow");
  assert.deepEqual(options.outputFormat.schema, GENERATION_OUTPUT_JSON_SCHEMA);
});

test("adapters reject missing authentication, bad JSON/output and operational tool attempts without fallback", async (t) => {
  const { base, draft } = scenarioFixture(t); const context = { base, draft, instruction: "Generate" }, signal = new AbortController().signal;
  await assert.rejects(new CodexScenarioProvider({}).generate(context, signal), /OPENAI_API_KEY/);
  await assert.rejects(new ClaudeScenarioProvider({}).generate(context, signal), /ANTHROPIC_API_KEY/);
  assert.equal(providerFromEnvironment({}), undefined); assert.throws(() => providerFromEnvironment({ SHEPHERD_SCENARIO_PROVIDER: "both" }), /must be/);
  for (const turn of [{ finalResponse: "not-json", items: [] }, { finalResponse: "{}", items: [] }, { finalResponse: "{}", items: [{ type: "command_execution" }] }]) {
    const loader = async () => ({ Codex: class { startThread() { return { run: async () => turn }; } } });
    await assert.rejects(new CodexScenarioProvider({ OPENAI_API_KEY: "test" }, loader).generate(context, signal));
  }
  for (const message of [{ type: "result", subtype: "success", structured_output: { events: [{ kind: "unknown" }], explanation: "bad" } },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }, { type: "result", subtype: "error_max_turns" }]) {
    const loader = async () => ({ query: () => (async function* () { yield message; })() });
    await assert.rejects(new ClaudeScenarioProvider({ ANTHROPIC_API_KEY: "test" }, loader).generate(context, signal));
  }
  assert.match(generationPrompt(context), /complete replacement timeline/);
});
