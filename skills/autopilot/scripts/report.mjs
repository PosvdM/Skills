// 两个后台任务分别读取同一份报告。替换文件期间可能短暂读不到有效状态。
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

export const MINUTE = 60_000;

export function readReport(path) {
  try {
    const fd = openSync(path, "r");
    try {
      const mtime = fstatSync(fd).mtimeMs;
      const line = readFileSync(fd, "utf8").split(/\r?\n/, 1)[0].trim();
      const match = /^状态[：:]\s*(进行中|已完成|卡住)$/.exec(line);
      return match ? { done: match[1] !== "进行中", mtime } : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

export async function monitor(report, check, hours = 24, { now = Date.now, sleep = delay } = {}) {
  const end = now() + hours * 60 * MINUTE;
  while (now() < end) {
    const state = readReport(report);
    if (state?.done) return;
    if (await check(state, now())) return;
    await sleep(Math.max(0, Math.min(5 * MINUTE, end - now())));
  }
}

// 连续三次读不到状态才报警。每次事故最多连试三次，仍失败则一小时后再试。
export function reportCheck(notify, staleMin = 90) {
  let missing = 0;
  let deliveredMtime;
  let unreadableSent = false;
  let incident;
  let failures = 0;
  let retryAt = 0;
  return async (state, now) => {
    missing = state ? 0 : missing + 1;
    const idle = state ? (now - state.mtime) / MINUTE : 0;
    const key = missing >= 3 ? "unreadable" : idle >= staleMin ? state.mtime : undefined;
    if (state) unreadableSent = false;
    if (key === undefined || (state ? key === deliveredMtime : unreadableSent)) return;
    if (key !== incident) {
      incident = key;
      failures = retryAt = 0;
    }
    if (now < retryAt) return;
    try {
      if (state) {
        await notify("[可能停了] AutoPilot", `报告已 ${Math.round(idle)} 分钟没有更新，Agent 可能卡住或额度用完。`);
      } else {
        await notify("[报告异常] AutoPilot", "连续三次无法读取报告或识别首行状态，请检查任务进度。");
      }
      if (state) deliveredMtime = key;
      else unreadableSent = true;
      failures = 0;
    } catch {
      console.error("Bark 未确认送达，稍后重试。");
      if (++failures >= 3) {
        retryAt = now + 60 * MINUTE;
        failures = 0;
      }
    }
  };
}
