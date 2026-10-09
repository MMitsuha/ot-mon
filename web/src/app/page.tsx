import { cookies } from "next/headers";
import Dashboard from "@/components/Dashboard";
import { DEFAULT_HOURS, parseRangeParam } from "@/lib/time-range";
import { AUTH_COOKIE_NAME } from "@/lib/web-auth";

interface HomeProps {
  searchParams: Promise<{
    device?: string | string[];
    range?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function Home({ searchParams }: HomeProps) {
  const [cookieStore, query] = await Promise.all([cookies(), searchParams]);

  return (
    <Dashboard
      initialDevice={first(query.device)?.trim() ?? ""}
      initialHours={parseRangeParam(first(query.range)) ?? DEFAULT_HOURS}
      canSignOut={cookieStore.has(AUTH_COOKIE_NAME)}
    />
  );
}
