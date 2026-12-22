#!/usr/bin/env node
// Node 18+。用 @memory 读取 Bark 地址，避免地址出现在命令行和后台任务记录里。
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reportCheck } from "./report.mjs";
import { argumentsOf, supervise } from "./wakeup.mjs";

const LINGER_MIN = 10;
const ICON = "https://raw.githubusercontent.com/PosvdM/Skills/main/skills/autopilot/assets/icon.png";

class AddressError extends Error {}

function address(arg) {
  if (arg !== "@memory") return arg;
  const file = join(homedir(), ".agents/memory/preferences/README.md");
  let section;
  try {
    section = readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/^## /m)
      .find(s => /^自动驾驶(?:[（(]|\s|$)/.test(s));
  } catch {
    throw new AddressError();
  }
  const value = section?.match(/Bark 地址[：:]\s*`(https:\/\/[^`\s]+)`/)?.[1];
  if (!value) throw new AddressError();
  return value;
}

async function send(url, title, body) {
  const res = await fetch(url.replace(/\/+$/, ""), {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ title, body, group: "AutoPilot", icon: ICON }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!res.ok || (await res.json()).code !== 200) throw new Error("Bark 未确认送达");
  console.log("Bark 已确认送达。");
}

function keepAwake() {
  if (process.platform === "darwin") {
    spawn("sh", ["-c", `caffeinate -i -w ${process.pid}; exec caffeinate -i -t ${LINGER_MIN * 60}`], {
      stdio: "ignore",
    }).on("error", () => console.error("无法启动 caffeinate")).unref();
  } else if (process.platform === "win32") {
    // 等启动进程确认电源请求后再允许 Node 退出，保留收尾期间的防睡眠。
    const script = join(dirname(fileURLToPath(import.meta.url)), "keep-awake.ps1");
    spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-WatchPid", String(process.pid),
        "-LingerMinutes", String(LINGER_MIN)],
      { stdio: "ignore", windowsHide: true },
    )
      .on("error", err => console.error(`无法启动 keep-awake.ps1：${err.message}`))
      .on("exit", code => {
        if (code === 0) console.log("Windows 已接受防睡眠请求。");
        else console.error("Windows 未确认全部防睡眠请求，请检查 keep-awake.ps1 和电源策略。");
      });
  }
}

const { id, args: [cmd, target, ...args] } = argumentsOf(process.argv.slice(2));
const staleMin = Number(args[1] ?? 90);
const hours = Number(args[2] ?? 24);
try {
  if (cmd === "send" && target && args.length >= 2) {
    await send(address(target), args[0], args.slice(1).join(" "));
  } else if (cmd === "watch" && target && args[0] && [staleMin, hours].every(n => Number.isFinite(n) && n > 0)) {
    keepAwake();
    let url;
    try {
      url = address(target);
    } catch (err) {
      if (!(err instanceof AddressError)) throw err;
      console.error("无法从记忆读取 Bark 地址。继续监视报告，跳过手机通知。");
    }
    const notify = (title, body) => send(url, title, body + " 报告文件为 " + basename(args[0]));
    await supervise(id, args[0], url ? reportCheck(notify, staleMin) : () => {}, hours);
  } else {
    console.error("用法：node bark.mjs send <@memory 或地址> <标题> <正文> | [--wake <登记号>] watch <@memory 或地址> <报告路径> [超时分钟] [最长小时]");
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err instanceof AddressError ? "无法从记忆读取 Bark 地址。" : "Bark 未确认送达，请检查网络和服务端返回值。");
  process.exitCode = 1;
}
