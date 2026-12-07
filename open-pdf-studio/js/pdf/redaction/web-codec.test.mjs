import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'vite';
import { webAliassen } from '../../../scripts/web-bouw.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';

test('production web alias refuses compressed pixel edits without shipping a decoder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opds-web-codec-'));
  try {
    const result = await build({
      configFile: false, logLevel: 'silent', resolve: { alias: webAliassen(process.cwd(), 'hosted') },
      build: { write: false, minify: false, target: 'es2022', lib: { entry: resolve('js/pdf/redaction/images.js'), formats: ['es'] }, rollupOptions: { external: ['pdf-lib'] } },
    });
    const chunks = (Array.isArray(result) ? result[0] : result).output.filter(x => x.type === 'chunk');
    assert.equal(chunks.length, 1);
    assert.ok(Object.keys(chunks[0].modules).some(x => x.endsWith('/image-codec.web.js')));
    assert.ok(!Object.keys(chunks[0].modules).some(x => /node_modules.*mupdf/.test(x)));
    // Use the same pdf-lib instance: PDF objects depend on class identity.
    const code = chunks[0].code.replace(/from ['"]pdf-lib['"]/g, `from '${pathToFileURL(resolve('node_modules/pdf-lib/cjs/index.js')).href}'`);
    const file = join(dir, 'images.mjs'); await writeFile(file, code);
    const { redactImageStream } = await import(pathToFileURL(file));
    const doc = await PDFDocument.create();
    const meta = { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' };
    const stream = doc.context.stream(new Uint8Array([255, 216, 255, 217]), { ...meta, Filter: 'DCTDecode' });
    const ctm = [100, 0, 0, 100, 0, 0];
    const partial = [[[0, 0], [20, 0], [20, 100], [0, 100]]];
    await assert.rejects(redactImageStream(doc.context, stream, ctm, partial, [0, 0, 0]), { code: 'REDACTION_UNSUPPORTED_IMAGE' });
    const full = [[[0, 0], [100, 0], [100, 100], [0, 100]]];
    assert.deepEqual(await redactImageStream(doc.context, stream, ctm, full, [0, 0, 0]), { drop: true });
    const raw = doc.context.flateStream(new Uint8Array(12).fill(200), meta);
    assert.ok((await redactImageStream(doc.context, raw, ctm, partial, [0, 0, 0])).stream);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
