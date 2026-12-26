import type { Metadata } from "next";
import LoginForm from "@/components/LoginForm";
import {
  readWebAuthConfig,
  sanitizeNextPath,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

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

  let sessionTtlSeconds;
  try {
    sessionTtlSeconds = readWebAuthConfig().sessionTtlSeconds;
  } catch (error) {
    if (!(error instanceof WebAuthConfigurationError)) throw error;
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-2 p-4 text-center">
        <h1 className="text-xl font-semibold">外网登录暂不可用</h1>
        <p className="text-sm text-muted-foreground">
          请从可信内网访问，或检查服务端的令牌和会话配置。
        </p>
      </main>
    );
  }

  return <LoginForm nextPath={nextPath} sessionTtlSeconds={sessionTtlSeconds} />;
}
