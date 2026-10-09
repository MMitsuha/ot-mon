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

function errorDetail(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;

  const record = payload as Record<string, unknown>;
  if (typeof record.error === "string") return record.error;
  if (typeof record.message === "string") return record.message;
  return null;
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
    let detail: string | null = null;
    try {
      detail = errorDetail(await response.json());
    } catch {
      // A non-JSON error response still has a useful HTTP status.
    }

    const status = `${response.status} ${response.statusText}`.trim();
    throw new ApiRequestError(
      url,
      response.status,
      detail ? `${status}: ${detail}` : status,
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
export function describeRequestError(error: unknown): string {
  if (!(error instanceof ApiRequestError)) {
    return "The dashboard API could not be reached.";
  }
  const path = error.url.split("?")[0];
  return error.status === 0
    ? `${path} could not be reached.`
    : `${path} responded ${error.message}.`;
}
