import {build} from 'esbuild';
import fs from 'fs';
const r = await build({entryPoints: ['page/render.js'], bundle: true, minify: true, format: 'iife', write: false, target: 'es2019'});
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
fs.mkdirSync('docs', {recursive: true});
fs.writeFileSync('docs/labels.html', fs.readFileSync('page/labels.template.html', 'utf8').replace('/*BUNDLE*/', () => js));
fs.writeFileSync('docs/.nojekyll', '');
console.log('docs/labels.html', fs.statSync('docs/labels.html').size, 'bytes');
