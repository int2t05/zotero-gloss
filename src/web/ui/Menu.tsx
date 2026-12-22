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

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      btn.current?.querySelector("button")?.focus();
    }
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [open]);

  const cls = ["gl-menu", className].filter(Boolean).join(" ");

  return (
    <div
      class={cls}
      ref={root}
      onFocusOut={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          close(true);
        }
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
        >
          {trigger}
        </IconButton>
      </div>
      {open && (
        <div
          class="gl-menu-list"
          role="menu"
          onClick={() => close(false)}
        >
          {typeof children === "function" ? children(() => close(false)) : children}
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
