// This build exposes no renderer selector: the frame uses PDF.js explicitly.
export function renderPage() { throw new Error('This PDF panel only includes PDF.js'); }
export function closeDocument() {}
