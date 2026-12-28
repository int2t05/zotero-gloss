export function registerEndpoint(path: string, definition: ZoteroServerEndpointInstance): void {
  // Zotero 既反射原型上的元数据，也实例化端点处理请求。
  class Endpoint {}
  Object.assign(Endpoint.prototype, definition);
  Zotero.Server.Endpoints[path] = Endpoint;
}

export function unregisterEndpoint(path: string): void {
  delete Zotero.Server.Endpoints[path];
}
