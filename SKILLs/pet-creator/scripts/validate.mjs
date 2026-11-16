#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { decodeGeneratedPng } from './png.mjs';

const COUNTS = [6,8,8,4,5,8,6,6,6,8,8];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function assert(value,message){if(!value)throw new Error(message)}
function main(){
  if(process.argv.length!==3)throw new Error('Usage: node validate.mjs <generated-pet-directory>');
  const dir=path.resolve(process.argv[2]),png=readFileSync(path.join(dir,'spritesheet.png'));
  const atlas=decodeGeneratedPng(png),manifest=JSON.parse(readFileSync(path.join(dir,'pet.json'),'utf8'));
  assert(manifest.spriteVersionNumber===2,'spriteVersionNumber must be 2');
  assert(manifest.spritesheetPath==='spritesheet.png','Unexpected spritesheetPath');
  assert(typeof manifest.id==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(manifest.id),'Invalid pet id');
  assert(typeof manifest.displayName==='string'&&manifest.displayName.trim(),'Missing displayName');
  assert(typeof manifest.description==='string'&&manifest.description.trim(),'Missing description');
  const rowHashes=[],directionHashes=[];
  let used=0,unused=0;
  for(let row=0;row<11;row++){
    const hashes=[];
    for(let col=0;col<8;col++){
      const cell=Buffer.alloc(192*208*4);let opaque=0,edge=false;
      for(let y=0;y<208;y++){
        const start=((row*208+y)*atlas.width+col*192)*4;
        atlas.rgba.copy(cell,y*192*4,start,start+192*4);
      }
      for(let y=0;y<208;y++)for(let x=0;x<192;x++){
        const p=(y*192+x)*4,a=cell[p+3];
        if(a){opaque++;if(x===0||y===0||x===191||y===207)edge=true;}
        else assert(!(cell[p]||cell[p+1]||cell[p+2]),`Hidden RGB at row ${row}, column ${col}`);
      }
      if(col>=COUNTS[row]){assert(opaque===0,`Unused cell is not transparent: ${row}/${col}`);unused++;continue}
      assert(opaque>100,`Missing or near-empty frame: ${row}/${col}`);
      assert(!edge,`Sprite touches cell edge: ${row}/${col}`);
      const digest=hash(cell);hashes.push(digest);if(row>=9)directionHashes.push(digest);used++;
    }
    if(row<9)assert(new Set(hashes).size>=2,`Animation row ${row} is static`);
    rowHashes.push(new Set(hashes).size);
  }
  assert(new Set(directionHashes).size===16,'Look poses must contain 16 distinct rendered directions');
  const html=readFileSync(path.join(dir,'pet.html'),'utf8');
  const match=/const PET = ([^\n]+);\r?\nconst STATES/.exec(html);
  assert(match,'Missing viewer payload');
  const data=JSON.parse(match[1]);
  assert(data.src==='data:image/png;base64,'+png.toString('base64'),'Embedded PNG differs from spritesheet.png');
  assert(JSON.stringify(data.manifest)===JSON.stringify(manifest),'Viewer manifest differs from pet.json');
  assert(data.name===manifest.displayName&&data.id===manifest.id,'Viewer identity mismatch');
  const structure=html.replace(match[1],'null');
  assert(!structure.includes('__PET_PAYLOAD__'),'Unresolved template placeholder');
  assert(!/<script\b[^>]*\bsrc\s*=/i.test(structure),'External script tag');
  assert(!/<link\b/i.test(structure),'External link resource');
  assert(!/\b(?:src|href)\s*=\s*["'](?!data:|blob:|#)/i.test(structure),'External resource attribute');
  assert(!/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/.test(structure),'Network-capable call found in viewer');
  assert(/connect-src 'none'/.test(structure),'Missing offline CSP');
  assert(!/<\/script/i.test(match[1]),'Unsafe script terminator in serialized data');
  console.log(JSON.stringify({ok:true,directory:dir,dimensions:[atlas.width,atlas.height],usedFrames:used,emptyFrames:unused,uniqueFramesPerRow:rowHashes,uniqueLookDirections:new Set(directionHashes).size,pngSha256:hash(png),embeddedImageMatches:true,offlineViewer:true},null,2));
}
try{main()}catch(error){console.error('Offline Pet validation: '+error.message);process.exitCode=1}
