# @zebracat/ai-sdk: AI video generator tools for the Vercel AI SDK

Tools for the [Vercel AI SDK](https://ai-sdk.dev) that call [Zebracat](https://www.zebracat.ai/?utm_source=github&utm_medium=referral&utm_campaign=dev-listings), the AI video generator API. Your agent or chat app takes an idea, a script or an article link, plans a text to video job, shows the user the exact price, and after their yes makes the MP4 with voiceover, captions and music. Use it for faceless YouTube automation, TikTok and Reels tools, or a "make a video" button in your own app.

API reference and guides: [docs.zebracat.ai](https://docs.zebracat.ai)

```bash
npm install github:zebracatai/zebracat-ai-sdk ai zod
```

The `@zebracat/ai-sdk` package on npm is coming soon; until then, install from GitHub as above. npm builds it during the install, and you import it as `@zebracat/ai-sdk` either way.

Node 20 or newer (AI SDK 7 itself asks for Node 22), AI SDK 6 or newer, zod 3.25+ or 4. It uses the official [`@zebracat/sdk`](https://www.npmjs.com/package/@zebracat/sdk) client.

## Setup

Create an API key at [studio.zebracat.ai/developers](https://studio.zebracat.ai/developers) and set it on your server. API keys pay from your API balance. Keep the key server side.

```bash
export ZEBRACAT_API_KEY=sk-...
```

## The tools

`zebracatTools()` returns four tools on one client:

| Tool | What it does | Spends |
|---|---|---|
| `zebracat_plan_video` | Plans a video from a brief and waits for the plan: title, length, exact price, `task_id` | nothing |
| `zebracat_answer_question` | Sends the user's answer when a plan stops on a question (`phase: needs_input`) | nothing |
| `zebracat_generate_video` | Makes the approved plan and waits for the MP4 link and the editor link | the quoted price |
| `zebracat_get_video` | Reads a video's phase, price, MP4 link or error | nothing |

## Example

```ts
import { generateText, stepCountIs } from "ai";
import { zebracatTools } from "@zebracat/ai-sdk";

const { text } = await generateText({
  model: "anthropic/claude-sonnet-4.5",
  tools: zebracatTools(), // reads ZEBRACAT_API_KEY
  stopWhen: stepCountIs(5),
  prompt: "Plan a 30 second vertical video about how bees make honey and tell me what it costs.",
});

console.log(text);
```

Any model with tool calling works. Each tool returns an object with `task_id`, `phase`, the plan's `title` and `price` once it is ready, `video_url` and `editor_url` once it is made, and a `next_step` sentence the model can follow.

## Ask before spending

The generate tool's description tells the model to wait for the user's yes to the price. To enforce it in code, pass `requireApproval: true`: `zebracat_generate_video` is then marked as needing approval, so the AI SDK asks your app before it runs (see the AI SDK docs on tool approval for your version). The other three tools never spend.

```ts
const tools = zebracatTools({ requireApproval: true });
```

## Options

| Option | Default | |
|---|---|---|
| `apiKey` | `ZEBRACAT_API_KEY` | Your API key |
| `client` | | A ready `Zebracat` client from `@zebracat/sdk`, for OAuth tokens or a custom base URL |
| `requireApproval` | `false` | Mark the generate tool as needing approval |
| `planTimeoutMs` | 15 minutes | How long the plan tools wait before they return the current phase |
| `generateTimeoutMs` | 30 minutes | How long the generate tool waits before it returns the current phase |

A wait that runs past its timeout returns the current phase instead of failing, so the model can check again with `zebracat_get_video`. The tools pass the AI SDK's abort signal to every request.

## Develop

```bash
npm install
npm test
```

The tests run against a fake API behind the SDK's `fetch` option, including one `generateText` call with the AI SDK's mock model: no key, no network, nothing spent.

## Links

- Zebracat AI video API: https://www.zebracat.ai/api?utm_source=github&utm_medium=referral&utm_campaign=dev-listings
- Docs: https://docs.zebracat.ai
- Node SDK: https://github.com/zebracatai/zebracat-node
- MCP server for Claude, Cursor and other agents: https://mcp.zebracat.ai/mcp

MIT licence.
