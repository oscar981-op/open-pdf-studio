import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { redactDocument } from './apply.js';
const N = PDFName.of;
const marks = [{ pageIndex: 0, quad: [[0, 0], [100, 0], [100, 100], [0, 100]], fill: [0, 0, 0] }];
async function fixture({ secondUse = false, inherited = false, secondPage = false, inheritedForm = false, partial = false } = {}) {
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const page = pdf.addPage([300, 300]);
  const image = ctx.register(ctx.flateStream(new Uint8Array(12).fill(183), { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' }));
  const xobjects = ctx.obj({ Im: image, Alias: image });
  const resources = ctx.obj({ XObject: xobjects });
  if (inheritedForm) {
    const form = ctx.register(ctx.flateStream('/Alias Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
    xobjects.set(N('Fm'), form);
  }
  if (inherited) ctx.lookup(page.node.get(N('Parent'))).set(N('Resources'), resources);
  else page.node.set(N('Resources'), resources);
  if (inherited) page.node.delete(N('Resources'));
  const streams = [ctx.register(ctx.stream(`q ${partial ? 200 : 80} 0 0 80 10 10 cm /Im Do Q`))];
  if (secondUse) streams.push(ctx.register(ctx.stream('q 80 0 0 80 180 180 cm /Alias Do Q')));
  if (inheritedForm) streams.push(ctx.register(ctx.stream('q 20 0 0 20 240 240 cm /Fm Do Q')));
  page.node.set(N('Contents'), ctx.obj(streams));
  if (secondPage) {
    const other = pdf.addPage([300, 300]);
    other.node.delete(N('Resources'));
    if (!inherited) other.node.set(N('Resources'), resources);
    other.node.set(N('Contents'), ctx.register(ctx.stream('q 80 0 0 80 10 10 cm /Im Do Q')));
  }
  return { pdf, image, original: Buffer.from(ctx.lookup(image).contents) };
}
const images = pdf => pdf.context.enumerateIndirectObjects().filter(([, obj]) => obj instanceof PDFRawStream && String(obj.dict.get(N('Subtype'))) === '/Image');
async function saved(pdf) { return PDFDocument.load(await pdf.save({ useObjectStreams: false })); }
for (const inherited of [false, true]) {
  test(`direct UI redaction removes original image and unused alias, inherited=${inherited}`, async () => {
    const f = await fixture({ inherited });
    await redactDocument(f.pdf, marks);
    const out = await saved(f.pdf);
    assert.equal(images(out).length, 0);
    assert.equal(out.getPage(0).node.Resources().lookup(N('XObject')).keys().length, 0);
  });
}
test('partial image replacement does not keep original compressed bytes', async () => {
  const f = await fixture({ partial: true });
  await redactDocument(f.pdf, marks);
  const out = await saved(f.pdf);
  assert.equal(images(out).length, 1);
  assert.ok(images(out).every(([, obj]) => !Buffer.from(obj.contents).equals(f.original)));
});
test('a later content stream can still use the same source via another name', async () => {
  const f = await fixture({ secondUse: true });
  await redactDocument(f.pdf, marks);
  const out = await saved(f.pdf);
  assert.equal(images(out).length, 1);
  const dict = out.getPage(0).node.Resources().lookup(N('XObject'));
  assert.ok(dict.has(N('Alias')));
  assert.equal(dict.has(N('Im')), false);
});
test('unredacted page keeps inherited resources and shared source pixels', async () => {
  const f = await fixture({ inherited: true, secondPage: true });
  await redactDocument(f.pdf, marks);
  const out = await saved(f.pdf);
  assert.equal(images(out).length, 1);
  assert.ok(out.getPage(1).node.Resources().lookup(N('XObject')).has(N('Im')));
  assert.equal(out.getPage(0).node.Resources().lookup(N('XObject')).keys().length, 0);
});
test('retained Form with caller resources is refused before pruning', async () => {
  const f = await fixture({ inheritedForm: true });
  await assert.rejects(redactDocument(f.pdf, marks), { code: 'REDACTION_UNSUPPORTED_RESOURCE_INHERITANCE' });
});

test('redacted nested form no longer retains its original image resource', async () => {
  const f = await fixture();
  const page = f.pdf.getPage(0), ctx = f.pdf.context;
  const resources = page.node.Resources();
  const form = ctx.register(ctx.flateStream('q 80 0 0 80 10 10 cm /Im Do Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Resources: resources,
  }));
  page.node.set(N('Resources'), ctx.obj({ XObject: { F: form } }));
  page.node.set(N('Contents'), ctx.register(ctx.stream('/F Do')));
  await redactDocument(f.pdf, marks);
  assert.equal(images(await saved(f.pdf)).length, 0);
});
