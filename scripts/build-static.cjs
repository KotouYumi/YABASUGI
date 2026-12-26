const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'..'),out=path.join(root,'dist');fs.rmSync(out,{recursive:true,force:true});fs.mkdirSync(out,{recursive:true});
for(const file of ['index.html','firebase-config.js','yabasugi-audio.js','brand.png','bingo-illustration.jpeg'])fs.copyFileSync(path.join(root,file),path.join(out,file));
// Explicit allowlist, not the entire repository. Never publish old JSON exports, env files or service credentials.
for(const folder of ['audio','quiz']){const dir=path.join(root,folder);if(!fs.existsSync(dir))throw Error('Missing existing folder: '+folder);function visit(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const full=path.join(p,e.name);if(e.isDirectory())visit(full);else if(e.isFile()&&/\.(?:html|js|css|mp3|wav|png|jpe?g|webp|gif)$/i.test(e.name)&&!e.name.startsWith('.')){const dest=path.join(out,path.relative(root,full));fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(full,dest)}}}visit(dir)}
console.log('YABASUGI static allowlist built');
