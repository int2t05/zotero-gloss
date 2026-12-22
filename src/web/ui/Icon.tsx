/**
 * 轻量 1.5px 线性 SVG 图标集合（零外部依赖，统一使用 currentColor）。
 */
import type { JSX } from "preact";

export type IconName =
  | "plus"
  | "more"
  | "settings"
  | "chevronDown"
  | "chevronRight"
  | "check"
  | "x"
  | "arrowUp"
  | "square"
  | "alert"
  | "capture"
  | "sparkles"
  | "wrench";

const PATHS: Record<IconName, JSX.Element> = {
  plus: <path d="M8 3.25v9.5M3.25 8h9.5" />,
  more: (
    <>
      <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  settings: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.95.95M11.15 11.15l.95.95M12.1 3.9l-.95.95M4.85 11.15l-.95.95" />
    </>
  ),
  chevronDown: <path d="M4.25 6.25L8 10l3.75-3.75" />,
  chevronRight: <path d="M6.25 4.25L10 8l-3.75 3.75" />,
  check: <path d="M3.25 8.5l3 3 6.5-7" />,
  x: <path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" />,
  arrowUp: <path d="M8 12.75V3.5M4.25 7.25L8 3.5l3.75 3.75" />,
  square: <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none" />,
  alert: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5v3.5M8 10.9h.01" />
    </>
  ),
  capture: (
    <>
      <path d="M2.5 5.5v-1A1.5 1.5 0 0 1 4 3h1.5l1-1.2h3l1 1.2H12a1.5 1.5 0 0 1 1.5 1.5v1" />
      <path d="M2.5 10.5v1A1.5 1.5 0 0 0 4 13h8a1.5 1.5 0 0 0 1.5-1.5v-1" />
      <circle cx="8" cy="8" r="2.2" />
    </>
  ),
  sparkles: (
    <>
      <path d="M8 2.4l1.15 3.2L12.35 6.75 9.15 7.9 8 11.1 6.85 7.9 3.65 6.75 6.85 5.6z" />
      <path d="M12.2 10.8l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z" />
    </>
  ),
  wrench: (
    <path d="M10.4 2.7a3.2 3.2 0 0 0-3.3 4.3L3.1 11a1.35 1.35 0 0 0 1.9 1.9l4-4a3.2 3.2 0 0 0 4.3-3.3l-1.9 1.9-1.9-1.9 1.9-1.9z" />
  ),
};

export function Icon({
  name,
  size = 14,
  class: className,
}: {
  name: IconName;
  size?: number;
  class?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={className ? `gl-icon ${className}` : "gl-icon"}
    >
      {PATHS[name]}
    </svg>
  );
}
