/**
 * A fake LLM provider for API tests: a local server that speaks OpenAI's
 * `POST /chat/completions` (streamed when the request asks for it), so `runAgent`
 * runs for real without a model. It points the engine at itself through the
 * environment.
 */

export interface FakeTurn {
  text?: string;
  /** `arguments` as text is sent as it is: a model may write JSON that does not parse. */
  toolCalls?: { name: string; arguments: Record<string, unknown> | string }[];
  /** The provider refuses the request (400) with this message. */
  error?: string;
  /** Awaited before this turn is answered: to change the database between turns. */
  before?: () => void | Promise<void>;
  /** What this answer cost. Default: one token each way (not reported when streamed). */
  usage?: { in: number; out: number };
  /** The model declines with this text, as OpenAI reports it: with no content (not when streamed). */
  refusal?: string;
  /** The model it says answered (when not streamed). Default: the one asked for. */
  model?: string;
  /** Why the model stopped, instead of the usual `stop` or `tool_calls`. */
  finishReason?: string;
}

/** The same answer in pieces, as the API streams it: the text one character at a time. */
function streamed(model: string, text = "", toolCalls?: object[]): Response {
  const chunk = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-stream",
      object: "chat.completion.chunk",
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
  const pieces = [...text].map((content) => chunk({ content }));
  if (toolCalls) {
    pieces.push(chunk({ tool_calls: toolCalls.map((call, index) => ({ index, ...call })) }));
  }
  pieces.push(chunk({}, toolCalls ? "tool_calls" : "stop"), "data: [DONE]\n\n");
  return new Response(pieces.join(""), { headers: { "content-type": "text/event-stream" } });
}

const ENV = ["KITSUDEN_LLM_PROVIDER", "OPENAI_API_KEY", "OPENAI_BASE_URL"] as const;

/**
 * Answers the given turns in order and repeats the last one past the end.
 * `requests` holds the body of every completion request. `stop()` closes the
 * server and restores the environment.
 */
export function startFakeLlm(turns: FakeTurn[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies read in tests
  const requests: any[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions")) {
        return new Response("Not found", { status: 404 });
      }
      const body = (await request.json()) as { model: string; stream?: boolean };
      const n = requests.push(body);
      const turn = turns[Math.min(n, turns.length) - 1] ?? {};
      await turn.before?.();
      if (turn.error !== undefined) {
        const error = { message: turn.error, type: "invalid_request_error", code: "bad_prompt" };
        return Response.json({ error }, { status: 400 });
      }
      const toolCalls = turn.toolCalls?.map((call, i) => ({
        id: `call_${n}_${i}`,
        type: "function",
        function: {
          name: call.name,
          arguments:
            typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments),
        },
      }));
      if (body.stream) return streamed(body.model, turn.text, toolCalls);
      const usage = turn.usage ?? { in: 1, out: 1 };
      return Response.json({
        id: `chatcmpl-${n}`,
        object: "chat.completion",
        created: 0,
        model: turn.model ?? body.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: turn.text ?? null,
              ...(turn.refusal === undefined ? {} : { refusal: turn.refusal }),
              ...(toolCalls ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: turn.finishReason ?? (toolCalls ? "tool_calls" : "stop"),
          },
        ],
        usage: {
          prompt_tokens: usage.in,
          completion_tokens: usage.out,
          total_tokens: usage.in + usage.out,
        },
      });
    },
  });

  const saved = ENV.map((name) => [name, process.env[name]] as const);
  const url = `http://127.0.0.1:${server.port}`;
  process.env.KITSUDEN_LLM_PROVIDER = "openai";
  process.env.OPENAI_API_KEY = "test";
  process.env.OPENAI_BASE_URL = url;

  return {
    requests,
    url,
    stop() {
      server.stop(true);
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}
