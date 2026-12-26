/**
 * Development-only HTTP endpoint (POST /gloss/eval on Zotero's local
 * connector server) used for automated integration testing. Only compiled into
 * `npm run build:dev` builds; release builds drop this module entirely.
 */
import type { GlossApi } from "../../shared/protocol";

const PATH = "/gloss/eval";

export function registerDevEndpoint(addon: GlossApi): void {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
    ...args: string[]
  ) => (zotero: ZoteroGlobal, gloss: GlossApi) => Promise<unknown>;
  // 保持属性挂在 prototype 上，兼容 Zotero.Server.Endpoints 反射与实例化调用。
  class Endpoint {}
  Object.assign(Endpoint.prototype, {
    supportedMethods: ["POST"],
    supportedDataTypes: ["text/plain", "application/json"],
    permitBookmarklet: false,
    async init(req: ZoteroServerRequest): Promise<[number, string, string]> {
      const code = typeof req.data === "string" ? req.data : JSON.stringify(req.data);
      try {
        const fn = new AsyncFunction("Zotero", "addon", code);
        const result = await fn(Zotero, addon);
        return [200, "application/json", JSON.stringify(result ?? null)];
      } catch (e: unknown) {
        const stack = e instanceof Error ? e.stack || "" : "";
        return [500, "text/plain", `${e}\n${stack}`];
      }
    },
  });
  Zotero.Server.Endpoints[PATH] = Endpoint;
}

export function unregisterDevEndpoint(): void {
  delete Zotero.Server.Endpoints[PATH];
}
