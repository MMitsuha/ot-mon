"use client";

import { type FormEvent, useState } from "react";

interface AuthDialogProps {
  nextPath: string;
}

function responseError(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const error = (payload as Record<string, unknown>).error;
  return typeof error === "string" ? error : null;
}

export default function AuthDialog({ nextPath }: AuthDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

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
      const payload: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        setError(responseError(payload) ?? `登录失败（${response.status}）`);
        return;
      }

      window.location.replace(nextPath);
    } catch {
      setError("暂时无法连接服务器，请稍后重试");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-title"
      aria-describedby="auth-description"
      className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#111]/95 p-6 shadow-2xl shadow-black/50 backdrop-blur"
    >
      <div className="mb-6 flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sky-400/20 bg-sky-400/10 text-sky-300">
          <svg
            aria-hidden="true"
            width="21"
            height="21"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="4" y="10" width="16" height="11" rx="3" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            <path d="M12 14v3" />
          </svg>
        </div>
        <div>
          <p className="mb-1 font-mono text-xs tracking-[0.18em] text-sky-300/80 uppercase">
            ot-mon
          </p>
          <h1
            id="auth-title"
            className="text-xl font-semibold tracking-tight text-[var(--text-primary)]"
          >
            需要身份验证
          </h1>
          <p
            id="auth-description"
            className="mt-1.5 text-sm leading-5 text-[var(--text-secondary)]"
          >
            登录后才能访问监控数据与设备管理。
          </p>
        </div>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            用户名
          </span>
          <input
            name="username"
            type="text"
            autoComplete="username"
            autoFocus
            required
            disabled={isSubmitting}
            className="w-full rounded-lg border border-[var(--card-border-hover)] bg-black/20 px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none transition placeholder:text-[var(--text-dim)] focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 disabled:opacity-60"
            placeholder="输入用户名"
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            密码
          </span>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            disabled={isSubmitting}
            className="w-full rounded-lg border border-[var(--card-border-hover)] bg-black/20 px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none transition placeholder:text-[var(--text-dim)] focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 disabled:opacity-60"
            placeholder="输入密码"
          />
        </label>

        <div aria-live="polite" className="min-h-5">
          {error ? (
            <p role="alert" className="text-sm text-red-300">
              {error}
            </p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="flex w-full items-center justify-center rounded-lg bg-sky-400 px-4 py-2.5 text-sm font-semibold text-sky-950 transition hover:bg-sky-300 focus:outline-none focus:ring-2 focus:ring-sky-300/50 focus:ring-offset-2 focus:ring-offset-[#111] disabled:cursor-wait disabled:opacity-60"
        >
          {isSubmitting ? "正在验证…" : "登录"}
        </button>
      </form>

      <p className="mt-5 text-center text-xs text-[var(--text-dim)]">
        凭据仅用于建立受保护的浏览器会话
      </p>
    </section>
  );
}
