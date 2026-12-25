"use client";

import { Activity, AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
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

export default function LoginForm({ nextPath }: { nextPath: string }) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: form.get("username"),
          password: form.get("password"),
        }),
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        setError(responseError(payload) ?? `登录失败（${response.status}）`);
        return;
      }

      window.location.replace(nextPath);
    } catch {
      setError("暂时无法连接服务器，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <section className="w-full max-w-sm" aria-labelledby="auth-title">
        <Card className="animate-in fade-in-0 slide-in-from-bottom-2 duration-300 shadow-sm">
          <CardHeader className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-md bg-success/15 text-success dark:bg-success/20">
                <Activity className="size-4" aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold tracking-tight text-foreground">
                ot-mon
              </span>
            </div>
            <div className="space-y-1.5">
              <CardTitle>
                <h1
                  id="auth-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  需要身份验证
                </h1>
              </CardTitle>
              <CardDescription>
                登录后才能访问监控数据与设备管理。
              </CardDescription>
            </div>
          </CardHeader>

          <CardContent>
            <form onSubmit={submit}>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="auth-username">用户名</Label>
                  <Input
                    id="auth-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    autoFocus
                    required
                    disabled={submitting}
                    aria-invalid={error ? true : undefined}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <Label htmlFor="auth-password">密码</Label>
                  <Input
                    id="auth-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    disabled={submitting}
                    aria-invalid={error ? true : undefined}
                  />
                </div>
              </div>

              <div aria-live="polite">
                {error ? (
                  <Alert
                    variant="destructive"
                    className="mt-4 animate-in fade-in-0 slide-in-from-top-1 duration-200"
                  >
                    <AlertCircle className="size-4" aria-hidden="true" />
                    <AlertDescription>{error}</AlertDescription>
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
                    正在验证…
                  </>
                ) : (
                  "登录"
                )}
              </Button>
            </form>
          </CardContent>

          <CardFooter className="justify-center border-t">
            <p className="flex items-center gap-1.5 text-center text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
              <span>凭据仅用于建立受保护的浏览器会话</span>
            </p>
          </CardFooter>
        </Card>
      </section>
    </main>
  );
}
