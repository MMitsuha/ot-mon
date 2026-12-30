import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AuthPage from "@/app/auth/page";
import { LocaleProvider } from "@/components/LocaleProvider";
import LoginForm from "@/components/LoginForm";

test("login collects just a masked API token and cannot submit it in a URL", () => {
  const html = renderToStaticMarkup(
    <LoginForm nextPath="/" sessionTtlSeconds={43200} />,
  );
  const fields = html.match(/<input\b[^>]*>/g) ?? [];
  expect(fields).toHaveLength(1);
  expect(fields[0]).toContain('name="token"');
  expect(fields[0]).toContain('type="password"');
  expect(html).toContain("API Token");
  expect(html).toMatch(/<form\b[^>]*method="post"/i);
  expect(html).toContain("12 hours");

  const zhHtml = renderToStaticMarkup(
    <LocaleProvider initialLocale="zh">
      <LoginForm nextPath="/" sessionTtlSeconds={43200} />
    </LocaleProvider>,
  );
  expect(zhHtml).toContain("需要身份验证");
  expect(zhHtml).toContain("12 小时");
  expect(zhHtml).toContain("登录");
});

test("the public form reports the configured duration without exposing the token", async () => {
  const token = "sample-api-token-only-for-render-tests";
  const previousToken = process.env.WEB_API_TOKEN;
  const previousTtl = process.env.WEB_AUTH_SESSION_TTL_SECONDS;
  try {
    process.env.WEB_API_TOKEN = token;
    process.env.WEB_AUTH_SESSION_TTL_SECONDS = "900";
    const page = await AuthPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("15 minutes");
    expect(JSON.stringify(page.props)).not.toContain(token);
    expect(html).not.toContain(token);

    const zhHtml = renderToStaticMarkup(
      <LocaleProvider initialLocale="zh">{page}</LocaleProvider>,
    );
    expect(zhHtml).toContain("15 分钟");

    delete process.env.WEB_API_TOKEN;
    const localOnly = await AuthPage({ searchParams: Promise.resolve({}) });
    const localOnlyHtml = renderToStaticMarkup(localOnly);
    expect(localOnlyHtml).not.toContain("<input");
    expect(localOnlyHtml).toContain("External sign-in is unavailable");
    expect(
      renderToStaticMarkup(
        <LocaleProvider initialLocale="zh">{localOnly}</LocaleProvider>,
      ),
    ).toContain("外网登录暂不可用");
  } finally {
    if (previousToken === undefined) delete process.env.WEB_API_TOKEN;
    else process.env.WEB_API_TOKEN = previousToken;
    if (previousTtl === undefined)
      delete process.env.WEB_AUTH_SESSION_TTL_SECONDS;
    else process.env.WEB_AUTH_SESSION_TTL_SECONDS = previousTtl;
  }
});
