const fs = require('fs');
const files = ['src/engine/shaders.ts', 'src/engine/renderer.ts'];
let blocks = 0;
let bad = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const re = /`([\s\S]*?)`/g;
  let m;
  while ((m = re.exec(src))) {
    const b = m[1];
    if (!b.includes('fn ')) continue;
    blocks++;
    for (const [o, c] of [['{', '}'], ['(', ')'], ['[', ']']]) {
      const no = (b.match(new RegExp('\\' + o, 'g')) || []).length;
      const nc = (b.match(new RegExp('\\' + c, 'g')) || []).length;
      if (no !== nc) {
        console.log(`UNBALANCED ${f} ${o}${c}: ${no} vs ${nc}`);
        bad++;
      }
    }
  }
}
console.log(`wgsl blocks: ${blocks}, unbalanced: ${bad}`);
process.exit(bad ? 1 : 0);
