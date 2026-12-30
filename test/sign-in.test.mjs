import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { AuthenticationError, Zebracat, ZebracatError } from "@zebracat/sdk";
import { zebracatTools } from "../dist/index.js";

// The tools build the client themselves here, so the API is a local server set through ZEBRACAT_BASE_URL and the
// stored sign-in lives in a temporary home folder.
const VIDEO = { task_id: "t1", status: "completed", phase: "completed", video_url: "https://cdn.test/v.mp4", links: {} };
const CREDENTIALS = ["sk-code", "sk-env", "sk-stored", "Bearer zoa_code", "Bearer zoa_1", "Bearer zoa_2", "Bearer zoa_stored", "Bearer zoa_fresh"];
const ENV = ["HOME", "USERPROFILE", "ZEBRACAT_API_KEY", "ZEBRACAT_BASE_URL"];
const opts = { toolCallId: "c1", messages: [] };

let server, base, home, saved;
let sent = [];
let refreshes = [];

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/api/oauth/token") {
      const form = new URLSearchParams(body);
      refreshes.push(form.get("refresh_token"));
      if (form.get("refresh_token") !== "zor_stored") return json(400, { error: "invalid_grant" });
      return json(200, { access_token: "zoa_fresh", refresh_token: "zor_fresh", expires_in: 3600, token_type: "Bearer" });
    }
    const credential = req.headers["x-api-key"] ?? req.headers.authorization;
    sent.push(credential);
    if (!CREDENTIALS.includes(credential)) return json(401, { error: "Not signed in.", code: "authentication_failed", type: "authentication" });
    json(200, VIDEO);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

beforeEach(async () => {
  sent = [];
  refreshes = [];
  saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  home = await mkdtemp(join(tmpdir(), "zebracat-ai-sdk-"));
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.ZEBRACAT_BASE_URL = base;
  delete process.env.ZEBRACAT_API_KEY;
});
afterEach(async () => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(home, { recursive: true, force: true });
});

const storedFile = () => join(home, ".zebracat", "credentials.json");

async function signIn(fields = {}) {
  await mkdir(join(home, ".zebracat"), { mode: 0o700 });
  const account = {
    access_token: "zoa_stored",
    refresh_token: "zor_stored",
    token_type: "Bearer",
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    client_id: "client-1",
    scope: "videos",
    token_endpoint: `${base}/api/oauth/token`,
    base_url: base,
    ...fields,
  };
  await writeFile(storedFile(), JSON.stringify(account), { mode: 0o600 });
}

const read = (tools) => tools.zebracat_get_video.execute({ task_id: "t1" }, opts);

test("apiKey is sent as the key", async () => {
  assert.equal((await read(zebracatTools({ apiKey: "sk-code" }))).phase, "completed");
  assert.deepEqual(sent, ["sk-code"]);
});

test("ZEBRACAT_API_KEY is used when the code passes nothing, and apiKey goes before it", async () => {
  process.env.ZEBRACAT_API_KEY = "sk-env";
  await read(zebracatTools());
  await read(zebracatTools({ apiKey: "" }));
  await read(zebracatTools({ apiKey: "sk-code" }));
  assert.deepEqual(sent, ["sk-env", "sk-env", "sk-code"]);
});

test("accessToken is sent as a bearer token, before ZEBRACAT_API_KEY", async () => {
  process.env.ZEBRACAT_API_KEY = "sk-env";
  await read(zebracatTools({ accessToken: "zoa_code" }));
  assert.deepEqual(sent, ["Bearer zoa_code"]);
});

test("an accessToken function is called before each request", async () => {
  let n = 0;
  const tools = zebracatTools({ accessToken: async () => `zoa_${++n}` });
  await read(tools);
  await read(tools);
  assert.deepEqual(sent, ["Bearer zoa_1", "Bearer zoa_2"]);
});

test("auth: account uses the stored sign-in, before ZEBRACAT_API_KEY", async () => {
  await signIn();
  process.env.ZEBRACAT_API_KEY = "sk-env";
  await read(zebracatTools({ auth: "account" }));
  assert.deepEqual(sent, ["Bearer zoa_stored"]);
  assert.deepEqual(refreshes, []);
});

test("auth: account uses an API key the login stored", async () => {
  await mkdir(join(home, ".zebracat"), { mode: 0o700 });
  await writeFile(storedFile(), JSON.stringify({ api_key: "sk-stored" }), { mode: 0o600 });
  await read(zebracatTools({ auth: "account" }));
  assert.deepEqual(sent, ["sk-stored"]);
});

test("an expired stored sign-in is refreshed once and saved", async () => {
  await signIn({ expires_at: new Date(Date.now() - 1000).toISOString() });
  const tools = zebracatTools({ auth: "account" });
  await Promise.all([read(tools), read(tools)]);
  assert.deepEqual(sent, ["Bearer zoa_fresh", "Bearer zoa_fresh"]);
  assert.deepEqual(refreshes, ["zor_stored"]);
  assert.equal(JSON.parse(await readFile(storedFile(), "utf8")).refresh_token, "zor_fresh");
});

test("a refused refresh is a 401 that points to the login", async () => {
  await signIn({ expires_at: new Date(Date.now() - 1000).toISOString(), refresh_token: "zor_ended" });
  await assert.rejects(read(zebracatTools({ auth: "account" })), (err) => {
    assert.ok(err instanceof AuthenticationError);
    assert.match(err.message, /@zebracat\/sdk login/);
    return true;
  });
  assert.deepEqual(refreshes, ["zor_ended"]);
  assert.deepEqual(sent, []);
});

test("a stored sign-in for another server is not sent", async () => {
  await signIn({ base_url: "https://other.test" });
  await assert.rejects(read(zebracatTools({ auth: "account" })), /https:\/\/other\.test/);
  assert.deepEqual(sent, []);
});

test("auth: account with nobody signed in points to the login", async () => {
  await assert.rejects(read(zebracatTools({ auth: "account" })), /@zebracat\/sdk login/);
});

test("a stored sign-in is never used unless the code asks, and the error names every way in", async () => {
  await signIn();
  assert.throws(() => zebracatTools(), (err) => {
    assert.ok(err instanceof ZebracatError);
    for (const way of ["apiKey", "ZEBRACAT_API_KEY", "accessToken", 'auth: "account"']) assert.ok(err.message.includes(way), `${way} is missing: ${err.message}`);
    return true;
  });
});

test("two ways in at once is an error", () => {
  assert.throws(() => zebracatTools({ apiKey: "sk-code", accessToken: "zoa_code" }), ZebracatError);
  assert.throws(() => zebracatTools({ auth: "account", apiKey: "sk-code" }), ZebracatError);
  assert.throws(() => zebracatTools({ auth: "account", accessToken: "zoa_code" }), ZebracatError);
});

test("a rejected access token raises the 401", async () => {
  await assert.rejects(read(zebracatTools({ accessToken: "zoa_wrong" })), AuthenticationError);
});

test("a ready client takes the place of the other options", async () => {
  const client = new Zebracat({ apiKey: "sk-code", baseURL: base });
  await read(zebracatTools({ client, auth: "account" }));
  assert.deepEqual(sent, ["sk-code"]);
});
