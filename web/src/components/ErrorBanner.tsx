import { AlertTriangle, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function ErrorBanner({
  detail,
  retrying,
  onRetry,
}: {
  /** What failed and how old the figures on the page are. */
  detail: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <Alert
      variant="destructive"
      className="flex flex-wrap items-center gap-x-3 gap-y-2.5 animate-in fade-in-0 slide-in-from-top-1 duration-200 [&>svg]:translate-y-0"
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-[200px] flex-1 space-y-0.5">
        <AlertTitle className="col-start-auto line-clamp-none">
          Could not refresh the dashboard.
        </AlertTitle>
        <AlertDescription className="col-start-auto text-pretty text-destructive/90">
          {detail}
        </AlertDescription>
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
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </Alert>
  );
}
