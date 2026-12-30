import type { Metadata } from "next";
import LoginForm, { AuthUnavailable } from "@/components/LoginForm";
import { getMessages } from "@/lib/i18n";
import { getRequestLocale } from "@/lib/i18n-server";
import {
  readWebAuthConfig,
  sanitizeNextPath,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return {
    title: getMessages(locale).metadata.authTitle,
    robots: { index: false, follow: false },
  };
}

interface AuthPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

export default async function AuthPage({ searchParams }: AuthPageProps) {
  const rawNext = (await searchParams).next;
  const nextPath = sanitizeNextPath(
    Array.isArray(rawNext) ? rawNext[0] : rawNext,
  );

  let sessionTtlSeconds;
  try {
    sessionTtlSeconds = readWebAuthConfig().sessionTtlSeconds;
  } catch (error) {
    if (!(error instanceof WebAuthConfigurationError)) throw error;
    return <AuthUnavailable />;
  }

  return <LoginForm nextPath={nextPath} sessionTtlSeconds={sessionTtlSeconds} />;
}
