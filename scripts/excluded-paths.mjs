// 构建生成产物与锁文件的精确排除清单（零副作用共享常量，避免规范检查依赖审查脚本运行时）。
export const EXCLUDED_EXACT_PATHS = Object.freeze([
  "package-lock.json",
  "addon/content/core.js",
  "addon/content/chat.js",
  "addon/content/sessions.js",
  "addon/content/settings.js",
]);
