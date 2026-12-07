// Zelfstandig PDF-paneel: alleen de iframe-entry en de voorbeeldgastheer.
// De bestaande web-unit behoudt zijn optionele MuPDF-keuze.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import webUnit from './vite.web-unit.config.js';

export default defineConfig({
  ...webUnit,
  plugins: [...webUnit.plugins, {
    name: 'pdf-panel-dependency-boundary',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue;
        for (const id of Object.keys(item.modules)) {
          if (/node_modules[\\/](?:mupdf|@tauri-apps|@crabnebula)[\\/]/.test(id)) {
            this.error('Desktop/optional renderer dependency in PDF panel: ' + id);
          }
        }
      }
    },
  }],
  resolve: {
    alias: [{ find: /(?:.*\/)?mupdf-renderer\.js$/, replacement: resolve(import.meta.dirname, 'web-unit/frame/pdfjs-only.js') }],
  },
  build: {
    ...webUnit.build,
    outDir: resolve(import.meta.dirname, 'dist-panel'),
    rollupOptions: {
      ...webUnit.build.rollupOptions,
      input: {
        'panel-client': resolve(import.meta.dirname, 'web-unit/src/panel-client.js'),
        frame: resolve(import.meta.dirname, 'web-unit/frame/index.html'),
        panel: resolve(import.meta.dirname, 'web-unit/panel/index.html'),
      },
    },
  },
});
