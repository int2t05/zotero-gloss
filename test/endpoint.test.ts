import { test } from "node:test";
import assert from "node:assert/strict";
import { registerEndpoint, unregisterEndpoint } from "../src/core/platform/endpoint.ts";

test("Zotero can inspect and instantiate each registered endpoint until its path is removed", async () => {
  const endpoints: ZoteroGlobal["Server"]["Endpoints"] = {};
  const original = Object.getOwnPropertyDescriptor(globalThis, "Zotero");
  Object.defineProperty(globalThis, "Zotero", {
    configurable: true,
    value: { Server: { Endpoints: endpoints } },
  });
  try {
    registerEndpoint("/first", {
      supportedMethods: ["POST"],
      supportedDataTypes: ["text/plain"],
      permitBookmarklet: false,
      async init(req) {
        return [200, "text/plain", String(req.data)];
      },
    });
    registerEndpoint("/second", {
      supportedMethods: ["GET"],
      supportedDataTypes: "*",
      permitBookmarklet: false,
      async init() {
        return [204, ""];
      },
    });
    const first = endpoints["/first"];
    assert.ok(first);
    assert.deepEqual(first.prototype.supportedMethods, ["POST"]);
    assert.deepEqual(first.prototype.supportedDataTypes, ["text/plain"]);
    assert.equal(first.prototype.permitBookmarklet, false);
    assert.equal(typeof first.prototype.init, "function");
    assert.deepEqual(await new first().init?.({ data: "hello" }), [200, "text/plain", "hello"]);
    unregisterEndpoint("/first");
    assert.equal("/first" in endpoints, false);
    assert.equal(endpoints["/second"]?.prototype.supportedDataTypes, "*");
  } finally {
    if (original) Object.defineProperty(globalThis, "Zotero", original);
    else Reflect.deleteProperty(globalThis, "Zotero");
  }
});

test("registerEndpoint overwrites duplicate path explicitly with debug notice, not after unregister", async () => {
  const endpoints: ZoteroGlobal["Server"]["Endpoints"] = {};
  const logs: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "Zotero");
  Object.defineProperty(globalThis, "Zotero", {
    configurable: true,
    value: {
      Server: { Endpoints: endpoints },
      debug: (msg: string) => logs.push(msg),
    },
  });
  try {
    registerEndpoint("/dup", {
      supportedMethods: ["GET"],
      supportedDataTypes: "*",
      permitBookmarklet: false,
      async init() {
        return [200, "text/plain", "old"];
      },
    });
    assert.deepEqual(logs, []);
    registerEndpoint("/dup", {
      supportedMethods: ["POST"],
      supportedDataTypes: ["application/json"],
      permitBookmarklet: false,
      async init() {
        return [200, "text/plain", "new"];
      },
    });
    const current = endpoints["/dup"];
    assert.ok(current);
    assert.deepEqual(current.prototype.supportedMethods, ["POST"]);
    assert.deepEqual(await new current().init?.({}), [200, "text/plain", "new"]);
    assert.equal(logs.length, 1);
    assert.match(logs[0] ?? "", /\/dup/);
    unregisterEndpoint("/dup");
    registerEndpoint("/dup", {
      supportedMethods: ["GET"],
      supportedDataTypes: "*",
      permitBookmarklet: false,
      async init() {
        return [200, "text/plain", "re-registered"];
      },
    });
    assert.equal(logs.length, 1);
    assert.ok(endpoints["/dup"]);
    assert.deepEqual(await new endpoints["/dup"]().init?.({}), [
      200,
      "text/plain",
      "re-registered",
    ]);
  } finally {
    if (original) Object.defineProperty(globalThis, "Zotero", original);
    else Reflect.deleteProperty(globalThis, "Zotero");
  }
});
