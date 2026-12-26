export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerClientAddress } = await import("@/lib/client-address");
    registerClientAddress();
  }
}
