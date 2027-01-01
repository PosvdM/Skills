import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = new URL("../skills/bark/scripts/bark.mjs", import.meta.url);
const endpoint = "https://example.invalid/private-device";
const preferences = `## Bark 通知\n- 主人的 Bark 地址：\`${endpoint}/\`。\n`;
const message = ["【完成】版本更新", "版本 1.0 已安装，测试通过。"];

// 在隔离的主目录运行 CLI，拦截请求以检查发送次数和内容，不接触真实地址。
function cli(t, { prefs = preferences, args = message, response = "success", calls = 1 } = {}) {
  const home = mkdtempSync(join(tmpdir(), "bark test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.notEqual(home, homedir());
  if (prefs !== null) {
    const dir = join(home, ".agents/memory/preferences");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), prefs);
  }
  const source = `
    import { homedir } from 'node:os';
    if (homedir() !== process.env.HOME) throw Error('unexpected test home');
    globalThis.fetch = async (url, init) => {
      console.log('fetch');
      const { title, body, icon, group } = JSON.parse(init.body);
      if (url !== ${JSON.stringify(endpoint)} || init.method !== 'POST' || init.redirect !== 'error'
          || !(init.signal instanceof AbortSignal) || !init.headers['Content-Type'].startsWith('application/json')
          || title !== process.argv[2] || body !== process.argv[3] || group !== 'Serena'
          || icon !== 'https://raw.githubusercontent.com/PosvdM/Skills/main/skills/bark/assets/icon.png') {
        throw Error('unexpected request');
      }
      console.log('checked');
      const mode = ${JSON.stringify(response)};
      if (mode === 'offline') throw Error(url);
      return { ok: mode !== 'http-error', json: async () => {
        if (mode === 'invalid-json') throw Error(url);
        return { code: mode === 'rejected' ? 400 : 200, message: url };
      } };
    };
    await import(${JSON.stringify(script.href)});`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source, "test", ...args], {
    encoding: "utf8", timeout: 10_000, windowsHide: true,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /private-device|example\.invalid|版本更新|已安装/);
  assert.equal(result.stdout.match(/fetch/g)?.length ?? 0, calls);
  assert.equal(result.stdout.match(/checked/g)?.length ?? 0, calls);
  return result;
}

test("只发送一条通知，地址不依赖章节标题", t => {
  for (const prefs of [preferences, `\uFEFF## 其他标题\r\n- Bark 地址:\r\n　\`${endpoint}\``]) {
    const result = cli(t, { prefs });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /服务已接受/);
  }
});

test("服务拒绝、响应异常或断网时不重发，不输出错误原文", t => {
  for (const response of ["rejected", "invalid-json", "http-error", "offline"]) {
    const result = cli(t, { response });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /未确认/);
  }
});

test("配置缺失、非 HTTPS 或地址重复时不发送", t => {
  for (const prefs of [null, "", preferences.replace("https:", "http:"), preferences.repeat(2)]) {
    const result = cli(t, { prefs, calls: 0 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Bark 地址/);
  }
});

test("缺少标题或正文、传入多余参数时不发送", t => {
  for (const args of [[], [" ", "正文"], ["标题"], ["标题", ""], [endpoint, ...message]]) {
    assert.equal(cli(t, { args, calls: 0 }).status, 2);
  }
});
