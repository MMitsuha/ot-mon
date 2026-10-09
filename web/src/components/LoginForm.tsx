"use client";

import { type FormEvent, useState } from "react";
import styles from "./LoginForm.module.css";

function responseError(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const error = (payload as Record<string, unknown>).error;
  return typeof error === "string" ? error : null;
}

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
      const payload: unknown = await response.json().catch(() => null);

      if (!response.ok) {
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
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="auth-title">
        <span className={styles.kicker}>ot-mon</span>
        <h1 id="auth-title" className={styles.title}>
          需要身份验证
        </h1>
        <p className={styles.description}>登录后才能访问监控数据与设备管理。</p>

        <form className={styles.form} onSubmit={submit}>
          <div className="field">
            <label htmlFor="auth-username">用户名</label>
            <input
              id="auth-username"
              className="input"
              name="username"
              type="text"
              autoComplete="username"
              autoFocus
              required
              disabled={submitting}
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">密码</label>
            <input
              id="auth-password"
              className="input"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={submitting}
            />
          </div>

          <div className={styles.feedback} aria-live="polite">
            {error ? (
              <p className={styles.error} role="alert">
                {error}
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={submitting}
          >
            {submitting ? "正在验证…" : "登录"}
          </button>
        </form>

        <p className={styles.footnote}>凭据仅用于建立受保护的浏览器会话</p>
      </section>
    </main>
  );
}
