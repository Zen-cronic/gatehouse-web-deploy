// Public entry point for a hosted copy of the site.
// The site only answers on 127.0.0.1 with its own Host and Origin, so this
// starts it as a child on a private port and forwards public traffic to it.
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const innerPort = Number(process.env.INNER_PORT || 4317);
const publicPort = Number(process.env.PORT || 10000);
const innerHost = '127.0.0.1:' + innerPort;
const innerOrigin = 'http://' + innerHost;

// Start the site with its own port. GATEHOUSE_API and the rest are inherited.
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(innerPort) },
  stdio: 'inherit',
});
let childUp = false;
child.on('exit', (code, signal) => {
  console.error('site exited', code ?? signal);
  process.exit(code ?? 1);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));

function waitForChild() {
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.connect(innerPort, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => { socket.destroy(); setTimeout(attempt, 200); });
    };
    attempt();
  });
}

function publicOrigin(req) {
  return process.env.PUBLIC_ORIGIN || 'https://' + req.headers.host;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    res.statusCode = childUp ? 200 : 503;
    return res.end(childUp ? 'ok' : 'starting');
  }
  const headers = { ...req.headers, host: innerHost };
  // Only the public origin is mapped; any other origin reaches the site as is,
  // so the site's own check still refuses it.
  if (req.headers.origin !== undefined && req.headers.origin === publicOrigin(req))
    headers.origin = innerOrigin;
  const upstream = http.request(
    { host: '127.0.0.1', port: innerPort, method: req.method, path: req.url, headers },
    (reply) => {
      res.writeHead(reply.statusCode, reply.statusMessage, reply.rawHeaders);
      reply.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.statusCode = 502;
    res.end('bad gateway');
  });
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
});

await waitForChild();
childUp = true;
server.listen(publicPort, '0.0.0.0', () => console.log('public proxy on port ' + publicPort));
