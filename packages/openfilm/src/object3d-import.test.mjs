import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {installObject3DArchive,installObject3DFile,importedObject3DCatalog} from './object3d-import.mjs';

function glb(){
 const floats=Buffer.alloc(36),tri=Buffer.alloc(6);
 [[-1,-1,0],[1,-1,0],[0,1,0]].flat().forEach((v,i)=>floats.writeFloatLE(v,i*4));
 [0,1,2].forEach((v,i)=>tri.writeUInt16LE(v,i*2));
 const bin=Buffer.concat([floats,tri,Buffer.alloc(2)]);
 const json={
  asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,nodes:[{mesh:0}],
  meshes:[{name:'Private_Mesh',primitives:[{attributes:{POSITION:0},indices:1,material:0}]}],
  materials:[{name:'Custom_Material',pbrMetallicRoughness:{baseColorFactor:[.8,.1,.2,1],metallicFactor:0,roughnessFactor:.8}}],
  buffers:[{byteLength:bin.length}],
  bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962},{buffer:0,byteOffset:36,byteLength:6,target:34963}],
  accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]},
    {bufferView:1,componentType:5123,count:3,type:'SCALAR'}]
 };
 let text=Buffer.from(JSON.stringify(json));text=Buffer.concat([text,Buffer.alloc((4-text.length%4)%4,32)]);
 const header=Buffer.alloc(12),jHead=Buffer.alloc(8),bHead=Buffer.alloc(8);
 header.write('glTF',0);header.writeUInt32LE(2,4);header.writeUInt32LE(12+8+text.length+8+bin.length,8);
 jHead.writeUInt32LE(text.length,0);jHead.writeUInt32LE(0x4e4f534a,4);
 bHead.writeUInt32LE(bin.length,0);bHead.writeUInt32LE(0x004e4942,4);
 return Buffer.concat([header,jHead,text,bHead,bin]);
}
function crc32(buf){let c=-1;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return(c^(-1))>>>0}
function zip(entries){
 const locals=[],central=[];
 let offset=0;
 for(const [name,bytes] of entries){
  const n=Buffer.from(name,'utf8'),packed=deflateRawSync(bytes),crc=crc32(bytes);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,6);
  local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(packed.length,18);
  local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(n.length,26);
  locals.push(local,n,packed);
  const item=Buffer.alloc(46);
  item.writeUInt32LE(0x02014b50,0);item.writeUInt16LE(20,4);item.writeUInt16LE(20,6);
  item.writeUInt16LE(8,8);item.writeUInt16LE(8,10);item.writeUInt32LE(crc,16);
  item.writeUInt32LE(packed.length,20);item.writeUInt32LE(bytes.length,24);
  item.writeUInt16LE(n.length,28);item.writeUInt32LE(offset,42);
  central.push(item,n);
  offset+=local.length+n.length+packed.length;
 }
 const dir=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,dir,end]);
}
test('private ZIP importer installs semantic GLB bundles without altering source library',async()=>{
 const root=await mkdtemp(join(tmpdir(),'object3d-private-import-'));
 try{
  const content=glb();
  const receipt=await installObject3DArchive(zip([['models/triangle.glb',content],['models/two.glb',content]]),{cacheRoot:root});
  assert.equal(receipt.installed,2);
  assert.equal(receipt.total,2);
  const catalog=importedObject3DCatalog(root);
  assert.equal(catalog.items.length,2);
  assert.ok(catalog.items.every(x=>x.cat==='object3d'&&x.kind==='page'&&x.id.startsWith('object3d-local/')));
  for(const item of catalog.items){
   const folder=join(root,item.id);
   const manifest=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'));
   assert.deepEqual(manifest.parts,['Private_Mesh']);
   assert.deepEqual(manifest.materials,['Custom_Material']);
   assert.ok((await stat(join(folder,'files','model.glb'))).size===content.length);
   assert.ok((await stat(join(folder,'files','vendor','addons','loaders','GLTFLoader.js'))).size>10000);
   assert.ok((await stat(join(folder,'files','vendor','addons','utils','SkeletonUtils.js'))).size>1000);
   const about=JSON.parse(await readFile(join(folder,'saved.json'),'utf8'));
   assert.equal(about.kind,'clip');
   assert.equal(about.clip.attrs['data-openfilm-content-type'],'object3d');
  }
  const second=await installObject3DArchive(zip([['models/triangle.glb',content],['models/two.glb',content]]),{cacheRoot:root});
  assert.equal(second.installed,0);
  assert.equal(second.skipped,2);
  assert.equal(importedObject3DCatalog(root).items.length,2);
 }finally{await rm(root,{recursive:true,force:true})}
});
test('private importer rejects invalid GLBs, zip traversal and invalid CRC without losing existing catalog',async()=>{
 const root=await mkdtemp(join(tmpdir(),'object3d-invalid-import-'));
 try{
  await assert.rejects(()=>installObject3DArchive(Buffer.from('not a GLB'),{cacheRoot:root}),/GLB|size/);
  await assert.rejects(()=>installObject3DArchive(zip([['../escape.glb',glb()]]),{cacheRoot:root}),/Unsafe ZIP/);
  const corrupted=zip([['one.glb',glb()]]);
  const invalid=Buffer.from(corrupted);
  invalid[70]^=1;
  await assert.rejects(()=>installObject3DArchive(invalid,{cacheRoot:root}),/Corrupted ZIP|Invalid/);
  assert.deepEqual(importedObject3DCatalog(root).items,[]);
 }finally{await rm(root,{recursive:true,force:true})}
});
test('single-GLB CLI input and zip entry names are normalized into safe stable IDs',async()=>{
 const root=await mkdtemp(join(tmpdir(),'object3d-cli-import-'));
 try{
  const original=join(root,'coração-realista.glb');
  await writeFile(original,glb());
  const receipt=await installObject3DFile(original,{cacheRoot:root});
  assert.equal(receipt.installed,1);
  assert.match(receipt.models[0].id,/^object3d-local\/coracao-realista-[a-f0-9]{10}$/);
  assert.equal(importedObject3DCatalog(root).items[0].name.en,'coração realista');
 }finally{await rm(root,{recursive:true,force:true})}
});
