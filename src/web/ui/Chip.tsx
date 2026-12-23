/**
 * 统一胶囊芯片原语（用于建议词、快捷操作与切换标签）。
 */
import type { ComponentChildren, JSX } from "preact";

export function Chip({
  active,
  type = "button",
  class: className,
  children,
  ...rest
}: {
  active?: boolean;
  children?: ComponentChildren;
} & JSX.HTMLAttributes<HTMLButtonElement> & {
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
  }) {
  const cls = ["gl-chip", active ? "active" : "", className].filter(Boolean).join(" ");
  return (
    <button type={type} class={cls} {...rest}>
      {children}
    </button>
  );
}
