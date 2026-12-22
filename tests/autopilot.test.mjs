import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MINUTE, monitor, readReport, reportCheck } from "../skills/autopilot/scripts/report.mjs";
import { ConfigurationError, connection, listQuotas, risks, unseen } from "../skills/autopilot/scripts/quota-check.mjs";

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "autopilot test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const now = Date.now();
const at = mins => ({ iso: new Date(now + mins * MINUTE).toISOString() });
const window = { kind: "5h", window: "five-hour", remaining_percent: 40, age_seconds: 1, started: true, stale: false, reset: at(60) };
const targets = ["service/Group A"];
function snapshot(patch = {}, total = 40) {
  return { groups: [{ provider: "service", group: "Group A",
    accounts: [{ account: "private-label", windows: [{ ...window, ...patch }] }],
    totals: [{ window: "five-hour", weighted_remaining_percent: total }],
  }] };
}
const evaluate = (...args) => risks(snapshot(...args), targets, now);

test("报告接受 BOM、两种冒号和 CRLF，临时空文件不当作终态", t => {
  const path = join(sandbox(t), "report.md");
  assert.equal(readReport(path), null);
  for (const [line, done] of [["\uFEFF状态：进行中", false], ["状态: 已完成", true], ["状态：卡住", true]]) {
    writeFileSync(path, line + "\r\n第二行");
    assert.equal(readReport(path).done, done);
  }
  for (const invalid of ["", "状态：已", "状态：已完成一半", "状态：\n已完成"]) {
    writeFileSync(path, invalid);
    assert.equal(readReport(path), null);
  }
});

test("终态结束检查，最长时间有界", async t => {
  const path = join(sandbox(t), "report.md");
  let time = now, checks = 0;
  const clock = { now: () => time, sleep: async ms => { time += ms; } };
  await monitor(path, () => { checks++; }, 0.25, clock);
  assert.equal(checks, 3);
  writeFileSync(path, "状态：进行中");
  await monitor(path, () => { checks++; writeFileSync(path, "状态：卡住"); }, 1, clock);
  assert.equal(checks, 4);
});

test("等三小时续做时保持看门狗，恢复后按报告时间检查，完成后退出", async t => {
  const path = join(sandbox(t), "report.md");
  const start = Date.parse("2026-12-19T18:59:44+08:00");
  const resumeAt = Date.parse("2026-12-19T22:03:26+08:00");
  let time = start;
  const notices = [];
  const write = status => {
    writeFileSync(path, status);
    utimesSync(path, time / 1000, time / 1000);
  };
  write("\uFEFF状态：进行中\r\n续做时间：2026-12-19T22:03:26+08:00\r\n正文");
  assert.equal(readReport(path).resumeAt, resumeAt);
  await monitor(path, reportCheck(async title => notices.push([title, time])), 6, {
    now: () => time,
    sleep: async ms => {
      const last = time;
      time += ms;
      if (last < resumeAt && time >= resumeAt) write("状态：进行中");
      if (time >= resumeAt + 100 * MINUTE) write("状态：已完成");
    },
  });
  assert.equal(time, start + 285 * MINUTE);
  assert.deepEqual(notices, [["[可能停了] AutoPilot", start + 275 * MINUTE]]);
});

test("续做逾期十分钟才提醒，改期、取消和终态以报告头为准", async t => {
  const path = join(sandbox(t), "report.md");
  const write = (mins, status = "进行中") => {
    writeFileSync(path, `状态：${status}\n续做时间：${at(mins).iso}`);
    return readReport(path);
  };
  const notices = [];
  const check = reportCheck(async title => notices.push(title));
  await check(write(180), now + 120 * MINUTE);
  const later = write(240);
  await check(later, now + 249 * MINUTE);
  assert.deepEqual(notices, []);
  await check(later, now + 250 * MINUTE);
  await check(write(240), now + 255 * MINUTE);
  assert.deepEqual(notices, ["[未按时续做] AutoPilot"]);
  for (const status of ["已完成", "卡住"]) {
    assert.equal(write(300, status).done, true);
    await monitor(path, () => assert.fail("终态仍在检查"));
  }
  for (const line of ["", "续做时间：无", "续做时间：2026-12-20T22:03:26", `正文\n续做时间：${at(300).iso}`]) {
    writeFileSync(path, "状态：进行中\n" + line);
    assert.equal(readReport(path).resumeAt, undefined);
  }
});

test("通知失败后重试，成功后同一版本只报一次", async () => {
  let calls = 0;
  const check = reportCheck(async () => { if (++calls === 1) throw new Error("offline"); });
  const old = { mtime: now - 91 * MINUTE };
  await check(old, now);
  await check(old, now + 5 * MINUTE);
  await check(old, now + 10 * MINUTE);
  assert.equal(calls, 2);
  await check({ mtime: now }, now + 91 * MINUTE);
  assert.equal(calls, 3);
});

test("多次发送失败后退避一小时", async () => {
  let calls = 0;
  const check = reportCheck(async () => { calls++; throw new Error(); });
  for (let i = 0; i < 70; i += 5) await check({ mtime: now - 91 * MINUTE }, now + i * MINUTE);
  assert.equal(calls, 3);
  await check({ mtime: now - 91 * MINUTE }, now + 70 * MINUTE);
  assert.equal(calls, 4);
});

test("持续读不到报告单独报警，恢复后再次失联可再报", async () => {
  const notices = [];
  const check = reportCheck(async title => notices.push(title));
  for (let i = 0; i < 2; i++) await check(null, now);
  assert.equal(notices.length, 0);
  for (let i = 0; i < 4; i++) await check(null, now);
  assert.deepEqual(notices, ["[报告异常] AutoPilot"]);
  await check({ mtime: now }, now);
  for (let i = 0; i < 3; i++) await check(null, now);
  assert.equal(notices.length, 2);
  const old = { mtime: now - 100 * MINUTE };
  await check(old, now);
  for (let i = 0; i < 3; i++) await check(null, now);
  await check(old, now);
  assert.equal(notices.length, 4);
});

test("只查本机配置的 HTTPS 入口，禁止重定向和主动刷新", async () => {
  const config = { url: "https://example.invalid/mcp" };
  let calls = 0;
  const request = async (url, init) => {
    calls++;
    assert.equal(url, config.url);
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer fake");
    assert.deepEqual(JSON.parse(init.body).params, { name: "list_quotas", arguments: {} });
    return { ok: true, json: async () => ({ result: { content: [{ text: JSON.stringify(snapshot()) }] } }) };
  };
  assert.deepEqual(await listQuotas(config, "fake", request), snapshot());
  await assert.rejects(listQuotas(config, "", request));
  await assert.rejects(listQuotas(config, "fake", async () => ({ ok: false })));
  for (const url of ["http://example.invalid/mcp", "https://example.invalid/mcp?x=1",
    "https://user@example.invalid/mcp", "https://example.invalid/mcp#fragment"]) {
    await assert.rejects(listQuotas({ url }, "fake", request));
  }
  assert.equal(calls, 1);
});

test("地址和密钥可取自 pi 的 MCP 配置，读不到有效值时按配置错误处理", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  const pi = join(home, "pi mcp.json");
  const url = "https://example.invalid/mcp";
  const configure = value => writeFileSync(join(dir, "lamplighter.json"), "\uFEFF" + JSON.stringify(value));
  const entry = (Authorization, address = url) =>
    writeFileSync(pi, "\uFEFF" + JSON.stringify({ mcpServers: { lamplighter: { url: address, headers: { Authorization } } } }));
  const rejects = () => assert.throws(() => connection(home, "env-key"), ConfigurationError);
  mkdirSync(dir, { recursive: true });
  configure({ url });
  assert.deepEqual(connection(home, "env-key"), { config: { url }, key: "env-key" });
  entry("Bearer file-key");
  for (const from of ["~/pi mcp.json", "~\\pi mcp.json", pi]) {
    configure({ from });
    assert.deepEqual(connection(home, "env-key"), { config: { url }, key: "file-key" });
  }
  for (const value of ["Bearer ${LAMPLIGHTER_MCP_KEY}", "Bearer ", "file-key", ["Bearer file-key"], undefined]) {
    entry(value);
    rejects();
  }
  for (const address of ["https://${HOST}/mcp", "https://example.invalid/${PATH}", null]) {
    entry("Bearer file-key", address);
    rejects();
  }
  writeFileSync(pi, "{}");
  rejects();
  for (const from of ["~/missing.json", "", 1, null]) {
    configure({ from });
    rejects();
  }
});

test("预测优先，速度兜底，先重置的窗口不按预测报警", () => {
  assert.equal(evaluate({ estimated_exhaustion: at(20) })[0].level, 1);
  assert.equal(evaluate({ estimated_exhaustion: at(10) })[0].level, 2);
  assert.equal(evaluate({ consumption_percent_per_hour: 150 })[0].level, 1);
  assert.deepEqual(evaluate({ estimated_exhaustion: at(30), consumption_percent_per_hour: 300 }), []);
  assert.deepEqual(evaluate({ reset: at(1), estimated_exhaustion: at(3) }), []);
  assert.deepEqual(evaluate({ exhausts_before_reset: false, consumption_percent_per_hour: 300 }), []);
});

test("单号、整组和 7 天窗口可独立预警，组名精确匹配", () => {
  assert.match(evaluate({ kind: "7d", remaining_percent: 10 })[0].message, /7d/);
  assert.equal(evaluate({ remaining_percent: 15 }, 15)[0].level, 1);
  assert.equal(evaluate({ remaining_percent: 10 }, 10)[1].level, 2);
  assert.deepEqual(risks(snapshot({}, 0), ["service/Group"], now), []);
  const data = snapshot({ remaining_percent: 10 }, 10);
  data.groups[0].accounts.push({ windows: [{ ...window, stale: true }] });
  const alerts = risks(data, targets, now);
  assert.equal(alerts.length, 2);
  assert.match(alerts[1].message, /仅已知账号/);
});

test("停用账号不参与加权，未开始的窗口不屏蔽其他窗口", () => {
  const data = snapshot({ remaining_percent: 12 }, 55);
  const accounts = data.groups[0].accounts;
  accounts.push({ credential_invalid: true, windows: [window] }, { account_suspended: true, windows: [window] });
  assert.match(risks(data, targets, now)[0].message, /12.0%/);
  accounts.push({ windows: [{...window, started: false}] });
  assert.match(risks(data, targets, now)[0].message, /仅已知账号/);
});

test("未开始、缺失、过期或重置的窗口不当作耗尽", () => {
  for (const patch of [{ started: false }, { stale: true }, { remaining_percent: null }, { age_seconds: 901 },
    { reset: at(-1) }, { read_at: at(-17) }, { kind: "other" }]) {
    assert.deepEqual(evaluate({ remaining_percent: 0, ...patch }, 2), []);
  }
});

test("一组缺少读数不影响其他组", () => {
  const data = snapshot({ remaining_percent: 3 });
  data.groups.unshift({ provider: "other", group: "B", accounts: [{ windows: null }], totals: null });
  const alerts = risks(data, ["other/B", ...targets], now);
  assert.equal(alerts.length, 2);
  assert.ok(alerts.every(alert => alert.message.startsWith("第 2 组")));
});

test("同一窗口只报新风险、升级和重置后的风险，不存账号名", () => {
  const seen = {};
  const warning = evaluate({ estimated_exhaustion: at(15) });
  assert.equal(unseen(warning, seen, now).length, 1);
  assert.equal(unseen(warning, seen, now).length, 0);
  assert.equal(unseen(evaluate({ estimated_exhaustion: at(5) }), seen, now).length, 1);
  assert.equal(unseen(warning, seen, now + 61 * MINUTE).length, 1);
  assert.doesNotMatch(JSON.stringify(seen), /private-label/);
});

// 用独立 Node 进程检查真正的 CLI、退出码和重挂，不连接网络或改变电源设置。
function cli(home, script, args, mock) {
  const url = new URL(`../skills/autopilot/scripts/${script}.mjs`, import.meta.url);
  const source = `import { homedir } from 'node:os';
    import timers from 'node:timers/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import childProcess from 'node:child_process';
    import { EventEmitter } from 'node:events';
    childProcess.spawn = () => {
      console.log('mock keep awake');
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('exit', 0));
      return child;
    };
    const start = Date.now();
    let time = start;
    Date.now = () => time;
    timers.setTimeout = async () => {
      console.log('waiting for next check');
      time += 5 * 60 * 1000;
      if (time > start + 15 * 60 * 1000) time += 25 * 60 * 60 * 1000;
    };
    syncBuiltinESMExports();
    if (homedir() !== process.env.HOME) throw Error('unexpected test home');
    globalThis.fetch = async (url, init) => { ${mock} };
    process.argv = [process.execPath, 'test', ...${JSON.stringify(args)}];
    await import(${JSON.stringify(url.href)});`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8", timeout: 10000,
    env: { ...process.env, HOME: home, USERPROFILE: home, LAMPLIGHTER_MCP_KEY: "test-key" },
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /test-key|private-label|test-device/);
  return result;
}

test("Bark 只认成功响应，错误正文和地址不落日志", t => {
  const home = sandbox(t);
  const dir = join(home, ".agents/memory/preferences");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "\uFEFF## 自动驾驶\n- Bark 地址：`https://example.invalid/test-device`\n");
  const args = ["send", "@memory", "test", "body"];
  for (const code of [400, 200]) {
    const result = cli(home, "bark", args, `return {ok:true,json:async()=>({code:${code},message:'test-device'})}`);
    assert.equal(result.status, code === 200 ? 0 : 1, result.stderr);
  }
});

test("没有 Bark 地址也能启动报告看门狗和防睡眠", t => {
  const home = sandbox(t);
  const report = join(home, "wait.md");
  writeFileSync(report, `状态：进行中\n续做时间：${at(190).iso}`);
  const result = cli(home, "bark", ["watch", "@memory", report], "throw Error('unexpected fetch')");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Bark 地址/);
  assert.match(result.stdout, /waiting for next check/);
  if (["win32", "darwin"].includes(process.platform)) assert.match(result.stdout, /mock keep awake/);
  if (process.platform === "win32") assert.match(result.stdout, /Windows 已接受防睡眠请求/);
});

test("预警以 75 退出，重挂去重，查询期间收尾不再报警并清理记录", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lamplighter.json"), JSON.stringify({ url: "https://example.invalid/mcp" }));
  const report = join(home, "progress.md");
  writeFileSync(report, "状态：进行中");
  const run = (before, data) => cli(home, "quota", [report, ...targets], `${before}
    return {ok:true,json:async()=>({result:{content:[{text:${JSON.stringify(JSON.stringify(data))}}]}})};`);
  const low = snapshot({ remaining_percent: 4 }, 4);
  assert.equal(run("", { groups: [] }).status, 78);
  writeFileSync(report, `状态：进行中\n续做时间：${at(10).iso}`);
  const waiting = run("console.log('quota query');", { groups: [] });
  assert.equal(waiting.status, 78);
  assert.deepEqual(waiting.stdout.trim().split(/\r?\n/), ["waiting for next check", "waiting for next check", "quota query"]);
  writeFileSync(report, "状态：进行中");
  const pause = `const {writeFileSync}=await import('node:fs');
    writeFileSync(process.argv[2], '状态：进行中\\n续做时间：${at(180).iso}');`;
  const paused = run(pause, low);
  assert.equal(paused.status, 0, paused.stderr);
  assert.doesNotMatch(paused.stderr, /额度预警/);
  writeFileSync(report, "状态：进行中");
  const offline = run("throw Error('offline');", low);
  assert.equal(offline.status, 78);
  assert.equal(offline.stdout.trim().split("\n").length, 2);
  const alarm = run("", low);
  assert.equal(alarm.status, 75, alarm.stderr);
  assert.match(alarm.stderr, /AutoPilot 额度预警/);
  const store = join(home, ".agents/autopilot");
  assert.doesNotMatch(readFileSync(join(store, readdirSync(store)[0]), "utf8"), /private-label|test-key/);
  const rearmed = run("", low);
  if (process.platform === "win32") {
    const alternate = cli(home, "quota", [report.toUpperCase(), ...targets],
      'return {ok:true,json:async()=>({result:{content:[{text:' + JSON.stringify(JSON.stringify(low)) + '}]}})}');
    assert.equal(alternate.status, 0, alternate.stderr);
    assert.match(alternate.stdout, /waiting for next check/);
  }
  assert.equal(rearmed.status, 0, rearmed.stderr);
  assert.match(rearmed.stdout, /waiting for next check/);
  assert.doesNotMatch(rearmed.stderr, /额度预警|暂时未知/);
  const done = `const {writeFileSync}=await import('node:fs');writeFileSync(process.argv[2], '状态：已完成');`;
  const end = run(done, snapshot({ window: "another", remaining_percent: 0 }));
  assert.equal(end.status, 0, end.stderr);
  assert.doesNotMatch(end.stderr, /额度预警/);
  assert.deepEqual(readdirSync(store), []);
  const closed = run("throw Error('unexpected fetch')", low);
  assert.equal(closed.status, 0);
  assert.equal(closed.stdout + closed.stderr, "");
  writeFileSync(report, "");
  const missing = run("", low);
  assert.equal(missing.status, 78);
  assert.match(missing.stderr, /读不到报告/);
  writeFileSync(report, "状态：进行中");
  writeFileSync(join(dir, "lamplighter.json"), "{}");
  const configError = run("", low);
  assert.equal(configError.status, 78);
  assert.equal(configError.stdout, "");
});

test("额度脚本用文件里的密钥查询，每次重读配置，出错时不泄露来源", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  const pi = join(home, "pi-source.json");
  const report = join(home, "progress.md");
  const entry = Authorization => JSON.stringify({ mcpServers: { lamplighter: { url: "https://example.invalid/mcp", headers: { Authorization } } } });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lamplighter.json"), JSON.stringify({ from: "~/pi-source.json" }));
  writeFileSync(report, "状态：进行中");
  const run = mock => {
    const result = cli(home, "quota", [report, ...targets], `console.log('quota query');${mock}`);
    assert.doesNotMatch(result.stdout + result.stderr, /file-key|pi-source|example\.invalid|NAME/);
    return result;
  };
  const broken = entry("Bearer ${NAME}");
  // 首次查询时改坏来源，下次检查应立即退出。
  writeFileSync(pi, entry("Bearer file-key"));
  const changed = run(`const {writeFileSync}=await import('node:fs');
    writeFileSync(${JSON.stringify(pi)}, ${JSON.stringify(broken)});throw Error('offline');`);
  assert.equal(changed.status, 78, changed.stderr);
  assert.deepEqual(changed.stdout.trim().split(/\r?\n/), ["quota query", "waiting for next check"]);
  // 环境变量有密钥也不回退，不发请求。坏 JSON 和缺文件的原始错误带有片段或路径。
  for (const source of [broken, "Bearer file-key", null]) {
    if (source === null) rmSync(pi);
    else writeFileSync(pi, source);
    const invalid = run("");
    assert.equal(invalid.status, 78);
    assert.equal(invalid.stdout, "");
  }
  writeFileSync(pi, entry("Bearer file-key"));
  const alarm = run(`if (init.headers.Authorization !== 'Bearer file-key') throw Error('wrong key');
    return {ok:true,json:async()=>({result:{content:[{text:${JSON.stringify(JSON.stringify(snapshot({ remaining_percent: 4 }, 4)))}}]}})};`);
  assert.equal(alarm.status, 75, alarm.stderr);
});

test("Roam 只收到固定信号，预警、故障、终态和登记号各自独立", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lamplighter.json"), JSON.stringify({ url: "https://example.invalid/mcp" }));
  const report = join(home, "progress.md");
  const id = "af7cbbdc-8332-49c5-a6c6-f37005ded747";
  const other = "9b0d6b31-99ce-45bb-9d96-a50ece1f7658";
  const read = id => readFileSync(join(home, ".agents/autopilot/wakeup", id), "utf8");
  writeFileSync(report, "状态：进行中");
  const args = ["--wake", id, report, ...targets];
  const data = snapshot({ remaining_percent: 2 });
  const low = `return {ok:true,json:async()=>({result:{content:[{text:${JSON.stringify(JSON.stringify(data))}}]}})};`;
  assert.equal(cli(home, "quota", args, low).status, 75);
  assert.equal(read(id), "quota");
  assert.equal(cli(home, "quota", ["--wake", other, report, ...targets], "throw Error('offline')").status, 78);
  assert.equal(read(other), "error");
  assert.equal(read(id), "quota");
  assert.equal(cli(home, "quota", ["--wake", "../../bad", report, ...targets], low).status, 2);
  writeFileSync(report, "状态：卡住");
  assert.equal(cli(home, "bark", ["--wake", other, "watch", "@memory", report], "throw Error('unexpected fetch')").status, 0);
  assert.equal(read(other), "done");
  assert.equal(cli(home, "quota", args, low).status, 0);
  assert.equal(read(id), "done");
});

test("终态信号在文件短暂占用后重试，不重建已被插件移除的心跳", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lamplighter.json"), JSON.stringify({ url: "https://example.invalid/mcp" }));
  const report = join(home, "progress.md");
  writeFileSync(report, "状态：进行中");
  const id = "b3b3b73c-93cf-4446-a11d-c167c3ea5b32";
  const args = ["--wake", id, report, ...targets];
  const signals = join(home, ".agents/autopilot/wakeup");
  const retry = cli(home, "quota", args, `
    const { default: fs } = await import('node:fs');
    const rename = fs.renameSync;
    let remaining = 2;
    fs.renameSync = (...args) => {
      if (remaining-- > 0) throw Error('busy');
      rename(...args);
    };
    syncBuiltinESMExports();
    return {ok:true,json:async()=>({result:{content:[{text:'{"groups":[]}'}]}})};`);
  assert.equal(retry.status, 78, retry.stderr);
  assert.deepEqual(readdirSync(signals), [id]);
  assert.equal(readFileSync(join(signals, id), "utf8"), "error");
  const removed = cli(home, "quota", args, `
    const { unlinkSync } = await import('node:fs');
    unlinkSync(${JSON.stringify(join(signals, id))});
    return {ok:true,json:async()=>({result:{content:[{text:'{"groups":[]}'}]}})};`);
  assert.equal(removed.status, 78, removed.stderr);
  assert.deepEqual(readdirSync(signals), []);
});

test("查询中已确认终态后，报告暂时消失也不误报，仍清理去重文件", t => {
  const home = sandbox(t);
  const dir = join(home, ".config/pi/mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lamplighter.json"), JSON.stringify({ url: "https://example.invalid/mcp" }));
  const report = join(home, "finish.md");
  writeFileSync(report, "状态：进行中");
  const id = "4e3e1586-b5c7-4e88-a4be-ce09a6931521";
  const low = `return {ok:true,json:async()=>({result:{content:[{text:${JSON.stringify(JSON.stringify(snapshot({remaining_percent:2})))}}]}})};`;
  assert.equal(cli(home, "quota", [report, ...targets], low).status, 75);
  const result = cli(home, "quota", ["--wake", id, report, ...targets], `
    const { default: fs } = await import('node:fs');
    fs.writeFileSync(process.argv[4], '状态：已完成');
    const close = fs.closeSync;
    fs.closeSync = fd => {
      close(fd);
      fs.rmSync(process.argv[4], {force:true});
    };
    syncBuiltinESMExports();
    ${low}`);
  assert.equal(result.status, 0, result.stderr);
  const store = join(home, ".agents/autopilot");
  assert.equal(readFileSync(join(store, "wakeup", id), "utf8"), "done");
  assert.deepEqual(readdirSync(store), ["wakeup"]);
});
