// 看门狗与 Roam 服务在同一台机器、同一用户下运行。信号里不放报告、命令或额度数据。
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { monitor, readReport } from "./report.mjs";

export function argumentsOf(argv) {
  if (argv[0] !== "--wake") return { args: argv };
  const [, id, ...args] = argv;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
    console.error("--wake 需要本会话 watch 返回的登记号。");
    process.exit(2);
  }
  return { id, args };
}

export async function supervise(id, report, check, hours) {
  if (!id) return monitor(report, check, hours);
  const dir = join(homedir(), ".agents/autopilot/wakeup");
  const path = join(dir, id);
  let warned = false;
  let published = false;
  async function signal(value) {
    // Windows 上读者或杀毒软件可能短暂占用目标文件。退出信号没有下一轮心跳补救。
    const attempts = value === "alive" ? 1 : 5;
    for (let i = 0; i < attempts; i++) {
      if (i) await delay(200);
      try {
        if (published) {
          // 插件取消或消费登记时会移除文件。旧脚本仍可监视报告，但不要重建信号。
          try { statSync(path); } catch (err) {
            if (err.code === "ENOENT") return;
            throw err;
          }
        }
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = join(dir, randomUUID() + ".tmp");
        writeFileSync(tmp, value, { flag: "wx", mode: 0o600 });
        try { renameSync(tmp, path); } catch (err) {
          rmSync(tmp, { force: true });
          throw err;
        }
        warned = false;
        published = true;
        return;
      } catch {
        if (i + 1 === attempts && !warned) {
          console.error("写入 Roam 信号失败，请检查本机目录。");
          warned = true;
        }
      }
    }
  }
  console.log("看门狗已启动，登记号：" + id);
  let result;
  try {
    result = await monitor(report, async (state, now) => {
      await signal("alive");
      return check(state, now);
    }, hours);
  } finally {
    // 即使脚本异常退回到 shell，主会话也能得知；被强杀则由插件检查心跳。
    if (result !== "done" && readReport(report)?.done) result = "done";
    await signal(result === "done" ? "done" : Number(process.exitCode) === 75 ? "quota" : "error");
  }
  console.log("看门狗已退出，退出码：" + (process.exitCode ?? 0));
  return result;
}
