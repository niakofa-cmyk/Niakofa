import { maskAnonymousHelper } from "../anonymous-giving";

describe("maskAnonymousHelper", () => {
  const anonymous = new Set([7]);

  it("masks name and drops helper_id for anonymous givers", () => {
    const post = { id: 1, helper_id: 7, helper_name: "Real Name", message: "thanks" };
    expect(maskAnonymousHelper(post, anonymous)).toEqual({
      id: 1,
      helper_id: null,
      helper_name: "Anonymous",
      message: "thanks",
    });
  });

  it("leaves non-anonymous helpers unchanged", () => {
    const post = { id: 2, helper_id: 8, helper_name: "Public Helper" };
    expect(maskAnonymousHelper(post, anonymous)).toBe(post);
  });

  it("leaves posts without a helper unchanged", () => {
    const post = { id: 3, helper_id: null, helper_name: null };
    expect(maskAnonymousHelper(post, anonymous)).toBe(post);
  });
});
