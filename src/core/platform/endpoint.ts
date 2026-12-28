export function registerEndpoint(path: string, definition: ZoteroServerEndpointInstance): void {
  // 热重载或异常重启可能残留同名路径：显式覆盖以避免旧闭包继续响应，并记录调试日志。
  if (Object.hasOwn(Zotero.Server.Endpoints, path) && Zotero.Server.Endpoints[path]) {
    Zotero.debug(`[Gloss] 覆盖已注册的端点: ${path}`);
  }
  // Zotero 既反射原型上的元数据，也实例化端点处理请求。
  class Endpoint {}
  Object.assign(Endpoint.prototype, definition);
  Zotero.Server.Endpoints[path] = Endpoint;
}

export function unregisterEndpoint(path: string): void {
  delete Zotero.Server.Endpoints[path];
}
