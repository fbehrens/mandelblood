// Renders explainer.html to web/explainer.mp4 with headless Chrome and ffmpeg: node video/render.mjs
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FPS = 30, PORT = 9334;
const root = new URL('..', import.meta.url);
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'explainer-'));
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', new URL('video/explainer.html#render', root).href], { stdio: 'ignore' });
try {
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    await new Promise((r) => setTimeout(r, 200));
    page = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((t) => t.url.includes('explainer')), () => null);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await once(ws, 'open');
  let id = 0;
  const evaluate = (expression) => new Promise((resolve, reject) => {
    const mine = ++id;
    ws.addEventListener('message', function listen({ data }) {
      const m = JSON.parse(data);
      if (m.id !== mine) return;
      ws.removeEventListener('message', listen);
      if (m.error || m.result.exceptionDetails) reject(new Error(data.slice(0, 500)));
      else resolve(m.result.result.value);
    });
    ws.send(JSON.stringify({ id: mine, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', FPS, '-i', '-',
    '-c:v', 'libx264', '-crf', '23', '-preset', 'medium', '-vf', 'scale=out_range=tv', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', new URL('web/explainer.mp4', root).pathname], { stdio: ['pipe', 'inherit', 'inherit'] });
  const frames = FPS * await evaluate('DURATION');
  for (let i = 0; i < frames; i++) {
    const jpeg = await evaluate(`frame(${i / FPS}); document.getElementById('c').toDataURL('image/jpeg', 0.95).split(',')[1]`);
    if (!ffmpeg.stdin.write(Buffer.from(jpeg, 'base64'))) await once(ffmpeg.stdin, 'drain');
  }
  ffmpeg.stdin.end();
  const [code] = await once(ffmpeg, 'close');
  if (code) throw new Error(`ffmpeg exited with ${code}`);
} finally {
  const closed = once(chrome, 'exit');
  chrome.kill();
  await closed;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
