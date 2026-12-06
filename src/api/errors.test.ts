// @vitest-environment node
import { describe, expect, it } from "vitest";
import { apiErrorFromResponse, parseRetryAfter } from "./errors";

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

describe("apiErrorFromResponse", () => {
  it("reads the platform envelope and keeps extra fields", async () => {
    const error = await apiErrorFromResponse(
      json(402, {
        success: false,
        error: "insufficient_credits",
        detail: "Nicht genug Credits.",
        balance: "0.00",
        credits_exhausted: true,
      }),
    );

    expect(error.status).toBe(402);
    expect(error.code).toBe("insufficient_credits");
    expect(error.detail).toBe("Nicht genug Credits.");
    expect(error.extra).toEqual({ balance: "0.00", credits_exhausted: true });
    expect(error.isPaymentRequired).toBe(true);
  });

  it("reads Retry-After from the header on 429", async () => {
    const error = await apiErrorFromResponse(
      json(
        429,
        { success: false, error: "rate_limited", detail: "Bitte warte." },
        { "Retry-After": "30" },
      ),
    );

    expect(error.isRateLimited).toBe(true);
    expect(error.retryAfterSeconds).toBe(30);
  });

  it("recognises an outdated client", async () => {
    const error = await apiErrorFromResponse(
      json(426, {
        success: false,
        error: "client_outdated",
        detail: "Bitte aktualisieren.",
        min_client_version: "1.1.0",
      }),
    );

    expect(error.isClientOutdated).toBe(true);
    expect(error.extra.min_client_version).toBe("1.1.0");
  });

  it("falls back to a generic code when the body is not the envelope", async () => {
    const error = await apiErrorFromResponse(
      new Response("<html>Bad gateway</html>", { status: 502 }),
    );

    expect(error.code).toBe("server_error");
    expect(error.detail).toBe("");
  });
});

describe("parseRetryAfter", () => {
  it("parses seconds and HTTP dates", () => {
    const now = Date.parse("2026-12-06T12:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(120);
    expect(parseRetryAfter("Sun, 06 Dec 2026 12:01:00 GMT", now)).toBe(60);
    expect(parseRetryAfter(null, now)).toBeUndefined();
    expect(parseRetryAfter("soon", now)).toBeUndefined();
  });
});
