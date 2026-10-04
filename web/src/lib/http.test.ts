import { describe, expect, test } from "bun:test";
import { ApiRequestError, buildApiUrl, fetchJson } from "@/lib/http";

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
});
