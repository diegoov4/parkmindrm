// Empaqueta public/ en src/files.gen.js para que el Worker sirva la web él mismo.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../public/', import.meta.url);
const files = {};
for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!f.isFile()) continue;
  const data = readFileSync(`${f.parentPath}/${f.name}`);
  const path = `${f.parentPath}/${f.name}`.slice(root.pathname.length).replace(/^\/*/, '/');
  files[path] = { etag: `"${createHash('sha256').update(data).digest('hex').slice(0, 16)}"`, base64: data.toString('base64') };
}
writeFileSync(new URL('../src/files.gen.js', import.meta.url), `export default ${JSON.stringify(files)};\n`);
