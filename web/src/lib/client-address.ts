import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import {
  clientAddressChain,
  readInternalAccessConfig,
} from "@/lib/trusted-network";
import { WebAuthConfigurationError } from "@/lib/web-auth";

// NextRequest has no socket. Check the peer at the Node HTTP boundary,
// before Next.js supplies its own X-Forwarded-For default.
export function registerClientAddress() {
  let config;
  try {
    config = readInternalAccessConfig();
  } catch (error) {
    // The proxy will return 503 for a malformed proxy list.
    if (error instanceof WebAuthConfigurationError) return;
    throw error;
  }
  subscribe("http.server.request.start", (message) => {
    const { request } = message as { request: IncomingMessage };
    const forwarded = request.headers["x-forwarded-for"];
    request.headers["x-forwarded-for"] = clientAddressChain(
      request.socket.remoteAddress,
      Array.isArray(forwarded) ? forwarded.join(",") : forwarded,
      config,
    );
  });
}
