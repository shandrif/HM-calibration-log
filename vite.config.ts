import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
/** Served path of the on-device label reader (Tesseract); versioned so the offline cache never mixes versions. */
export const OCR_DIR = 'ocr/5.1.1';

/** Copy the label reader's worker, engine and English model into the build, so it loads from this site (no CDN). */
function ocrFiles(): Plugin {
  let outDir = 'dist';
  return {
    name: 'ocr-files',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const out = join(outDir, OCR_DIR);
      mkdirSync(out, { recursive: true });
      const tjs = dirname(require.resolve('tesseract.js/package.json'));
      const core = dirname(require.resolve('tesseract.js-core/package.json'));
      const eng = dirname(require.resolve('@tesseract.js-data/eng/package.json'));
      copyFileSync(join(tjs, 'dist/worker.min.js'), join(out, 'worker.min.js'));
      for (const f of ['tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js']) copyFileSync(join(core, f), join(out, f));
      copyFileSync(join(eng, '4.0.0_best_int/eng.traineddata.gz'), join(out, 'eng.traineddata.gz'));
    },
  };
}

export default defineConfig({
  plugins: [react(), ocrFiles()],
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
});
