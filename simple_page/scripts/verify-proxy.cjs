const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { createRequire } = require('node:module');
const { once } = require('node:events');

const appRequire = createRequire(path.resolve(process.argv[2], 'package.json'));
const { createProxyMiddleware } = appRequire('http-proxy-middleware');
const wsModule = appRequire('ws');
const WebSocket = wsModule.WebSocket || wsModule;
const WebSocketServer = wsModule.WebSocketServer || wsModule.Server;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
async function get(port, route) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: route }, res => {
      let text = '';
      res.on('data', data => text += data);
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject);
  });
}

async function main() {
  assert.equal(appRequire('http-proxy-middleware/package.json').version, '2.0.12');
  const backend = http.createServer((req, res) => res.end('proxied'));
  const wss = new WebSocketServer({ server: backend });
  wss.on('connection', ws => ws.on('message', message => ws.send(message)));
  await listen(backend);
  const proxy = createProxyMiddleware(['/api', '/ws'], {
    target: `http://127.0.0.1:${backend.address().port}`,
    ws: true,
    logLevel: 'silent'
  });
  const gateway = http.createServer((req, res) => proxy(req, res, () => {
    res.writeHead(404);
    res.end('not found');
  }));
  gateway.on('upgrade', proxy.upgrade);
  await listen(gateway);
  const port = gateway.address().port;
  assert.deepEqual(await get(port, '/api'), {status: 200, text: 'proxied'});
  assert.equal((await get(port, '/outside')).status, 404);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await once(ws, 'open');
  const message = once(ws, 'message');
  ws.send('echo');
  assert.equal(String((await message)[0]), 'echo');
  ws.close();
  await once(ws, 'close');
  for (let i = 0; i < 5; i++) {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    await once(socket, 'connect');
    socket.write('GET /outside HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    await wait(100);
    socket.resetAndDestroy();
    await wait(100);
  }
  assert.deepEqual(await get(port, '/api'), {status: 200, text: 'proxied'});
  await Promise.all([
    new Promise(resolve => gateway.close(resolve)),
    new Promise(resolve => backend.close(resolve)),
    new Promise(resolve => wss.close(resolve))
  ]);
  console.log('PASS: patched version, HTTP proxy, WebSocket echo, five rejected-path TCP resets, process still alive');
}
const timeout = setTimeout(() => { console.error('Verification timed out'); process.exit(1); }, 15000);
main().then(() => clearTimeout(timeout), error => { console.error(error); process.exit(1); });
