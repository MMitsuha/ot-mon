"use client";

import { Languages } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LOCALE_OPTIONS, parseLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export default function LanguageSwitcher({
  className,
}: {
  className?: string;
}) {
  const { locale, messages, setLocale } = useLocale();
  const current = LOCALE_OPTIONS.find((option) => option.code === locale);

  return (
    <Select
      value={locale}
      onValueChange={(value) => {
        const next = parseLocale(value);
        if (next) setLocale(next);
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={messages.language.label}
        title={messages.language.label}
        className={cn(
          "gap-1.5 border-transparent bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent",
          className,
        )}
      >
        <Languages className="size-3.5 shrink-0" aria-hidden="true" />
        <SelectValue>{current?.shortLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {LOCALE_OPTIONS.map((option) => (
          <SelectItem key={option.code} value={option.code}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
