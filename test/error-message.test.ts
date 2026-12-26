import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorMessage } from "../src/shared/error-message.ts";

describe("errorMessage", () => {
  it("returns message from Error and message-bearing objects", () => {
    assert.equal(errorMessage(new Error("boom")), "boom");
    assert.equal(errorMessage({ message: "rpc failed" }), "rpc failed");
    assert.equal(errorMessage({ message: 500 }), "500");
  });

  it("falls back to String(err) for empty message or primitive values", () => {
    assert.equal(errorMessage(new Error("")), "Error");
    assert.equal(errorMessage({ message: "" }), "[object Object]");
    assert.equal(errorMessage("plain text"), "plain text");
    assert.equal(errorMessage(42), "42");
    assert.equal(errorMessage(null), "null");
    assert.equal(errorMessage(undefined), "undefined");
  });
});
