#!/usr/bin/env node
// 在姐姐的对话中单独启动。Keel 默认会把失败任务的末尾输出送回发起对话。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { monitor, readReport } from "./report.mjs";
import { digest, listQuotas, risks, unseen } from "./quota-check.mjs";

const [report, ...targets] = process.argv.slice(2);
if (!report || !targets.length || targets.some(s => !s.includes("/"))) {
  console.error("用法：node quota.mjs <报告路径> <provider/group> [更多额度组...]");
  process.exit(2);
}

const home = homedir();
const stateFile = join(home, ".agents/autopilot", `quota-${digest(resolve(report))}.json`);
const readJSON = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
let seen = {};
try {
  const saved = readJSON(stateFile);
  if (saved && typeof saved === "object" && !Array.isArray(saved)) seen = saved;
} catch (err) {
  if (err.code !== "ENOENT") console.error("无法读取去重记录，本次可能重复提醒。");
}

let unavailable = false;
await monitor(report, async state => {
  if (!state) return;
  let alerts;
  try {
    const config = readJSON(join(home, ".pi/agent/mcp.json"));
    const data = await listQuotas(config, process.env.LAMPLIGHTER_MCP_KEY);
    alerts = risks(data, targets, Date.now());
    unavailable = false;
  } catch {
    if (!unavailable) console.error("额度暂时未知，将重试。保留定时复核。");
    unavailable = true;
    return;
  }
  // 查询过程中报告可能已收尾或正在替换。
  const current = readReport(report);
  if (!current || current.done) return current?.done;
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
if (readReport(report)?.done) rmSync(stateFile, { force: true });
