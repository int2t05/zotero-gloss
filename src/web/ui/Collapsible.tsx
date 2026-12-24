/**
 * 轻量可折叠区域原语（替代原生 <details>/<summary>，内容以 hidden 隐藏以保留页面搜索匹配）。
 */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "./Icon";

export function Collapsible({
  summary,
  open: forceOpen,
  defaultOpen = false,
  className,
  children,
}: {
  summary: ComponentChildren;
  open?: boolean;
  defaultOpen?: boolean;
  className?: string;
  children: ComponentChildren;
}) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const isOpen = !!forceOpen || expanded;
  const cls = ["gl-collapsible", className].filter(Boolean).join(" ");
  return (
    <div class={cls} data-open={isOpen ? "true" : "false"}>
      <button
        type="button"
        class="gl-collapsible-trigger"
        aria-expanded={isOpen}
        onClick={() => {
          if (!forceOpen) setExpanded((v) => !v);
        }}
      >
        <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={13} />
        <span>{summary}</span>
      </button>
      <div class="gl-collapsible-body" hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
}
