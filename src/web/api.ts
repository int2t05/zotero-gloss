/** 从 chrome:// 页面访问核心插件对象（经由 GlossApi 契约约束类型）。 */
import type { GlossApi, Subscribable } from "../shared/protocol";

type ZoteroWindow = Window & { Zotero?: ZoteroGlobal };

export function getZotero(): ZoteroGlobal | undefined {
  try {
    return ChromeUtils.importESModule("chrome://zotero/content/zotero.mjs").Zotero;
  } catch {
    return (
      (window.parent as ZoteroWindow | null)?.Zotero ||
      (window.opener as ZoteroWindow | null)?.Zotero
    );
  }
}

export function getApi(): GlossApi {
  return getZotero()?.Gloss as GlossApi;
}

export function clone<T>(x: T): T {
  return x == null ? x : JSON.parse(JSON.stringify(x));
}

/** 订阅核心 Emitter 并在当前页面卸载时自动解除订阅。 */
export function subscribe<T>(emitter: Subscribable<T>, fn: (v: T) => void): () => void {
  const off = emitter.on(fn);
  const onUnload = () => off();
  window.addEventListener("unload", onUnload, { once: true });
  return () => {
    window.removeEventListener("unload", onUnload);
    off();
  };
}
