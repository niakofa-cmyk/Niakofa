import { CreateGratitudeBody, resolveGratitudeAttribution } from "../gratitude-attribution";

describe("CreateGratitudeBody", () => {
  it("requires a positive integer request id", () => {
    for (const bad of [1.5, -2, 0, Number.NaN]) {
      expect(CreateGratitudeBody.safeParse({ message: "Thank you so much", request_id: bad }).success).toBe(false);
    }
    expect(CreateGratitudeBody.safeParse({ message: "Thank you so much" }).success).toBe(false);
  });

  it("rejects client-supplied attribution and invalid messages", () => {
    expect(CreateGratitudeBody.safeParse({
      message: "Thank you so much",
      request_id: 5,
      helper_id: 20,
    }).success).toBe(false);
    expect(CreateGratitudeBody.safeParse({ message: "   " }).success).toBe(false);
    expect(CreateGratitudeBody.safeParse({ message: "x".repeat(501), request_id: 5 }).success).toBe(false);
    const parsed = CreateGratitudeBody.parse({ request_id: 5, message: "  Thank you!  " });
    expect(parsed.message).toBe("Thank you!");
  });
});

describe("resolveGratitudeAttribution", () => {
  const request = { requester_id: 10, helper_id: 20, title: "Groceries run", status: "completed" };
  const helper = { name: "Real Helper" };

  it("derives helper and title from the completed request", () => {
    const result = resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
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
    expect(result).toEqual({ ok: false, status: 403, error: "You can only thank the helper on your own request" });
  });

  it("rejects requests that are not completed or have no assigned helper", () => {
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
      request: { ...request, status: "claimed" },
      helper,
    })).toEqual({
      ok: false,
      status: 409,
      error: "A completed request with an assigned helper is required",
    });
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
      request: { ...request, helper_id: null },
      helper: null,
    }).ok).toBe(false);
  });

  it("404s an unknown request or missing assigned helper", () => {
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
      request: null,
      helper: null,
    })).toEqual({ ok: false, status: 404, error: "Request not found" });
    expect(resolveGratitudeAttribution({
      authorId: 10,
      body: { message: "Thanks!", request_id: 5 },
      request,
      helper: null,
    })).toEqual({ ok: false, status: 404, error: "Helper not found" });
  });
});
