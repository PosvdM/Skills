// 两个后台任务分别读取同一份报告。替换文件期间可能短暂读不到有效状态。
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

export const MINUTE = 60_000;
const RESUME_GRACE_MIN = 10;
const RESUME_LINE = /^续做时间[：:]\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d))$/;

export function readReport(path) {
  try {
    const fd = openSync(path, "r");
    try {
      const mtime = fstatSync(fd).mtimeMs;
      const [first, second] = readFileSync(fd, "utf8").split(/\r?\n/, 2);
      const match = /^状态[：:]\s*(进行中|已完成|卡住)$/.exec(first.trim());
      if (!match) return null;
      if (match[1] !== "进行中") return { done: true, mtime };
      // 只读紧跟状态的时间，正文中的历史安排不能暂停报警。
      const stamp = second?.trim().match(RESUME_LINE);
      const resumeAt = stamp ? Date.parse(stamp[1]) : NaN;
      return Number.isFinite(resumeAt) ? { done: false, mtime, resumeAt } : { done: false, mtime };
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
    // 保留已确认的终态。报告随后被替换时，调用方仍能区分正常结束和异常退出。
    if (state?.done) return "done";
    const stop = await check(state, now());
    if (stop) return stop;
    await sleep(Math.max(0, Math.min(5 * MINUTE, end - now())));
  }
}

// 连续三次读不到状态才报警。每次事故最多连试三次，仍失败则一小时后再试。
export function reportCheck(notify, staleMin = 90) {
  let missing = 0;
  let delivered;
  let unreadableSent = false;
  let incident;
  let failures = 0;
  let retryAt = 0;
  return async (state, now) => {
    const scheduled = state?.resumeAt !== undefined;
    const key = scheduled ? "resume-" + state.resumeAt : state?.mtime ?? "unreadable";
    const idle = state ? (now - (state.resumeAt ?? state.mtime)) / MINUTE : 0;
    if (state) {
      missing = 0;
      unreadableSent = false;
      if (key === delivered || idle < (scheduled ? RESUME_GRACE_MIN : staleMin)) return;
    } else if (++missing < 3 || unreadableSent) return;
    if (key !== incident) {
      incident = key;
      failures = retryAt = 0;
    }
    if (now < retryAt) return;
    try {
      if (scheduled) {
        await notify("[未按时续做] AutoPilot", `已过续做时间 ${Math.round(idle)} 分钟，报告仍在等待，请检查任务进度。`);
      } else if (state) {
        await notify("[可能停了] AutoPilot", `报告已 ${Math.round(idle)} 分钟没有更新，Agent 可能卡住或额度用完。`);
      } else {
        await notify("[报告异常] AutoPilot", "连续三次无法读取报告或识别首行状态，请检查任务进度。");
      }
      if (state) delivered = key;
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
