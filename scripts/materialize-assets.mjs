import {mkdirSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
mkdirSync('assets',{recursive:true});
for(const name of readdirSync('assets-src')) if(name.endsWith('.png.b64')) writeFileSync(`assets/${name.slice(0,-4)}`,Buffer.from(readFileSync(`assets-src/${name}`,'utf8'),'base64'));
