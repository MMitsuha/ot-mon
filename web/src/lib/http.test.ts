import { describe, expect, test } from "bun:test";
import {
  ApiRequestError,
  buildApiUrl,
  describeRequestError,
  fetchJson,
  isUnauthorized,
} from "@/lib/http";

describe("buildApiUrl", () => {
  test("encodes query values", () => {
    expect(
      buildApiUrl("/api/speed", {
        device: "router&lab:8080",
        hours: 24,
      }),
    ).toBe("/api/speed?device=router%26lab%3A8080&hours=24");
  });
});

describe("fetchJson", () => {
  test("returns a successful JSON payload", async () => {
    const payload = await fetchJson<{ value: number }>(
      "/api/example",
      async () => Response.json({ value: 42 }),
    );
    expect(payload).toEqual({ value: 42 });
  });

  test("throws a structured error for a failed response", async () => {
    const request = async () =>
      Response.json(
        { error: "device is required" },
        { status: 400, statusText: "Bad Request" },
      );

    try {
      await fetchJson("/api/speed", request);
      throw new Error("request unexpectedly succeeded");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiRequestError);
      expect(error).toMatchObject({
        url: "/api/speed",
        status: 400,
        message: "400 Bad Request: device is required",
      });
    }
  });

  test("falls back to a string message when error is not a string", async () => {
    const request = async () =>
      Response.json({ error: {}, message: "invalid date" }, { status: 400 });
    expect(fetchJson("/api/example", request)).rejects.toMatchObject({
      message: "400: invalid date",
    });
  });

  test("preserves HTTP status when an error body is not JSON", async () => {
    expect(
      fetchJson(
        "/api/example",
        async () =>
          new Response("unavailable", {
            status: 503,
            statusText: "Service Unavailable",
          }),
      ),
    ).rejects.toMatchObject({
      status: 503,
      message: "503 Service Unavailable",
    });
  });

  test("reports a request that got no response", async () => {
    expect(
      fetchJson("/api/devices", async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toMatchObject({
      url: "/api/devices",
      status: 0,
      message: "Failed to fetch",
    });
  });
});

describe("describeRequestError", () => {
  test("names the failed path and its status", () => {
    expect(
      describeRequestError(
        new ApiRequestError(
          "/api/speed?device=10.0.0.1&hours=24",
          502,
          "502 Bad Gateway",
        ),
      ),
    ).toBe("/api/speed responded 502 Bad Gateway.");
    expect(
      describeRequestError(
        new ApiRequestError("/api/devices", 0, "Failed to fetch"),
      ),
    ).toBe("/api/devices could not be reached.");
    expect(describeRequestError(new Error("boom"))).toBe(
      "The dashboard API could not be reached.",
    );
  });

  test("recognizes an expired session", () => {
    expect(isUnauthorized(new ApiRequestError("/api/speed", 401, "401"))).toBe(
      true,
    );
    expect(isUnauthorized(new ApiRequestError("/api/speed", 403, "403"))).toBe(
      false,
    );
    expect(isUnauthorized(new Error("401"))).toBe(false);
  });
});
