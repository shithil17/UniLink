import { describe, expect, it } from "vite-plus/test";
import { findMentions, mentionedUsernames } from "./mentions";

describe("mentionedUsernames", () => {
  it("reads names in text order, lowercase and distinct", () => {
    expect(mentionedUsernames("hi @Bob, @ann_1 and @BOB again")).toEqual(["bob", "ann_1"]);
  });

  it("needs a name of the right length, ending the word", () => {
    expect(mentionedUsernames("@ab @abc @a_very_long_name_that_is_too_long")).toEqual(["abc"]);
    expect(mentionedUsernames("@bob!")).toEqual(["bob"]);
    expect(mentionedUsernames("@")).toEqual([]);
  });

  it("does not read an email address as a mention", () => {
    expect(mentionedUsernames("write to a@bcd.com or x_1@mail.org")).toEqual([]);
    expect(mentionedUsernames("someone@www.nsu.edu")).toEqual([]);
    expect(mentionedUsernames("@www.nsu.edu")).toEqual([]);
  });

  it("does not read a mention inside a link", () => {
    expect(mentionedUsernames("https://example.com/@ann_1/profile")).toEqual([]);
    expect(mentionedUsernames("www.nsu.edu/@ann_1 but @bob yes")).toEqual(["bob"]);
  });

  it("gives the span of the @ and the name", () => {
    expect(findMentions("hi @Bob!")).toEqual([{ start: 3, end: 7, name: "Bob", username: "bob" }]);
  });
});
