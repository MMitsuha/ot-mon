import Dashboard from "@/components/Dashboard";
import { cookies } from "next/headers";
import { AUTH_COOKIE_NAME } from "@/lib/web-auth";

export default async function Home() {
  const hasBrowserSession = (await cookies()).has(AUTH_COOKIE_NAME);

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#ededed]">
            ot-mon
          </h1>
          <p className="mt-1 text-sm text-[#888]">
            PPPoE multi-dial monitoring dashboard
          </p>
        </div>
        {hasBrowserSession ? (
          <form action="/api/auth/logout" method="post">
            <button
              type="submit"
              className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] px-3 py-2 text-xs text-[var(--text-secondary)] transition hover:border-[var(--card-border-hover)] hover:text-[var(--text-primary)]"
            >
              退出
            </button>
          </form>
        ) : null}
      </header>
      <Dashboard />
    </main>
  );
}
