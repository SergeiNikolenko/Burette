import { useRef, type ComponentProps, type ReactNode } from "react";
import { Button } from "./button";
import { Search, X } from "./app-icons";
import { cn } from "@/lib/utils";
import "./search-input.css";

// Atlas page search: a native text field with an explicit, keyboard-accessible clear action.
export function SearchInput({ value, onValueChange, className, disabled, clearLabel = "Clear search", clearable = true, icon, trailing, ...props }: Omit<ComponentProps<"input">, "ref" | "value" | "onChange" | "type"> & {
  clearLabel?: string;
  clearable?: boolean;
  icon?: ReactNode;
  /** Extra field action after the clear button, such as Codex's "Search by keystrokes". */
  trailing?: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <div data-disabled={disabled || undefined} className={cn("atlas-search-input", className)}>
    {icon ?? <Search className="anim-icon anim-icon-pop" aria-hidden />}
    <input {...props} disabled={disabled} ref={input} type="text" autoComplete="off" spellCheck={false}
      value={value} onChange={event => onValueChange(event.target.value)}
    />
    {value && clearable && <Button type="button" variant="ghost" size="icon-sm" disabled={disabled} aria-label={clearLabel} onClick={() => { onValueChange(""); input.current?.focus(); }}><X size={16} aria-hidden /></Button>}
    {trailing}
  </div>;
}
