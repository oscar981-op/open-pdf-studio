// Hosted builds cannot safely rewrite these compressed pixels without a decoder.
function unsupported() {
  return Object.assign(new Error('REDACTION_UNSUPPORTED_IMAGE: compressed image redaction requires the desktop application'), {
    code: 'REDACTION_UNSUPPORTED_IMAGE',
    detail: 'DCT, JPX, JBIG2 and CCITT pixel redaction requires the desktop image decoder.',
  });
}
export async function decodeCompressedImage() { throw unsupported(); }
export async function encodeJpeg() { throw unsupported(); }
