#!/usr/bin/env node
// 在主会话的独立终端中运行，每次预警后退出，复核后按需重新登记。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readReport } from "./report.mjs";
import { argumentsOf, supervise } from "./wakeup.mjs";
import { ConfigurationError, digest, listQuotas, risks, unseen } from "./quota-check.mjs";

const { id, args: [report, ...targets] } = argumentsOf(process.argv.slice(2));
if (!report || !targets.length || targets.some(s => !s.includes("/"))) {
  console.error("用法：node quota.mjs [--wake <登记号>] <报告路径> <provider/group> [更多额度组...]");
  process.exit(2);
}

const home = homedir();
const path = resolve(report);
const reportKey = process.platform === "win32" ? path.toLowerCase() : path;
const stateFile = join(home, ".agents/autopilot", `quota-${digest(reportKey)}.json`);
const readJSON = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
let seen = {};
try {
  const saved = readJSON(stateFile);
  if (saved && typeof saved === "object" && !Array.isArray(saved)) seen = saved;
} catch (err) {
  if (err.code !== "ENOENT") console.error("无法读取去重记录，本次可能重复提醒。");
}

// 查询期间可能转入等待，发送预警前再核实一次。
const active = state => state?.done === false && (state.resumeAt ?? 0) <= Date.now();
let unavailable = 0;
let unreadable = 0;
let incompleteLast = "";
const result = await supervise(id, report, async state => {
  if (!state) {
    if (++unreadable < 3) return;
    console.error("连续三次读不到报告，请核对路径和首行，恢复后再挂额度检查。");
    process.exitCode = 78;
    return true;
  }
  unreadable = 0;
  if (!active(state)) return;
  let alerts;
  try {
    let config;
    try { config = readJSON(join(home, ".config/pi/mcp/lamplighter.json")); } catch { throw new ConfigurationError(); }
    const data = await listQuotas(config, process.env.LAMPLIGHTER_MCP_KEY);
    const matched = new Set(data.groups.map(g => g.provider + "/" + g.group));
    const missing = targets.map((name, i) => matched.has(name) ? null : i + 1).filter(Boolean);
    const incomplete = new Set();
    alerts = risks(data, targets, Date.now(), incomplete);
    const partial = [...incomplete].join(", ");
    if (partial && partial !== incompleteLast) console.error("读数不全，仅监视已知窗口。组序号为 " + partial);
    incompleteLast = partial;
    if (missing.length) {
      console.error("未找到额度组，请复核组名。组序号为 " + missing.join(", "));
      if (missing.length === targets.length && active(readReport(report))) {
        process.exitCode = 78;
        return true;
      }
    }
    unavailable = 0;
  } catch (err) {
    if (!active(readReport(report))) return;
    if (err instanceof ConfigurationError || ++unavailable >= 3) {
      console.error("额度监控不可用，请检查本机 MCP 配置、鉴权和连接。保留定时复核，恢复后再挂。");
      process.exitCode = 78;
      return true;
    }
    console.error("额度暂时未知，将重试。保留定时复核。");
    return;
  }
  // 查询过程中报告可能已收尾或正在替换。
  const current = readReport(report);
  if (current?.done) return "done";
  if (!active(current)) return;
  const messages = unseen(alerts, seen, Date.now());
  if (!messages.length) return;
  try {
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(stateFile, JSON.stringify(seen), { mode: 0o600 });
  } catch {
    console.error("无法记录提醒，先检查本机目录再重挂。");
  }
  const extra = messages.length > 6 ? `，另有 ${messages.length - 6} 项风险` : "";
  console.error(`[AutoPilot 额度预警] ${messages.slice(0, 6).join("。")}${extra}。请用 list_quotas 复核，按 autopilot 处理并重新启动额度检查。`);
  process.exitCode = 75;
  return true;
});
if (result === "done" || readReport(report)?.done) rmSync(stateFile, { force: true });
