/**
 * A fake LLM provider for API tests: a local server that speaks OpenAI's
 * `POST /chat/completions` (no streaming), so `runAgent` runs for real without a
 * model. It points the engine at itself through the environment.
 */

export interface FakeTurn {
  text?: string;
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  /** The provider refuses the request (400) with this message. */
  error?: string;
  /** Awaited before this turn is answered: to change the database between turns. */
  before?: () => void | Promise<void>;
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
      const body = (await request.json()) as { model: string };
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
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      }));
      return Response.json({
        id: `chatcmpl-${n}`,
        object: "chat.completion",
        created: 0,
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: turn.text ?? null,
              ...(toolCalls ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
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
