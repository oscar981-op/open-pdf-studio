// Run after build:web-unit. Tests the published files under a URL subdirectory.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { PDFDocument, PDFName } from 'pdf-lib';

const output = resolve(process.env.OPDS_PROOF_DIR || '/tmp/opds-embedded-panel-proof');
await mkdir(output, { recursive: true });
const root = resolve(process.env.OPDS_PANEL_DIST || 'dist-panel');
const server = createServer(async (req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = resolve(root, '.' + name.slice('/embed'.length));
  if (!name.startsWith('/embed/') || !file.startsWith(root + '/')) { res.writeHead(404).end(); return; }
  try {
    const bytes = await readFile(file);
    res.setHeader('content-type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' })[extname(file)] || 'application/octet-stream');
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/embed`;
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '/panel/index.html');
  await page.waitForFunction(() => !document.querySelector('#file').disabled);
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 700]).drawText('Embedded PDF proof', { x: 40, y: 600, size: 24 });
  pdf.addPage([600, 700]).drawText('Second page', { x: 40, y: 600 });
  await page.locator('#file').setInputFiles({ name: 'example.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.waitForFunction(() => !document.querySelector('#export').disabled);
  const frame = page.frameLocator('#frame');
  assert.match(await page.locator('#status').textContent(), /2 pagina/);
  await page.locator('#edit').check();
  const shape = frame.locator('open-pdf-studio').locator('button[data-naam="shape"]');
  await shape.waitFor({ state: 'visible' });
  await shape.click();
  const canvas = frame.locator('open-pdf-studio').locator('canvas.laag');
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 60, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 180, box.y + 150, { steps: 6 });
  await page.mouse.up();
  await page.locator('#overview-tab').click();
  assert.equal(await page.locator('#pdf').isVisible(), false);
  await page.locator('#pdf-tab').click();
  await page.screenshot({ path: resolve(output, 'pdf-panel.png') });
  const download = page.waitForEvent('download');
  await page.locator('#export').click();
  const artifact = await download;
  const saved = resolve(output, 'exported.pdf');
  await artifact.saveAs(saved);
  const exported = await PDFDocument.load(await readFile(saved));
  assert.equal(exported.getPageCount(), 2);
  const annotations = exported.getPage(0).node.lookup(PDFName.of('Annots'));
  assert.equal(annotations.size(), 1);
  assert.equal(String(exported.context.lookup(annotations.get(0)).get(PDFName.of('Subtype'))), '/Square');
  await page.evaluate(async base => {
    const { connectPdfPanel } = await import(base + '/panel-client.js');
    const container = document.createElement('div'); document.body.append(container);
    const client = await connectPdfPanel(container, { frameUrl: base + '/frame/index.html' });
    const pending = client.setMode('edit').then(() => false, () => true);
    client.destroy();
    if (!await pending || container.querySelector('iframe')) throw new Error('SDK disposal failed');
    const rejected = await client.exportPdf().then(() => false, () => true);
    if (!rejected) throw new Error('Closed SDK accepted export');
    container.remove();
  }, base);
  // A second host origin drives the same built frame via postMessage.
  const host = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html><body><iframe title="Cross-origin PDF"></iframe></body></html>');
  });
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  try {
    await page.goto(`http://127.0.0.1:${host.address().port}`);
    await page.evaluate(async (frameBase) => {
      const el = document.querySelector('iframe');
      const url = new URL(frameBase + '/frame/index.html');
      url.hash = new URLSearchParams({ hostOrigin: location.origin });
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('ready timeout')), 15000);
        window.addEventListener('message', e => {
          if (e.source === el.contentWindow && e.origin === url.origin && e.data?.type === 'gereed') {
            clearTimeout(timeout); resolve();
          }
        });
        el.src = url;
      });
    }, base);
    const reply = await page.evaluate(async ({ bytes, origin }) => {
      const frame = document.querySelector('iframe');
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('load timeout')), 15000);
        window.addEventListener('message', e => {
          if (e.source === frame.contentWindow && e.origin === origin && e.data?.id === 'cross-load') {
            clearTimeout(timeout); resolve(e.data);
          }
        });
        frame.contentWindow.postMessage({ opds: 1, id: 'cross-load', type: 'laad', bytes: new Uint8Array(bytes).buffer }, origin);
      });
    }, { bytes: [...await pdf.save()], origin: new URL(base).origin });
    assert.equal(reply.type, 'laad:klaar');
    assert.equal(reply.info.pages, 2);
  } finally { await new Promise(resolve => host.close(resolve)); }
  assert.deepEqual(errors, []);
  console.log('PASS: subpath build, real iframe load, shape, tab retention, PDF export, distinct-origin host. Evidence: ' + output);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
