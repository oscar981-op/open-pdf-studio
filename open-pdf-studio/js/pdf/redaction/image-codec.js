// Desktop codec adapter; the hosted build substitutes image-codec.web.js.
import { decodePDFRawStream } from 'pdf-lib';
import { N, PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, resolve, applyPredictor } from './pdf-values.js';
const unsupported = (detail) => Object.assign(new Error('REDACTION_UNSUPPORTED_IMAGE'), { code: 'REDACTION_UNSUPPORTED_IMAGE', detail });
function streamBytesOf(stream) {
  if (stream instanceof PDFRawStream) return applyPredictor(decodePDFRawStream(stream).decode(), stream.dict.get(N('DecodeParms')), stream.dict.context);
  return stream.getUnencodedContents();
}
let _mupdf = null;
async function mupdfModule() {
  if (!_mupdf) _mupdf = import('mupdf');
  return _mupdf;
}

export async function decodeCompressedImage(context, stream, W, H, bpc, nComp, filters) {
  const last = filters[filters.length - 1];
  let mupdf;
  try { mupdf = await mupdfModule(); } catch (e) { throw unsupported(`${last} needs the MuPDF decoder (${e?.message || e})`); }
  const doc = new mupdf.PDFDocument();
  try {
    const d = doc.newDictionary();
    const arr = doc.newArray();
    for (const f of filters) arr.push(doc.newName(f));
    d.put('Filter', arr);
    d.put('Width', W); d.put('Height', H);
    d.put('BitsPerComponent', bpc || 8);
    d.put('ColorSpace', doc.newName(nComp === 4 ? 'DeviceCMYK' : nComp === 3 ? 'DeviceRGB' : 'DeviceGray'));
    const parms = resolve(context, stream.dict.get(N('DecodeParms')));
    const parmObj = (p) => {
      p = resolve(context, p);
      if (!(p instanceof PDFDict)) return doc.newNull();
      const o = doc.newDictionary();
      for (const [k, v0] of p.entries()) {
        const v = resolve(context, v0);
        const key = k.decodeText();
        if (typeof v?.asNumber === 'function') o.put(key, v.asNumber());
        else if (typeof v?.asBoolean === 'function') o.put(key, v.asBoolean());
        else if (v instanceof PDFName) o.put(key, doc.newName(v.decodeText()));
        else if (v instanceof PDFStream && key === 'JBIG2Globals') o.put(key, doc.addStream(streamBytesOf(v), doc.newDictionary()));
      }
      return o;
    };
    if (parms instanceof PDFArray) { const pa = doc.newArray(); for (const p of parms.asArray()) pa.push(parmObj(p)); d.put('DecodeParms', pa); }
    else if (parms instanceof PDFDict) { const pa = doc.newArray(); for (let i = 0; i < filters.length - 1; i++) pa.push(doc.newNull()); pa.push(parmObj(parms)); d.put('DecodeParms', filters.length === 1 ? parmObj(parms) : pa); }
    const obj = doc.addRawStream(stream.contents, d);
    if (last === 'JPXDecode') {
      const pix = doc.loadImage(obj).toPixmap();
      const n = pix.getNumberOfComponents();
      const alpha = pix.getAlpha();
      const stride = n + (alpha ? 1 : 0);
      const px = pix.getPixels();
      const data = new Uint8Array(W * H * n);
      for (let p = 0, q = 0; p < W * H; p++) for (let k = 0; k < n; k++) data[q++] = px[p * stride + k];
      return { data, bpc: 8, nComp: n, jpx: true };
    }
    const data = obj.readStream().asUint8Array().slice();
    return { data, bpc: last === 'DCTDecode' ? 8 : bpc, jpeg: last === 'DCTDecode' };
  } finally {
    try { doc.destroy(); } catch { /* ignore */ }
  }
}

export async function encodeJpeg(data, W, H, nComp) {
  const mupdf = await mupdfModule();
  const cs = nComp === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const pix = new mupdf.Pixmap(cs, [0, 0, W, H], false);
  try {
    pix.getPixels().set(data.subarray(0, W * H * nComp));
    return pix.asJPEG(95).slice();
  } finally { try { pix.destroy(); } catch { /* ignore */ } }
}
