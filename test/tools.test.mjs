import assert from "node:assert/strict";
import { test } from "node:test";
import { generateText, stepCountIs } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { AuthenticationError, Zebracat } from "@zebracat/sdk";
import { zebracatTools } from "../dist/index.js";

const QUOTE = { pool: "api_dollar", credits: 120, credit_part: "video", usd: "2.40", basis: "plan", breakdown: [], available: 10, sufficient: true, why: "12 AI video shots at 10 credits each." };

function task(phase, extra = {}) {
  return {
    task_id: "t1", status: "processing", phase, project_id: 42, run_id: "r1", poll_after_s: 5, next_step: null, engine: "v2",
    video_type: "ai_video", created_at: null, updated_at: null,
    links: { self: "", plan: "", quote: "", editor: "https://studio.zebracat.ai/storyboard/42" },
    ...extra,
  };
}
const PLAN_READY = task("plan_ready", { poll_after_s: null, quote: QUOTE, plan_summary: { rev: 3, title: "How bees make honey", media_type: "ai_video", audio_mode: "narration", seconds: 30 } });
const NEEDS_INPUT = task("needs_input", { poll_after_s: null, question: { id: "q1", question: "Who is it for?", options: ["Kids", "Adults"], allowCustom: true } });
const COMPLETED = task("completed", { poll_after_s: null, status: "completed", video_url: "https://cdn.test/v.mp4" });
const FAILED = task("failed", { poll_after_s: null, status: "failed", error: { code: "engine", message: "A shot could not be made." } });

/** A fake Zebracat API behind the SDK's fetch option: real shapes, no network, nothing spent. */
function fakeApi(reads, key = "sk-test") {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace("/api/v1/public", "");
    const headers = new Headers(init.headers);
    calls.push({ method: init.method ?? "GET", path, body: init.body ? JSON.parse(init.body) : undefined });
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (headers.get("x-api-key") !== "sk-test") return json(401, { error: "Invalid API key.", code: "authentication_failed", type: "authentication" });
    if (init.method === "POST" && path === "/videos") return json(202, task("planning"));
    if (init.method === "POST" && path === "/videos/t1/answer") return json(200, task("planning"));
    if (init.method === "POST" && path === "/videos/t1/generate") return json(202, task("generating"));
    if ((init.method ?? "GET") === "GET" && path === "/videos/t1") return json(200, reads.shift());
    return json(404, { error: "not found", code: "not_found", type: "not_found" });
  };
  const client = new Zebracat({ apiKey: key, baseURL: "https://api.test", fetch, maxRetries: 0 });
  client._sleep = async () => {};
  return { client, calls };
}

const opts = { toolCallId: "c1", messages: [] };

test("plan sends a plan-first request and returns the price", async () => {
  const api = fakeApi([task("planning"), PLAN_READY]);
  const tools = zebracatTools({ client: api.client });
  const out = await tools.zebracat_plan_video.execute({ brief: "How bees make honey", seconds: 30, aspect: "vertical" }, opts);
  assert.deepEqual(api.calls[0], { method: "POST", path: "/videos", body: { brief: "How bees make honey", auto_generate: false, options: { seconds: 30, aspect: "vertical" } } });
  assert.equal(out.phase, "plan_ready");
  assert.equal(out.title, "How bees make honey");
  assert.deepEqual(out.price, { credits: 120, usd: "2.40", pool: "api_dollar", sufficient: true, why: "12 AI video shots at 10 credits each." });
  assert.equal(out.editor_url, "https://studio.zebracat.ai/storyboard/42");
  assert.ok(!api.calls.some((c) => c.path.endsWith("/generate")));
});

test("a question comes back and the answer is sent", async () => {
  const api = fakeApi([NEEDS_INPUT, PLAN_READY]);
  const tools = zebracatTools({ client: api.client });
  const asked = await tools.zebracat_plan_video.execute({ brief: "bees" }, opts);
  assert.deepEqual(api.calls[0].body, { brief: "bees", auto_generate: false });
  assert.equal(asked.question.id, "q1");
  const planned = await tools.zebracat_answer_question.execute({ task_id: "t1", question_id: "q1", answer: "Kids" }, opts);
  assert.deepEqual(api.calls.find((c) => c.path.endsWith("/answer")).body, { question_id: "q1", answer: "Kids" });
  assert.equal(planned.phase, "plan_ready");
});

test("generate waits for the MP4", async () => {
  const api = fakeApi([task("generating"), COMPLETED]);
  const out = await zebracatTools({ client: api.client }).zebracat_generate_video.execute({ task_id: "t1", wait: true }, opts);
  assert.equal(api.calls[0].path, "/videos/t1/generate");
  assert.equal(out.video_url, "https://cdn.test/v.mp4");
});

test("generate without waiting returns at once", async () => {
  const api = fakeApi([]);
  const out = await zebracatTools({ client: api.client }).zebracat_generate_video.execute({ task_id: "t1", wait: false }, opts);
  assert.equal(api.calls.length, 1);
  assert.equal(out.phase, "generating");
});

test("a failed video comes back with its error", async () => {
  const api = fakeApi([FAILED]);
  const out = await zebracatTools({ client: api.client }).zebracat_generate_video.execute({ task_id: "t1", wait: true }, opts);
  assert.equal(out.phase, "failed");
  assert.equal(out.error.message, "A shot could not be made.");
});

test("a bad key raises the documented 401", async () => {
  const api = fakeApi([], "sk-wrong");
  await assert.rejects(zebracatTools({ client: api.client }).zebracat_get_video.execute({ task_id: "t1" }, opts), AuthenticationError);
});

test("requireApproval marks only the generate tool", () => {
  const plain = zebracatTools({ apiKey: "sk-test" });
  assert.equal(plain.zebracat_generate_video.needsApproval, undefined);
  const gated = zebracatTools({ apiKey: "sk-test", requireApproval: true });
  assert.equal(gated.zebracat_generate_video.needsApproval, true);
  assert.equal(gated.zebracat_plan_video.needsApproval, undefined);
});

test("generateText runs the plan tool from a model's tool call", async () => {
  const api = fakeApi([PLAN_READY]);
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "tool-call", toolCallId: "c1", toolName: "zebracat_plan_video", input: JSON.stringify({ brief: "bees", seconds: 30 }) }],
      finishReason: { unified: "tool-calls", raw: "tool_use" },
      usage,
      warnings: [],
    }),
  });
  const result = await generateText({ model, tools: zebracatTools({ client: api.client }), prompt: "Plan a video about bees", stopWhen: stepCountIs(1) });
  const toolResult = result.toolResults[0];
  assert.equal(toolResult.toolName, "zebracat_plan_video");
  assert.equal(toolResult.output.price.credits, 120);
  assert.deepEqual(api.calls[0].body, { brief: "bees", auto_generate: false, options: { seconds: 30 } });
});
