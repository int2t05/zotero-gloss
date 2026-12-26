/**
 * 将未知异常值转为可读错误消息。
 * 优先保留非空 `message` 字段；若 `new Error("")` 或对象的 `message` 为空/falsy，则回退到 `String(err)`（例如 `"Error"`）。
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}
