import { describe, expect, it } from "vite-plus/test";
import { CHAT_QUOTE_MAX_LENGTH, chatSendInput, cutQuote } from "./chat";

describe("cutQuote", () => {
  it("flattens line breaks and leaves a short message whole", () => {
    expect(cutQuote("one\n\ntwo   three")).toBe("one two three");
  });

  it("cuts a long message to the quote length with an ellipsis, never inside an emoji", () => {
    const long = cutQuote("😂".repeat(CHAT_QUOTE_MAX_LENGTH + 20));
    expect(Array.from(long)).toHaveLength(CHAT_QUOTE_MAX_LENGTH);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe("chatSendInput", () => {
  const clientId = crypto.randomUUID();
  it("trims the ends, keeps inner line breaks and needs a uuid client id", () => {
    expect(chatSendInput.parse({ body: " a\nb ", clientId }).body).toBe("a\nb");
    expect(chatSendInput.safeParse({ body: "a", clientId: "nope" }).success).toBe(false);
    expect(chatSendInput.safeParse({ body: "   ", clientId }).success).toBe(false);
  });
});
