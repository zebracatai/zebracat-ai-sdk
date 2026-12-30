import { tool } from "ai";
import { z } from "zod";
import { VideoFailedError, WaitTimeoutError, Zebracat, type ClientOptions } from "@zebracat/sdk";

export interface ZebracatToolsOptions {
  /** API key from studio.zebracat.ai/developers. Default: the ZEBRACAT_API_KEY environment variable. */
  apiKey?: string;
  /** OAuth access token of the person the tools work for, or a function that returns one, called before each request. */
  accessToken?: ClientOptions["accessToken"];
  /** "account": use what `npx @zebracat/sdk login` stored on this computer. Not together with apiKey or accessToken. */
  auth?: ClientOptions["auth"];
  /** A ready client, for example with a custom base URL. Takes the place of apiKey, accessToken and auth. */
  client?: Zebracat;
  /** Mark zebracat_generate_video as needing approval (AI SDK tool approval), since it spends. Default false. */
  requireApproval?: boolean;
  /** How long a plan may take before the tool returns its current phase. Default 15 minutes. */
  planTimeoutMs?: number;
  /** How long a video may take before the tool returns its current phase. Default 30 minutes. */
  generateTimeoutMs?: number;
}

export interface VideoSummary {
  task_id: string;
  phase: string;
  title?: string;
  seconds?: number;
  media_type?: string;
  language?: string;
  price?: Record<string, unknown>;
  question?: unknown;
  editor_url?: string;
  video_url?: string;
  error?: unknown;
  next_step: string;
}

const NEXT_STEP: Record<string, string> = {
  plan_ready: "Show the user the plan and its price. Generate only after they say yes: generating spends that price.",
  needs_input: "Ask the user the question, then send their answer with the question's id.",
  completed: "The video is ready: video_url is the MP4, editor_url opens it in the Zebracat editor.",
  generating: "The video is being made. Check again later with the task_id.",
  rendering: "The video is being rendered. Check again later with the task_id.",
  planning: "The plan is still being written. Check again later with the task_id.",
  failed: "The video failed: tell the user the error.",
  cancelled: "The video was cancelled.",
};

const PRICE_KEYS = ["credits", "usd", "pool", "sufficient", "why"] as const;

/** The fields an agent needs from a task view, and the next step in words. */
export function summarize(video: unknown): VideoSummary {
  const view = video as Record<string, any>;
  const phase = String(view.phase ?? "");
  const out: VideoSummary = { task_id: view.task_id, phase, next_step: NEXT_STEP[phase] ?? "Check again later with the task_id." };
  const plan = view.plan_summary ?? {};
  for (const key of ["title", "seconds", "media_type", "language"] as const) {
    if (plan[key] != null) (out as any)[key] = plan[key];
  }
  if (view.quote) {
    out.price = Object.fromEntries(PRICE_KEYS.filter((k) => view.quote[k] != null).map((k) => [k, view.quote[k]]));
  }
  if (view.question) out.question = view.question;
  const editor = view.editor_url ?? view.links?.editor;
  if (editor) out.editor_url = editor;
  if (view.video_url) out.video_url = view.video_url;
  if (view.error) out.error = view.error;
  return out;
}

async function wait(client: Zebracat, taskId: string, timeoutMs: number, signal?: AbortSignal): Promise<VideoSummary> {
  // A failed video or a long wait is an answer the agent can act on, so both come back as a summary.
  try {
    return summarize(await client.waitForVideo(taskId, { timeoutMs, signal }));
  } catch (err) {
    if (err instanceof VideoFailedError || err instanceof WaitTimeoutError) return summarize(err.video);
    throw err;
  }
}

/**
 * The four Zebracat tools for the Vercel AI SDK, sharing one client:
 * zebracat_plan_video, zebracat_answer_question, zebracat_generate_video, zebracat_get_video.
 */
export function zebracatTools(options: ZebracatToolsOptions = {}) {
  const { apiKey, accessToken, auth } = options;
  const client = options.client ?? new Zebracat({ apiKey: apiKey || undefined, accessToken, auth });
  const planTimeoutMs = options.planTimeoutMs ?? 15 * 60 * 1000;
  const generateTimeoutMs = options.generateTimeoutMs ?? 30 * 60 * 1000;

  return {
    zebracat_plan_video: tool({
      description:
        "Plan an AI video with Zebracat from an idea, a script or an article link: writes the script, picks the " +
        "shots, voice and music, and returns the plan's title, length and exact price with a task_id. Planning is " +
        "free. Show the price to the user before calling zebracat_generate_video.",
      inputSchema: z.object({
        brief: z.string().describe("What the video is about, in the user's words: an idea, a full script or a link to an article."),
        seconds: z.number().positive().optional().describe("Length to aim for, in seconds. Leave out to let the plan decide."),
        aspect: z
          .enum(["vertical", "horizontal", "square"])
          .optional()
          .describe("vertical (9:16, TikTok, Reels, Shorts), horizontal (16:9, YouTube) or square (1:1)."),
        media_type: z.string().optional().describe("Kind of footage, for example ai_video or ai_image. Leave out to let the plan decide."),
        language: z.string().optional().describe("Spoken language by name, for example english or spanish."),
      }),
      execute: async ({ brief, seconds, aspect, media_type, language }, { abortSignal }) => {
        const opts = Object.fromEntries(
          Object.entries({ seconds, aspect, media_type, language }).filter(([, v]) => v !== undefined),
        );
        const body: Record<string, unknown> = { brief, auto_generate: false };
        if (Object.keys(opts).length) body.options = opts;
        const created = await client.createVideo(body as any, { signal: abortSignal });
        return wait(client, (created as any).task_id, planTimeoutMs, abortSignal);
      },
    }),

    zebracat_answer_question: tool({
      description:
        "When a Zebracat plan has phase needs_input, it asks the user one question. Send the user's answer here; " +
        "it returns the finished plan and its price. Spends nothing.",
      inputSchema: z.object({
        task_id: z.string().describe("The task_id from zebracat_plan_video."),
        question_id: z.string().describe("The id of the question the plan asked."),
        answer: z.string().describe("The user's answer: one of the question's options, or their own words."),
      }),
      execute: async ({ task_id, question_id, answer }, { abortSignal }) => {
        await client.answerVideoQuestion(task_id, { question_id, answer }, { signal: abortSignal });
        return wait(client, task_id, planTimeoutMs, abortSignal);
      },
    }),

    zebracat_generate_video: tool({
      description:
        "Make the video from a Zebracat plan and return its MP4 link and editor link. This spends the price " +
        "zebracat_plan_video showed, from the account's balance: call it only after the user said yes to that price.",
      inputSchema: z.object({
        task_id: z.string().describe("The task_id of a plan the user approved."),
        wait: z.boolean().default(true).describe("Wait for the finished MP4 (several minutes). False returns at once."),
      }),
      ...(options.requireApproval ? { needsApproval: true } : {}),
      execute: async ({ task_id, wait: shouldWait }, { abortSignal }) => {
        const started = await client.generateVideo(task_id, undefined, { signal: abortSignal });
        if (shouldWait === false) return summarize(started);
        return wait(client, task_id, generateTimeoutMs, abortSignal);
      },
    }),

    zebracat_get_video: tool({
      description:
        "Check a Zebracat video by task_id: its phase, price, question, MP4 link once completed, or error. Spends nothing.",
      inputSchema: z.object({
        task_id: z.string().describe("The task_id of a Zebracat video."),
      }),
      execute: async ({ task_id }, { abortSignal }) => summarize(await client.getVideo(task_id, { signal: abortSignal })),
    }),
  };
}
