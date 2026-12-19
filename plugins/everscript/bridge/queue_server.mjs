// EverScript 对话通道 · Liu 电脑端队列服务（正式版，随插件 bridge/ 目录分发）
// 运行：Everboard 本地服务启动时自动带起（EVERSCRIPT_QUEUE=0 可禁用），
// 也可手动 node queue_server.mjs；须在 Tailscale 启动后启动才监听私有网地址。
// EverScript 右侧对话栏连 http://127.0.0.1:18741 发话/取回复；Cooper 的 hook 经
// Tailscale 私有网轮询 /pending 并 POST /reply 写回。队列只监听本机与
// Tailscale 私有网地址，不暴露公网。/pending、/reply 契约与原型一致。
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';

const PORT = Number(process.env.EVERSCRIPT_QUEUE_PORT) || 18741;
const STORE = process.env.EVERSCRIPT_QUEUE_STORE
  ? new URL(`file://${process.env.EVERSCRIPT_QUEUE_STORE}`)
  : new URL('./thread.jsonl', import.meta.url);
const load = () => fs.existsSync(STORE)
  ? fs.readFileSync(STORE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const save = rows => fs.writeFileSync(STORE, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

const PAGE = `<!doctype html><meta charset=utf-8><title>EverScript 对话原型</title>
<body style="font-family:sans-serif;background:#1a1a1a;color:#f5f5f5;max-width:560px;margin:40px auto;padding:0 16px">
<h3>EverScript 右侧对话栏（原型）</h3>
<div id=log style="min-height:300px;border:1px solid #444;border-radius:10px;padding:14px;margin-bottom:12px"></div>
<div style="display:flex;gap:8px">
<input id=t placeholder="跟 Cooper 说…（自动带当前镜）" style="flex:1;padding:10px;border-radius:6px;border:1px solid #444;background:#161616;color:#f5f5f5">
<button id=b style="padding:10px 18px;border-radius:6px;border:0;background:#f5f5f5;font-weight:600">发送</button></div>
<script>
async function refresh(){
  const rows = await (await fetch('/thread')).json();
  log.innerHTML = rows.map(r=>'<p><b>'+(r.role==='user'?'你':'Cooper')+'：</b>'+r.text+'</p>').join('') || '<p style="color:#888">暂无消息</p>';
}
b.onclick = async () => {
  if(!t.value.trim()) return;
  await fetch('/send',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({text:t.value,context:'第1集 1-3 舞蹈教室 镜09'})});
  t.value=''; refresh();
};
t.onkeydown = e => { if(e.key==='Enter') b.onclick(); };
refresh(); setInterval(refresh, 2000);
</script></body>`;

const server = http.createServer((req, res) => {
  // EverScript 插件在浏览器里跨源 fetch 本机队列，需要 CORS 头与 OPTIONS 预检。
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const send = (code, type, body) => { res.writeHead(code, {'Content-Type': type, ...cors}); res.end(body); };
  const json = (code, obj) => send(code, 'application/json; charset=utf-8', JSON.stringify(obj));
  if (req.method === 'GET' && req.url === '/') return send(200, 'text/html; charset=utf-8', PAGE);
  if (req.method === 'GET' && req.url === '/thread') return json(200, load());
  if (req.method === 'GET' && req.url === '/pending')
    return json(200, load().filter(r => r.role === 'user' && !r.handled));
  if (req.method === 'POST' && (req.url === '/send' || req.url === '/reply')) {
    let buf = '';
    req.on('data', c => buf += c);
    req.on('end', () => {
      const data = JSON.parse(buf || '{}');
      const rows = load();
      if (req.url === '/send') {
        // session/project 为多会话附加标识（向后兼容：旧客户端不带也能发，
        // 插件侧按老历史迁移）；hook 回复契约不变，仍只 POST /reply。
        const row = {id: crypto.randomBytes(4).toString('hex'), role: 'user',
          text: data.text || '', context: data.context || '', ts: Date.now() / 1000, handled: false,
          ...(data.session ? {session: data.session} : {}),
          ...(data.project ? {project: data.project} : {})};
        rows.push(row); save(rows); return json(200, row);
      }
      let origin = null;
      rows.forEach(r => { if (r.id === data.reply_to) { r.handled = true; origin = r; } });
      const row = {id: crypto.randomBytes(4).toString('hex'), role: 'assistant',
        text: data.text || '', reply_to: data.reply_to || '', ts: Date.now() / 1000,
        ...(origin?.session ? {session: origin.session} : {}),
        ...(origin?.project ? {project: origin.project} : {})};
      rows.push(row); save(rows); return json(200, row);
    });
    return;
  }
  json(404, {error: 'not found'});
});
// 只监听本机与 Tailscale 私有网地址（100.64.0.0/10），不暴露公网。
const addrs = ['127.0.0.1'];
for (const list of Object.values(os.networkInterfaces()))
  for (const n of list || [])
    if (n.family === 'IPv4') {
      const [a, b] = n.address.split('.').map(Number);
      if (a === 100 && b >= 64 && b <= 127) addrs.push(n.address);
    }
if (addrs.length === 1)
  console.log('未检测到 Tailscale 私有网地址，仅监听本机：对话栏本机可用，Cooper 远程连不上（先开 Tailscale 再重启 Everboard）');
for (const addr of addrs) {
  const s = http.createServer(server.listeners('request')[0]);
  s.on('error', err => console.log(`监听 ${addr}:${PORT} 失败（${err.code || err.message}），跳过该地址`));
  s.listen(PORT, addr, () => console.log(`监听 ${addr}:${PORT}`));
}
console.log(`浏览器打开 http://127.0.0.1:${PORT} 开始对话`);
