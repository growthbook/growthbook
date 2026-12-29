import type { ModelMessage } from "ai";
import { _withAnthropicCacheBreakpoint } from "back-end/src/enterprise/services/ai";

const cacheControl = { type: "ephemeral" };

const toolSteps = (count: number): ModelMessage[] =>
  Array.from({ length: count }, (_, i): ModelMessage[] => [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: `call-${i}`,
          toolName: "callApi",
          input: {},
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: `call-${i}`,
          toolName: "callApi",
          output: { type: "text", value: "ok" },
        },
      ],
    },
  ]).flat();

const breakpointIndexes = (messages: ModelMessage[]) =>
  messages.flatMap((m, i) =>
    m.providerOptions?.anthropic?.cacheControl ? [i] : [],
  );

describe("Anthropic cache breakpoints", () => {
  const system: ModelMessage = {
    role: "system",
    content: "Stable instructions",
    providerOptions: { anthropic: { cacheControl } },
  };

  it("keeps the previous user message cached after a long tool loop", () => {
    const messages: ModelMessage[] = [
      system,
      { role: "user", content: "First request" },
      ...toolSteps(12),
      { role: "assistant", content: "Done" },
      { role: "user", content: "Second request" },
    ];

    expect(breakpointIndexes(_withAnthropicCacheBreakpoint(messages))).toEqual([
      0, 1, 27,
    ]);
  });

  it("stays within Claude's limit of 4 and clears older breakpoints", () => {
    const messages: ModelMessage[] = [
      system,
      {
        role: "user",
        content: "First request",
        providerOptions: { anthropic: { cacheControl, customOption: true } },
      },
      { role: "assistant", content: "Done" },
      { role: "user", content: "Second request" },
      { role: "assistant", content: "Done" },
      { role: "user", content: "Third request" },
      ...toolSteps(2),
    ];

    const result = _withAnthropicCacheBreakpoint(messages);

    expect(breakpointIndexes(result)).toEqual([0, 3, 5, 9]);
    expect(result[1]?.providerOptions?.anthropic).toEqual({
      customOption: true,
    });
  });
});
