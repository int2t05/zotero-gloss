/**
 * 统一按钮与图标按钮原语（样式由 addon/content/ui.css 驱动）。
 */
import type { ComponentChildren, JSX } from "preact";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";
export type IconButtonSize = "sm" | "md" | "lg";

export function Button({
  variant = "secondary",
  size = "sm",
  type = "button",
  class: className,
  children,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children?: ComponentChildren;
} & Omit<JSX.HTMLAttributes<HTMLButtonElement>, "size"> & {
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
  }) {
  const cls = ["gl-btn", `gl-btn-${variant}`, `gl-btn-${size}`, className]
    .filter(Boolean)
    .join(" ");
  return (
    <button type={type} class={cls} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({
  variant,
  size = "md",
  active,
  type = "button",
  class: className,
  children,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: IconButtonSize;
  active?: boolean;
  children?: ComponentChildren;
} & Omit<JSX.HTMLAttributes<HTMLButtonElement>, "size"> & {
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
  }) {
  const cls = [
    "gl-icon-btn",
    `gl-icon-btn-${size}`,
    variant ? `gl-icon-btn-${variant}` : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type={type} class={cls} data-active={active ? "true" : undefined} {...rest}>
      {children}
    </button>
  );
}
