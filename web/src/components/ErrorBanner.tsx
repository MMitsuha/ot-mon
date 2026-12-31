"use client";

import { AlertTriangle, RefreshCw } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function ErrorBanner({
  detail,
  technical,
  partial,
  retrying,
  onRetry,
}: {
  /** What failed and how old the figures on the page are. */
  detail: string;
  technical?: string;
  partial?: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { messages } = useLocale();
  return (
    <Alert
      variant="destructive"
      className="flex flex-wrap items-center gap-x-3 gap-y-2.5 animate-in fade-in-0 slide-in-from-top-1 duration-200 [&>svg]:translate-y-0"
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-[200px] flex-1 space-y-0.5">
        <AlertTitle className="col-start-auto line-clamp-none">
          {partial ? messages.dashboard.failedPart : messages.errorBanner.title}
        </AlertTitle>
        <AlertDescription className="col-start-auto text-pretty">
          {detail}
        </AlertDescription>
        {technical && (
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer font-medium">
              {messages.dashboard.technical}
            </summary>
            <p className="mt-1 whitespace-pre-line wrap-anywhere font-mono">
              {technical}
            </p>
          </details>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={retrying}
        onClick={onRetry}
        className="ml-auto shrink-0 border-destructive/30 bg-card text-foreground hover:bg-destructive/10 hover:text-destructive dark:border-destructive/40 dark:bg-card dark:hover:bg-destructive/20"
      >
        <RefreshCw
          className={cn("size-3.5", retrying && "animate-spin")}
          aria-hidden="true"
        />
        {retrying ? messages.common.retrying : messages.common.retry}
      </Button>
    </Alert>
  );
}
