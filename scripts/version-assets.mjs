// One version identifies the HTML, module graph, and offline shell for a release.
import {createHash} from 'node:crypto';
import {readFile, writeFile, readdir} from 'node:fs/promises';
const qrSource = await readFile(new URL(import.meta.resolve('qrcode-generator')), 'utf8');
const notices = await readFile('THIRD_PARTY_NOTICES.md', 'utf8');
await writeFile('web/qrcode.js', '/*\n' + notices + '\n*/\n' + qrSource);
const decoder = new URL(import.meta.resolve('jsqr'));
const decoderLicense = await readFile(new URL('../LICENSE', decoder), 'utf8');
const decoderSource = await readFile(decoder, 'utf8');
await writeFile('web/qr-decoder.js', '/*\n' + decoderLicense + '\n*/\nconst module = {exports: {}};\nconst exports = module.exports;\n' + decoderSource + '\nexport default module.exports;\n');
// Hash the actual shell, normalizing generated references to avoid self-dependency.
const hash = createHash('sha256');
for (const name of (await readdir('web')).sort()) {
 if(name==='version.json')continue;
 const bytes=await readFile('web/'+name);
 const content=/\.(html|js)$/.test(name) ? bytes.toString()
  .replace(/(\?v=|<meta name="app-version" content="|const VERSION=')[a-zA-Z0-9.-]+/g,'$1@BUILD@') : bytes;
 hash.update(name+'\0').update(content).update('\0');
}
const version='build-'+hash.digest('hex').slice(0,12);
await writeFile('web/version.json',JSON.stringify({version})+'\n');
for(const name of ['index.html','update.html']){
 let text=await readFile('web/'+name,'utf8');
 text=text.replace(/(<meta name="app-version" content=")[^"]*(")/,`$1${version}$2`);
 text=text.replace(/(\/(?:app|recover)\.js|\/style\.css)(?:\?v=[a-zA-Z0-9.-]+)?(?=")/g,`$1?v=${version}`);
 await writeFile('web/'+name,text);
}
for(const name of ['app.js','recover.js']){
 const text=(await readFile('web/'+name,'utf8')).replace(/(\.\/qr-decoder\.js)\?v=[a-zA-Z0-9.-]+/g, `$1?v=${version}`).replace(/(from '\.\/(?:model|schema|updates|qrcode)\.js)(?:\?v=[a-zA-Z0-9.-]+)?(')/g,`$1?v=${version}$2`);
 await writeFile('web/'+name,text);
}
const sw=(await readFile('web/sw.js','utf8')).replace(/const VERSION='[^']*';/,`const VERSION='${version}';`);
await writeFile('web/sw.js',sw);
