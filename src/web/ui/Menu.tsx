/**
 * 轻量弹出菜单原语（替代原生 <details> 下拉菜单，支持 Esc/外部点击/失焦关闭与焦点回退）。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { IconButton, type IconButtonSize } from "./Button";

export function Menu({
  trigger,
  ariaLabel,
  title,
  size = "sm",
  className,
  children,
}: {
  trigger: ComponentChildren;
  ariaLabel: string;
  title?: string;
  size?: IconButtonSize;
  className?: string;
  children: ComponentChildren | ((close: () => void) => ComponentChildren);
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const getItems = () =>
    Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      btn.current?.querySelector("button")?.focus();
    }
  };

  useEffect(() => {
    if (!open) return;
    getItems()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [open]);

  const cls = ["gl-menu", className].filter(Boolean).join(" ");

  const onMenuKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = getItems();
      if (!items.length) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next =
        idx === -1
          ? step === 1
            ? 0
            : items.length - 1
          : (idx + step + items.length) % items.length;
      items[next]?.focus();
    }
  };

  return (
    <div
      class={cls}
      ref={root}
      onFocusOut={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div ref={btn}>
        <IconButton
          size={size}
          active={open}
          aria-label={ariaLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          title={title || ariaLabel}
          onClick={() => setOpen((v) => !v)}
          onKeyDown={(e) => {
            if (!open) return;
            if (e.key === "Escape") {
              e.preventDefault();
              close(true);
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              const items = getItems();
              if (!items.length) return;
              e.preventDefault();
              (e.key === "ArrowDown" ? items[0] : items[items.length - 1])?.focus();
            }
          }}
        >
          {trigger}
        </IconButton>
      </div>
      {open && (
        <div
          class="gl-menu-list"
          role="menu"
          ref={list}
          onClick={() => close(true)}
          onKeyDown={onMenuKeyDown}
        >
          {typeof children === "function" ? children(() => close(true)) : children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  danger,
  disabled,
  onClick,
  children,
}: {
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ComponentChildren;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      class={danger ? "gl-menu-item danger" : "gl-menu-item"}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
