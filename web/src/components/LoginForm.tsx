"use client";

import { Activity, AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { useLocale } from "@/components/LocaleProvider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { responseError } from "@/lib/http";
import { formatSessionDuration } from "@/lib/i18n";

interface LoginFormProps {
  nextPath: string;
  sessionTtlSeconds: number;
}

export function AuthUnavailable() {
  const { messages } = useLocale();

  useEffect(() => {
    document.title = messages.metadata.authTitle;
  }, [messages.metadata.authTitle]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-4 text-center">
      <div className="space-y-2">
        <h1 className="text-xl font-semibold">
          {messages.auth.unavailableTitle}
        </h1>
        <p className="text-sm text-muted-foreground">
          {messages.auth.unavailableDescription}
        </p>
      </div>
      <LanguageSwitcher />
    </main>
  );
}

export default function LoginForm({
  nextPath,
  sessionTtlSeconds,
}: LoginFormProps) {
  const { locale, messages } = useLocale();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    document.title = messages.metadata.authTitle;
  }, [messages.metadata.authTitle]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: form.get("token") }),
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        setError(
          responseError(payload) ?? messages.auth.failedStatus(response.status),
        );
        return;
      }

      window.location.replace(nextPath);
    } catch {
      setError(messages.auth.networkError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <section className="w-full max-w-sm" aria-labelledby="auth-title">
        <Card className="animate-in fade-in-0 slide-in-from-bottom-2 duration-300 shadow-sm">
          <CardHeader className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex size-7 items-center justify-center rounded-md bg-success/15 text-success dark:bg-success/20">
                  <Activity className="size-4" aria-hidden="true" />
                </span>
                <span className="text-sm font-semibold tracking-tight text-foreground">
                  ot-mon
                </span>
              </div>
              <LanguageSwitcher />
            </div>
            <div className="space-y-1.5">
              <CardTitle>
                <h1
                  id="auth-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  {messages.auth.title}
                </h1>
              </CardTitle>
              <CardDescription>{messages.auth.description}</CardDescription>
            </div>
          </CardHeader>

          <CardContent>
            <form method="post" action="/api/auth/login" onSubmit={submit}>
              <div className="flex flex-col gap-2">
                <Label htmlFor="auth-token">{messages.auth.tokenLabel}</Label>
                <Input
                  id="auth-token"
                  name="token"
                  type="password"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  required
                  disabled={submitting}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "auth-error" : undefined}
                />
              </div>

              <div aria-live="polite">
                {error ? (
                  <Alert
                    variant="destructive"
                    className="mt-4 animate-in fade-in-0 slide-in-from-top-1 duration-200"
                  >
                    <AlertCircle className="size-4" aria-hidden="true" />
                    <AlertDescription id="auth-error">{error}</AlertDescription>
                  </Alert>
                ) : null}
              </div>

              <Button
                type="submit"
                className="mt-5 w-full"
                disabled={submitting}
              >
                {submitting ? (
                  <>
                    <Loader2
                      className="size-4 animate-spin"
                      aria-hidden="true"
                    />
                    {messages.auth.submitting}
                  </>
                ) : (
                  messages.auth.submit
                )}
              </Button>
            </form>
          </CardContent>

          <CardFooter className="justify-center border-t">
            <p className="flex items-center gap-1.5 text-center text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {messages.auth.sessionNote(
                  formatSessionDuration(sessionTtlSeconds, locale),
                )}
              </span>
            </p>
          </CardFooter>
        </Card>
      </section>
    </main>
  );
}
