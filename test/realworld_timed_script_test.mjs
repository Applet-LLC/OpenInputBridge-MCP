// list_devices / play_key_script の実機検証(v0.2.0)。
// 送るキーは害のないF13(スキャンコード0x64)だけ。node test/realworld_timed_script_test.mjs [device]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const device = Number(process.argv[2] ?? 0);
const entry = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const c = new Client({ name: "timed-script-test", version: "0" });
await c.connect(new StdioClientTransport({ command: "node", args: [entry] }));
const call = async (name, args) => {
  const r = await c.callTool({ name, arguments: args });
  return { text: r.content[0].text, isError: Boolean(r.isError) };
};
let failed = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? " - " + detail : ""}`);
  if (!ok) failed++;
};

// list_devices (armなしで呼べる)
const list = await call("list_devices", {});
const devs = JSON.parse(list.text);
check("list_devices returns 20 slots", !list.isError && devs.slots.length === 20,
  `present: ${devs.slots.filter((s) => s.present).map((s) => s.slot).join(",")}`);

// armなしでは送れない
check("play_key_script rejected when not armed", (await call("play_key_script", { device, events: [{ atMs: 0, action: "down", makeCode: 100 }] })).isError);
await call("enable_input_control", {});

// 時刻の精度: 100イベント、7ms刻み(down/upを交互)
const events = [];
for (let i = 0; i < 100; i++) events.push({ atMs: i * 7, action: i % 2 === 0 ? "down" : "up", makeCode: 100 });
const r = await call("play_key_script", { device, events });
const res = JSON.parse(r.text);
const worst = Math.max(...res.actualMs.map((t, i) => Math.abs(t - events[i].atMs)));
check("100 events at 7ms steps, worst error < 5ms", !r.isError && worst < 5, `worst=${worst.toFixed(2)}ms maxLateness=${res.maxLatenessMs}`);

// 押したままの自動解放(最後がdownで終わるスクリプト)
const held = JSON.parse((await call("play_key_script", { device, events: [{ atMs: 0, action: "down", makeCode: 100 }] })).text);
check("held key auto-released", held.releasedHeldKeys === 1);

// 入力の検証
check("decreasing atMs rejected", (await call("play_key_script", { device, events: [{ atMs: 10, action: "down", makeCode: 100 }, { atMs: 5, action: "up", makeCode: 100 }] })).isError);
check("key and makeCode together rejected", (await call("play_key_script", { device, events: [{ atMs: 0, action: "down", key: "KeyA", makeCode: 30 }] })).isError);
check("mouse slot rejected", (await call("play_key_script", { device: 15, events: [{ atMs: 0, action: "down", makeCode: 100 }] })).isError);

await c.close();
process.exit(failed ? 1 : 0);
