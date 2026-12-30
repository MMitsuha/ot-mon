import { cookies, headers } from "next/headers";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE_NAME,
  type Locale,
  resolveLocale,
} from "@/lib/i18n";

/**
 * Resolve the active locale for the current server request from the locale
 * cookie or Accept-Language header, falling back cleanly outside request scope
 * (for example during static prerendering or unit tests).
 */
export async function getRequestLocale(): Promise<Locale> {
  try {
    const [cookieStore, headerStore] = await Promise.all([
      cookies(),
      headers(),
    ]);
    return resolveLocale(
      cookieStore.get(LOCALE_COOKIE_NAME)?.value,
      headerStore.get("accept-language"),
    );
  } catch {
    return DEFAULT_LOCALE;
  }
}
