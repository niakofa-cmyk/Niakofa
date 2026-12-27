import { CreateGratitudeBody, resolveGratitudeAttribution } from "../gratitude-attribution";

describe("CreateGratitudeBody", () => {
  it("rejects fractional, negative, and zero ids", () => {
    for (const bad of [1.5, -2, 0, Number.NaN]) {
      expect(CreateGratitudeBody.safeParse({ message: "Thank you so much", request_id: bad }).success).toBe(false);
      expect(CreateGratitudeBody.safeParse({ message: "Thank you so much", helper_id: bad }).success).toBe(false);
    }
  });

  it("rejects whitespace-only and overlong messages, trims valid ones", () => {
    expect(CreateGratitudeBody.safeParse({ message: "   " }).success).toBe(false);
    expect(CreateGratitudeBody.safeParse({ message: "x".repeat(501) }).success).toBe(false);
    const parsed = CreateGratitudeBody.parse({ message: "  Thank you!  " });
    expect(parsed.message).toBe("Thank you!");
  });

  it("accepts a general post with no attribution", () => {
    expect(CreateGratitudeBody.safeParse({ message: "Grateful for this community" }).success).toBe(true);
  });
});

describe("resolveGratitudeAttribution", () => {
  const request = { requester_id: 10, helper_id: 20, title: "Groceries run" };
  const helper = { name: "Real Helper" };

  it("derives helper and title from the request, ignoring client-supplied names", () => {
    const result = resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5, helper_id: 20, helper_name: "Fake Name", request_title: "Fake title" },
      request,
      helper,
    });
    expect(result).toEqual({
      ok: true,
      request_id: 5,
      helper_id: 20,
      helper_name: "Real Helper",
      request_title: "Groceries run",
    });
  });

  it("rejects gratitude tied to someone else's request", () => {
    const result = resolveGratitudeAttribution({
      authorId: 99,
      body: { message: "Thanks!", request_id: 5 },
      request,
      helper,
    });
    expect(result).toEqual({ ok: false, status: 403, error: "You can only post gratitude for your own request" });
  });

  it("rejects naming a helper who did not help on the request", () => {
    const result = resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5, helper_id: 77 },
      request,
      helper,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(400);
  });

  it("404s unknown request and unknown general-post helper", () => {
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
      request: null,
      helper: null,
    })).toEqual({ ok: false, status: 404, error: "Request not found" });
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", helper_id: 77 },
      request: null,
      helper: null,
    })).toEqual({ ok: false, status: 404, error: "Helper not found" });
  });

  it("general post names the real helper; unattributed post strips client names", () => {
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", helper_id: 20, helper_name: "Fake Name", request_title: "Fake" },
      request: null,
      helper,
    })).toEqual({ ok: true, request_id: null, helper_id: 20, helper_name: "Real Helper", request_title: null });

    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", helper_name: "Fake Name", request_title: "Fake" },
      request: null,
      helper: null,
    })).toEqual({ ok: true, request_id: null, helper_id: null, helper_name: null, request_title: null });
  });
});
