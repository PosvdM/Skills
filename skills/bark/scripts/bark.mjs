#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ICON = "https://raw.githubusercontent.com/PosvdM/Skills/main/skills/bark/assets/icon.png";

function address() {
  const file = join(homedir(), ".agents/memory/preferences/README.md");
  const text = readFileSync(file, "utf8");
  const fields = [...text.matchAll(/Bark 地址[：:]\s*`(https:\/\/[^`\s]+)`/g)];
  if (fields.length !== 1) throw new Error();
  return fields[0][1].replace(/\/+$/, "");
}

async function send(title, body) {
  let url;
  try {
    url = address();
  } catch {
    console.error("无法从记忆读取唯一的 Bark 地址，未发送通知。");
    return 1;
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ title, body, group: "Serena", icon: ICON }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (res.ok && (await res.json()).code === 200) {
      console.log("Bark 服务已接受通知。");
      return 0;
    }
  } catch {
    // 请求错误和服务端响应可能含有推送地址，不输出原文。
  }
  console.error("Bark 未确认接受通知，请检查网络和服务状态。");
  return 1;
}

const args = process.argv.slice(2);
if (args.length !== 2 || args.some(arg => !arg.trim())) {
  console.error("用法：node bark.mjs <标题> <正文>");
  process.exitCode = 2;
} else {
  process.exitCode = await send(...args);
}
