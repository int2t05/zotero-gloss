/** 临时替换 `globalThis` 上的指定键，返回恢复原状（含原先不存在时删除）的清理函数。 */
export function setTempGlobal(key: string, value: unknown): () => void {
  const hadOwn = Object.hasOwn(globalThis, key);
  const prev: unknown = Reflect.get(globalThis, key);
  Reflect.set(globalThis, key, value);
  return () => {
    if (hadOwn) Reflect.set(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  };
}

/** 临时替换 `globalThis.Zotero`，返回恢复原状的清理函数。 */
export function setGlobalZotero(value: unknown): () => void {
  return setTempGlobal("Zotero", value);
}
