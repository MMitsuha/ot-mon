import type { Metadata } from "next";
import AuthDialog from "@/components/AuthDialog";
import { sanitizeNextPath } from "@/lib/web-auth";

export const metadata: Metadata = {
  title: "身份验证 · ot-mon",
  robots: { index: false, follow: false },
};

interface AuthPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

export default async function AuthPage({ searchParams }: AuthPageProps) {
  const rawNext = (await searchParams).next;
  const nextPath = sanitizeNextPath(
    Array.isArray(rawNext) ? rawNext[0] : rawNext,
  );

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(14,165,233,0.12),transparent_38%)]"
      />
      <div className="relative z-10 w-full max-w-sm">
        <AuthDialog nextPath={nextPath} />
      </div>
    </main>
  );
}
