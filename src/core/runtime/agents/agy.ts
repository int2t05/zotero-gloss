/**
 * Antigravity reads MCP servers only from its global config, so the Zotero
 * tools reach agy through a small agy plugin ("gloss") whose MCP server
 * points at the bridge's stable agy endpoint. Installing it changes the user's
 * agy setup, so it only happens from the settings page on request.
 */
import { saveSettings } from "../../platform/config";
import { globalEvents } from "../../platform/events";
import { agyToken, mcpUrl } from "../mcp/bridge";
import { parseAgyModelsOutput, type DiscoveredCliModel } from "./providers";
import { runCapture } from "./proc";
import {
  disposeCliProcesses,
  executableFor,
  invalidateAgyPluginReady,
  queryAgyPluginStatus,
  type AgyPluginStatus,
} from "./runner";
import { AGY_PLUGIN_NAME, writeAgyPlugin } from "./workspace";

export type { AgyPluginStatus };

export async function agyPluginStatus(): Promise<AgyPluginStatus> {
  return queryAgyPluginStatus();
}

export async function installAgyPlugin(version: string): Promise<string> {
  const agy = await executableFor("agy");
  const dir = await writeAgyPlugin(mcpUrl(agyToken()), version);
  let r = await runCapture(agy, ["plugin", "install", dir], 60000);
  if (r.code !== 0 && /already|exists/i.test(r.stdout + r.stderr)) {
    await runCapture(agy, ["plugin", "uninstall", AGY_PLUGIN_NAME], 30000);
    r = await runCapture(agy, ["plugin", "install", dir], 60000);
  }
  if (r.code !== 0)
    throw new Error(
      (r.stderr || r.stdout).trim().slice(0, 400) || `agy plugin install 失败（代码 ${r.code}）`,
    );
  await runCapture(agy, ["plugin", "enable", AGY_PLUGIN_NAME], 30000).catch(() => undefined);
  invalidateAgyPluginReady();
  disposeCliProcesses();
  return (r.stdout || "已安装").trim().split("\n").slice(-2).join("\n");
}

export async function uninstallAgyPlugin(): Promise<void> {
  const agy = await executableFor("agy");
  const r = await runCapture(agy, ["plugin", "uninstall", AGY_PLUGIN_NAME], 30000);
  if (r.code !== 0)
    throw new Error(
      (r.stderr || r.stdout).trim().slice(0, 400) || `agy plugin uninstall 失败（代码 ${r.code}）`,
    );
  invalidateAgyPluginReady();
  disposeCliProcesses();
}

/** Query `agy models`, persist the discovered model catalog to prefs, and notify UIs. */
export async function refreshAgyModels(): Promise<DiscoveredCliModel[]> {
  const agy = await executableFor("agy");
  const r = await runCapture(agy, ["models"], 20000);
  if (r.code !== 0) {
    throw new Error(
      (r.stderr || r.stdout).trim().slice(0, 300) || `agy models 失败（代码 ${r.code}）`,
    );
  }
  const catalog = parseAgyModelsOutput(r.stdout);
  if (!catalog.length)
    throw new Error("agy models 未返回任何可用模型（请确认已在终端完成 agy 登录）");
  saveSettings({ cliAgyCatalog: JSON.stringify(catalog) });
  globalEvents.emit({ type: "settings-changed" });
  return catalog;
}
