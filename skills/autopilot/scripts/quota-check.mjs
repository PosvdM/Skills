import { createHash } from "node:crypto";
import { MINUTE } from "./report.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");

// Lamplighter 的独立 /mcp 支持无会话的 tools/call。只使用本机 pi 已配置的入口。
export class ConfigurationError extends Error {}

export async function listQuotas(config, key, request = fetch) {
  const server = config?.mcpServers?.lamplighter;
  let url;
  try { url = new URL(server?.url); } catch { throw new ConfigurationError(); }
  if (!key || server?.headers?.Authorization !== "Bearer ${LAMPLIGHTER_MCP_KEY}" ||
      url.protocol !== "https:") throw new ConfigurationError();
  const response = await request(server.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_quotas", arguments: {} } }),
  });
  if ([401, 403, 404].includes(response.status)) throw new ConfigurationError();
  if (!response.ok) throw new Error("额度查询失败");
  const { result } = await response.json();
  if (result?.isError) throw new Error("额度工具不可用");
  const data = JSON.parse(result.content[0].text);
  if (data.ready === false || !Array.isArray(data.groups)) throw new Error("额度尚未就绪");
  return data;
}

function fresh(w, now) {
  const read = Date.parse((w.read_at ?? w.updated)?.iso);
  const reset = Date.parse(w.reset?.iso);
  return w.started !== false && w.stale === false && Number.isFinite(w.remaining_percent) &&
    Number.isFinite(w.age_seconds) && w.age_seconds <= 900 && (!Number.isFinite(read) || now - read <= 15 * MINUTE) &&
    (!Number.isFinite(reset) || reset > now);
}

function minutesLeft(w, now) {
  if (w.exhausts_before_reset === false) return Infinity;
  let end = Date.parse(w.estimated_exhaustion?.iso);
  const rate = w.consumption_percent_per_hour;
  if (!Number.isFinite(end) && Number.isFinite(rate) && rate > 0) {
    end = now + w.remaining_percent / rate * 60 * MINUTE;
  }
  if (!Number.isFinite(end) || end >= Date.parse(w.reset?.iso)) return Infinity;
  return Math.max(0, Math.ceil((end - now) / MINUTE));
}

// 组和账号分别判断。丢失、过期或尚未开始的窗口不能为合计提供告急依据。
export function risks(data, targets, now, incomplete = new Set()) {
  const alerts = [];
  for (const group of data.groups) {
    const name = `${group.provider}/${group.group}`;
    const index = targets.indexOf(name);
    if (index < 0) continue;
    const windows = new Map();
    const active = (group.accounts ?? []).filter(a => !a.credential_invalid && !a.account_suspended);
    if (!active.length) incomplete.add(index + 1);
    for (const a of active) {
      if (a.quota_unreadable || !a.windows?.length) incomplete.add(index + 1);
      for (const w of a.windows ?? []) {
        if (w.kind !== "5h" && w.kind !== "7d") continue;
        if (!windows.has(w.window)) windows.set(w.window, []);
        const rows = windows.get(w.window);
        if (!fresh(w, now)) {
          incomplete.add(index + 1);
          continue;
        }
        rows.push({ w, weight: a.weight > 0 ? a.weight : 1 });
        const remaining = w.remaining_percent;
        const minutes = minutesLeft(w, now);
        if (minutes > 20 && remaining > 10) continue;
        const forecast = minutes <= 20 ? `，预计约 ${minutes} 分钟内耗尽` : "";
        alerts.push({
          id: digest(JSON.stringify([name, a.account, w.window])),
          level: minutes <= 10 || remaining <= 10 ? 2 : 1,
          until: Date.parse(w.reset?.iso) || now + 24 * 60 * MINUTE,
          message: `第 ${index + 1} 组有账号的 ${w.kind} 额度剩 ${remaining.toFixed(1)}%${forecast}`,
        });
      }
    }
    for (const [id, rows] of windows) {
      if (!rows.length) continue;
      const partial = rows.length !== active.length || active.some(a => a.quota_unreadable);
      if (partial) incomplete.add(index + 1);
      // 服务端 totals 可能包含停用账号。只对可用且有新鲜读数的窗口重新加权。
      const total = rows.reduce((s, r) => s + r.weight, 0);
      const remaining = rows.reduce((s, r) => s + r.weight * r.w.remaining_percent, 0) / total;
      if (!Number.isFinite(remaining) || remaining > 15) continue;
      alerts.push({
        id: digest(JSON.stringify([name, id, partial])),
        level: remaining <= 10 ? 2 : 1,
        until: Math.min(...rows.map(({ w }) => Date.parse(w.reset?.iso) || now + 24 * 60 * MINUTE)),
        message: `第 ${index + 1} 组${partial ? "仅已知账号" : "可用账号"}的 ${rows[0].w.kind} 加权剩余 ${remaining.toFixed(1)}%`,
      });
    }
  }
  return alerts;
}

// 同一窗口重挂后只对更严重的风险再提醒。只保存散列、级别和失效时间。
export function unseen(alerts, seen, now) {
  const messages = [];
  for (const { id, level, until, message } of alerts) {
    if (seen[id]?.until > now && seen[id].level >= level) continue;
    seen[id] = { level, until };
    messages.push(message);
  }
  return messages;
}
