// #1737: use the real loader, layer switches, raster export and PDF.js.
// Only the native file chooser and filesystem are simulated.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const source = await PDFDocument.create();
const ctx = source.context;
const layer = name => ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of(name) }));
const red = layer('CAD-red'), blue = layer('CAD-blue');
source.catalog.set(PDFName.of('OCProperties'), ctx.obj({
  OCGs: [red, blue], D: { Order: [red, blue], OFF: [blue] },
}));
for (const rotation of [0, 90]) {
  const page = source.addPage([144, 72]);
  page.setRotation(degrees(rotation));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Properties: { R: red, B: blue } }));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(
    '/OC /R BDC 1 0 0 rg 0 0 72 72 re f EMC\n/OC /B BDC 0 0 1 rg 72 0 72 72 re f EMC')));
}
const bytes = await source.save();
const cache = await mkdtemp(join(tmpdir(), 'opds-layerless-'));
let browser, server;
try {
  server = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), cacheDir: cache,
    logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`, { timeout: 120000 });
  await page.waitForSelector('#tool-select', { timeout: 120000 });
  const result = await page.evaluate(async data => {
    const { loadPDF, getCachedPdfBytes } = await import('/js/pdf/loader.js');
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { toggleLayer } = await import('/js/ui/panels/layers.js');
    const { exportAsRasterPdf } = await import('/js/pdf/exporter.js');
    const { eigenLaagConfig } = await import('/js/pdf/lagen-schakelen.js');
    const pdfjs = await import('/node_modules/pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs';
    const path = '/plan.pdf';
    await loadPDF(path, createTab(path).index, new Uint8Array(data));
    const doc = getActiveDocument();
    await doc._annotationCompletion;
    const groups = [...await doc.pdfDoc.getOptionalContentConfig()];
    for (const [id, group] of groups) await toggleLayer(id, group.name === 'CAD-blue');
    const config = eigenLaagConfig(doc);
    const writes = [];
    let saved;
    window.__TAURI__ = { core: { invoke: async (cmd, body) => {
      if (cmd === 'file_exists') {
        if (body.path === '/changed.pdf') config.setVisibility(groups[0][0], true);
        return body.path === '/existing.pdf';
      }
      if (cmd === 'write_file_new' || cmd === 'write_file_atomic') {
        writes.push(cmd);
        saved = new Uint8Array(body).slice();
        return true;
      }
      return false;
    } } };
    const { switchToLeftPanelTab } = await import('/js/solid/stores/leftPanelStore.js');
    const { setEmptyMessage } = await import('/js/solid/stores/panels/layersStore.js');
    const { getDialogs } = await import('/js/solid/stores/dialogStore.js');
    const waitFor = async fn => {
      for (let i = 0; i < 250; i++) {
        const value = fn();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Timed out waiting for ' + fn);
    };
    switchToLeftPanelTab('layers');
    // Remount the toolbar after switching the browser harness to desktop mode.
    setEmptyMessage('loading');
    setEmptyMessage('');
    const button = await waitFor(() => document.getElementById('layers-export-copy'));
    const destinations = [];
    window.__TAURI__.dialog = { save: async opts => { destinations.push(opts.defaultPath); return null; } };
    for (const ok of [false, true]) {
      button.click();
      const warning = await waitFor(() => getDialogs().find(d => d.name === 'export-verlies'));
      if (warning.data.soort !== 'raster') throw new Error('Expected raster export warning');
      warning.data.resolve({ ok });
    }
    await waitFor(() => destinations.length);
    const exportCopy = dest => exportAsRasterPdf({ doc, layerlessCopy: true,
      outputPath: dest, openInTab: false });
    await exportCopy('/copy.pdf');
    const task = pdfjs.getDocument({ data: saved.slice() });
    const output = await task.promise;
    const samples = [];
    for (let n = 1; n <= output.numPages; n++) {
      const p = await output.getPage(n);
      const viewport = p.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const c = canvas.getContext('2d');
      await p.render({ canvasContext: c, viewport }).promise;
      const sample = (x, y) => Array.from(c.getImageData(x, y, 1, 1).data).slice(0, 3);
      samples.push([viewport.width, viewport.height, sample(36, 36), sample(n === 1 ? 108 : 36, n === 1 ? 36 : 108)]);
    }
    const groupCount = [...await output.getOptionalContentConfig()].length;
    await task.destroy();
    const copy = Array.from(saved);
    const blocked = [await exportCopy(path), await exportCopy('/existing.pdf'), await exportCopy('/changed.pdf')];
    config.setVisibility(groups[0][0], false);
    delete window.__TAURI__;
    return { writes, destinations, blocked, copy, samples, groupCount, source: Array.from(getCachedPdfBytes(path)),
      visible: [...config].filter(([, g]) => g.visible).map(([, g]) => g.name) };
  }, Array.from(bytes));
  assert.deepEqual(result.destinations, ['plan_no-layers.pdf']);
  assert.deepEqual(result.blocked, [false, false, false]);
  assert.deepEqual(result.writes, ['write_file_new']);
  assert.deepEqual(result.source, Array.from(bytes));
  assert.deepEqual(result.visible, ['CAD-blue']);
  assert.equal(result.groupCount, 0);
  assert.deepEqual(result.samples.map(r => r.slice(0, 2)), [[144, 72], [72, 144]]);
  for (const [, , hidden, visible] of result.samples) {
    assert.ok(hidden.every(v => v > 245), 'hidden red drawing must remain absent');
    assert.ok(visible[0] < 10 && visible[1] < 10 && visible[2] > 245, 'visible blue drawing must remain');
  }
  const output = await PDFDocument.load(Uint8Array.from(result.copy));
  for (const [, obj] of output.context.enumerateIndirectObjects()) {
    assert.doesNotMatch(String(obj.dict ?? obj), /\/OCProperties|\/OCG\b|\/OCMD\b|\/OC\b|CAD-red|CAD-blue/);
  }
  assert.deepEqual(errors, []);
  console.log('PASS Layers toolbar, warning and cancellation, current visibility, rotated page, no layer objects, new-file-only write, visibility change guard and unchanged source');
} finally {
  await browser?.close();
  await server?.close();
  await rm(cache, { recursive: true, force: true });
}
