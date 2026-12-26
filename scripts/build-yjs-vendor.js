// Builds the local Yjs browser bundle used by collaborative docs (no CDN).
// Usage: npm run vendor:yjs  (or node scripts/build-yjs-vendor.js)
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const outfile = path.join(ROOT, 'public', 'vendor', 'yjs.bundle.js');

esbuild.build({
  stdin: {
    contents: [
      "import * as Y from 'yjs';",
      "import * as syncProtocol from 'y-protocols/sync';",
      "import * as awarenessProtocol from 'y-protocols/awareness';",
      "import * as encoding from 'lib0/encoding';",
      "import * as decoding from 'lib0/decoding';",
      "export { Y, syncProtocol, awarenessProtocol, encoding, decoding };",
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'js',
  },
  bundle: true,
  format: 'iife',
  globalName: 'VXYjs',
  minify: true,
  target: ['es2020'],
  legalComments: 'inline',
  banner: { js: '/* Yjs (MIT), y-protocols (MIT), lib0 (MIT) — locally bundled vendor build. */' },
  outfile,
}).then(() => {
  console.log('built ' + path.relative(ROOT, outfile));
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
