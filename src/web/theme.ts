import { useEffect } from "preact/hooks";

/** 监听系统亮暗主题与窗口聚焦，同步 html[data-dark] 属性。 */
export function useSystemTheme(): void {
  useEffect(() => {
    const theme = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () =>
      // 重新查询以防聚焦时旧 MediaQueryList.matches 陈旧
      document.documentElement.toggleAttribute("data-dark", window.matchMedia(theme.media).matches);
    sync();
    theme.addEventListener("change", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener("focus", sync);
      theme.removeEventListener("change", sync);
    };
  }, []);
}
