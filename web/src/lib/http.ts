import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";

type FetchLike = (url: string) => Promise<Response>;

export class ApiRequestError extends Error {
  constructor(
    readonly url: string,
    /** HTTP status, or 0 when the request got no response at all. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** Read a string from an error response without assuming its shape. */
export function responseError(
  payload: unknown,
  field: "error" | "message" = "error",
): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === "string" ? value : null;
}

export async function fetchJson<T>(
  url: string,
  request: FetchLike = fetch,
): Promise<T> {
  let response: Response;
  try {
    response = await request(url);
  } catch (error) {
    throw new ApiRequestError(
      url,
      0,
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const detail = responseError(payload) ?? responseError(payload, "message");
    const status = `${response.status} ${response.statusText}`.trim();
    throw new ApiRequestError(
      url,
      response.status,
      detail && detail.toLowerCase() !== response.statusText.toLowerCase()
        ? `${status}: ${detail}`
        : status,
    );
  }

  return (await response.json()) as T;
}

export function buildApiUrl(
  path: string,
  query: Record<string, string | number>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    searchParams.set(key, String(value));
  }
  return `${path}?${searchParams.toString()}`;
}

/** The session expired or never existed; the user has to log in again. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 401;
}

/** One sentence naming the request that failed, e.g. for an error banner. */
export function describeRequestError(
  error: unknown,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const { http } = getMessages(locale);
  if (!(error instanceof ApiRequestError)) {
    return http.apiUnreachable;
  }
  const path = error.url.split("?")[0];
  return error.status === 0
    ? http.pathUnreachable(path)
    : http.pathResponded(path, error.message);
}
