import type { Metadata } from "next";
import LoginForm from "@/components/LoginForm";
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

  return <LoginForm nextPath={nextPath} />;
}
