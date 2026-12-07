// #1413: use the real Properties controls and PDF saver/loader in a browser.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { PDFDocument } from 'pdf-lib';
const root = fileURLToPath(new URL('../', import.meta.url));
const cache = await mkdtemp(path.join(tmpdir(), 'opds-dimension-'));
const server = await createServer({ root, cacheDir: cache, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false } });
let browser;
try {
  await server.listen(); browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0], { timeout: 120000 });
  await page.waitForSelector('#tool-select', { timeout: 120000 });
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]);
  await page.evaluate(async bytes => {
    const tabs = await import('/js/ui/chrome/tabs.js');
    const loader = await import('/js/pdf/loader.js');
    const state = await import('/js/core/state.ts');
    const props = await import('/js/solid/stores/propertiesStore.js');
    const saver = await import('/js/pdf/saver.js');
    const tab = tabs.createTab('dimension.pdf');
    await loader.loadPDF('dimension.pdf', tab.index, new Uint8Array(bytes));
    const doc = state.getActiveDocument(); await doc._annotationCompletion;
    const { createAnnotation } = await import('/js/annotations/factory.js');
    doc.annotations.push(createAnnotation({ type: 'measureDistance', page: 1,
      startX: 100, startY: 200, endX: 350, endY: 200,
      startHead: 'openCircle', endHead: 'openCircle', headSize: 12,
      lineWidth: 1, color: '#ff0000', strokeColor: '#ff0000', measureText: '250' }));
    doc.selectedAnnotation = doc.annotations.at(-1);
    doc.selectedAnnotations = [doc.selectedAnnotation];
    props.storeShowProperties(doc.selectedAnnotation);
    window.dimTest = { tabs, loader, state, props, saver };
  }, Array.from(await pdf.save()));
  const section = page.locator('#prop-line-endings-section');
  const heads = section.locator('select');
  assert.equal(await heads.nth(0).inputValue(), 'openCircle');
  assert.ok(await heads.nth(0).locator('option:checked').innerText());
  await heads.nth(0).selectOption('circle');
  await heads.nth(1).selectOption('circle');
  const size = section.locator('input');
  await size.fill('5'); await size.press('Enter');
  assert.deepEqual(await page.evaluate(() => {
    const a = window.dimTest.state.getActiveDocument().annotations[0];
    return [a.startHead, a.endHead, a.headSize];
  }), ['circle', 'circle', 5]);
  await page.waitForFunction(() => window.__pdfRenderInFlight === 0);
  await page.evaluate(async () => {
    const { tabs, loader, state, props, saver } = window.dimTest;
    const bytes = await saver.bouwMomentopname(state.getActiveDocument());
    const tab = tabs.createTab('dimension-reopened.pdf');
    await loader.loadPDF('dimension-reopened.pdf', tab.index, bytes.slice());
    const doc = state.getActiveDocument(); await doc._annotationCompletion;
    const ann = doc.annotations.find(a => a.type === 'measureDistance');
    doc.selectedAnnotation = ann; doc.selectedAnnotations = [ann];
    props.storeShowProperties(ann);
  });
  assert.equal(await heads.nth(0).inputValue(), 'circle');
  assert.equal(await heads.nth(1).inputValue(), 'circle');
  assert.equal(await size.inputValue(), '5');
  if (process.env.OPDS_PROOF_DIR) {
    await mkdir(process.env.OPDS_PROOF_DIR, { recursive: true });
    await size.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(process.env.OPDS_PROOF_DIR, 'dimension-reopened.png') });
  }
  assert.deepEqual(errors, []);
  console.log('PASS #1413: real Properties Circle/Circle/5 survives PDF save/reopen; legacy openCircle is visible');
} finally { await browser?.close(); await server.close(); await rm(cache, { recursive: true, force: true }); }
