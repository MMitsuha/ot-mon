type FetchLike = (url: string) => Promise<Response>;

export class ApiRequestError extends Error {
  constructor(
    readonly url: string,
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
  const response = await request(url);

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
