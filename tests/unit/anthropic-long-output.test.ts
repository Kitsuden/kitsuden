/**
 * The Anthropic SDK refuses a request that is not streamed above 21,333 output
 * tokens: the provider streams it inside and returns the whole message.
 */

import { describe, expect, it, vi } from "vitest";

import { AnthropicProvider } from "../../apps/api/src/services/llm/anthropic-provider";

const MESSAGE = {
  content: [{ type: "text", text: "whole answer" }],
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 2 },
};

function providerWithFakeClient(fallbacks: boolean) {
  const api = () => ({
    create: vi.fn(async () => MESSAGE),
    stream: vi.fn(() => ({ on: vi.fn(), finalMessage: async () => MESSAGE })),
  });
  const client = { messages: api(), beta: { messages: api() } };
  const provider = new AnthropicProvider({ apiKey: "test", fallbacks });
  // The SDK is imported on first use: the fake takes its place before that.
  (provider as unknown as { clientPromise: Promise<unknown> }).clientPromise =
    Promise.resolve(client);
  return { provider, client };
}

const ask = (maxTokens: number) => ({
  messages: [{ role: "user" as const, content: "write a long report" }],
  maxTokens,
});

describe("AnthropicProvider.complete with a long output", () => {
  it.each([
    ["the plain API", false],
    ["the beta API with fallbacks", true],
  ])("streams above 21,333 tokens and returns the whole message (%s)", async (_, fallbacks) => {
    const { provider, client } = providerWithFakeClient(fallbacks);
    const messages = fallbacks ? client.beta.messages : client.messages;

    const response = await provider.complete(ask(32_000));

    expect(response.content).toBe("whole answer");
    expect(messages.stream).toHaveBeenCalledOnce();
    expect(client.messages.create).not.toHaveBeenCalled();
    expect(client.beta.messages.create).not.toHaveBeenCalled();
  });

  it("does not stream at 16,000 tokens", async () => {
    const { provider, client } = providerWithFakeClient(false);

    const response = await provider.complete(ask(16_000));

    expect(response.content).toBe("whole answer");
    expect(client.messages.create).toHaveBeenCalledOnce();
    expect(client.messages.stream).not.toHaveBeenCalled();
  });
});
