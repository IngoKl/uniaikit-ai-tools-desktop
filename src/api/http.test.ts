// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { clientHeaderValue, createHttp, type FetchLike, type TokenSource } from "./http";

function tokens(initial: string | null, refreshed: string | null = null): TokenSource {
  return {
    getAccessToken: vi.fn(async () => initial),
    refreshAccessToken: vi.fn(async () => refreshed),
  };
}

const options = {
  clientHeader: "desktop/1.0.0 (test; caps=)",
  getLocale: () => "de",
};

describe("createHttp", () => {
  it("adds token, client identity and language", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response("{}"));
    const http = createHttp({ ...options, fetch: fetchMock, tokens: tokens("abc") });

    await http(new Request("https://platform.test/api/v1/me"));

    const sent = fetchMock.mock.calls[0]?.[0];
    expect(sent?.headers.get("Authorization")).toBe("Bearer abc");
    expect(sent?.headers.get("X-UniAiKit-Client")).toBe("desktop/1.0.0 (test; caps=)");
    expect(sent?.headers.get("Accept-Language")).toBe("de");
  });

  it("refreshes once on 401 and retries with the new token and the same body", async () => {
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 202 }));
    const source = tokens("old", "new");
    const http = createHttp({ ...options, fetch: fetchMock, tokens: source });

    const response = await http(
      new Request("https://platform.test/api/v1/runs/", { method: "POST", body: "payload" }),
    );

    expect(response.status).toBe(202);
    expect(source.refreshAccessToken).toHaveBeenCalledTimes(1);
    const retried = fetchMock.mock.calls[1]?.[0];
    expect(retried?.headers.get("Authorization")).toBe("Bearer new");
    expect(await retried?.text()).toBe("payload");
  });

  it("refreshes only once for concurrent 401s (single-flight)", async () => {
    let current = "old";
    const source: TokenSource = {
      getAccessToken: vi.fn(async () => current),
      refreshAccessToken: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        current = "new";
        return current;
      }),
    };
    const fetchMock = vi.fn<FetchLike>(async (request) =>
      request.headers.get("Authorization") === "Bearer new"
        ? new Response("{}")
        : new Response(null, { status: 401 }),
    );
    const http = createHttp({ ...options, fetch: fetchMock, tokens: source });

    const responses = await Promise.all(
      [1, 2, 3].map(() => http(new Request("https://platform.test/api/v1/me/"))),
    );

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(source.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("retries with a token refreshed meanwhile instead of refreshing again", async () => {
    let current = "old";
    const source: TokenSource = {
      getAccessToken: vi.fn(async () => current),
      refreshAccessToken: vi.fn(async () => "never"),
    };
    const fetchMock = vi.fn<FetchLike>(async (request) => {
      if (request.headers.get("Authorization") === "Bearer old") {
        current = "rotated-elsewhere";
        return new Response(null, { status: 401 });
      }
      return new Response("{}");
    });
    const http = createHttp({ ...options, fetch: fetchMock, tokens: source });

    const response = await http(new Request("https://platform.test/api/v1/me/"));

    expect(response.status).toBe(200);
    expect(source.refreshAccessToken).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[1]?.[0].headers.get("Authorization")).toBe(
      "Bearer rotated-elsewhere",
    );
  });

  it("returns the 401 when the refresh fails", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response(null, { status: 401 }));
    const http = createHttp({ ...options, fetch: fetchMock, tokens: tokens("old", null) });

    const response = await http(new Request("https://platform.test/api/v1/me"));

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not try to refresh when signed out", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response(null, { status: 401 }));
    const source = tokens(null, "never");
    const http = createHttp({ ...options, fetch: fetchMock, tokens: source });

    await http(new Request("https://platform.test/api/v1/client/config"));

    expect(source.refreshAccessToken).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[0].headers.has("Authorization")).toBe(false);
  });

  it("turns a failed fetch into a network ApiError", async () => {
    const http = createHttp({
      ...options,
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      tokens: tokens("abc"),
    });

    await expect(http(new Request("https://platform.test/api/v1/me"))).rejects.toMatchObject({
      name: "ApiError",
      code: "network_error",
      status: 0,
    });
  });
});

describe("createHttp when the token cannot be had", () => {
  const url = "https://platform.test/api/v1/me/";
  /** What the native core rejects with. */
  const coreError = (code: string) => ({ code, message: "for the log" });
  const http = (source: TokenSource, status = 200) =>
    createHttp({
      ...options,
      fetch: async () => new Response(null, { status }),
      tokens: source,
    });

  it("is a network error when the core has no connection to refresh it", async () => {
    const source = tokens("abc");
    vi.mocked(source.getAccessToken).mockRejectedValue(coreError("network_error"));

    await expect(http(source)(new Request(url))).rejects.toMatchObject({
      name: "ApiError",
      code: "network_error",
      isNetwork: true,
    });
  });

  it("is a server error when the token endpoint answers without a token", async () => {
    const source = tokens("abc");
    vi.mocked(source.getAccessToken).mockRejectedValue(coreError("invalid_response"));

    await expect(http(source)(new Request(url))).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
    });
  });

  it("is a network error for every request that waits for the same refresh", async () => {
    const source = tokens("old");
    vi.mocked(source.refreshAccessToken).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw coreError("network_error");
    });
    const send = http(source, 401);

    const results = await Promise.allSettled([1, 2].map(() => send(new Request(url))));

    expect(source.refreshAccessToken).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { name: "ApiError", code: "network_error" },
      });
    }
  });

  it("leaves a failing credential store to be worded as one", async () => {
    const source = tokens("abc");
    const error = coreError("credential_store_error");
    vi.mocked(source.getAccessToken).mockRejectedValue(error);

    await expect(http(source)(new Request(url))).rejects.toBe(error);
  });
});

describe("clientHeaderValue", () => {
  it("formats version, os and capabilities", () => {
    expect(clientHeaderValue("1.2.3", "windows 10.0.26100", ["a", "b"])).toBe(
      "desktop/1.2.3 (windows 10.0.26100; caps=a,b)",
    );
  });
});
