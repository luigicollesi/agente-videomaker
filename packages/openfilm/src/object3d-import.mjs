/**
 * Personal Object3D library import. GLB bytes are NEVER part of the public
 * source repository. Supports glTF 2.0 binary files and bounded ZIP batches.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { libraryCache } from '../studio/server/library.mjs';

export const LOCAL_OBJECT3D_PREFIX='object3d-local/';
const MAX_FILE=64*1024*1024,MAX_UPLOAD=256*1024*1024,MAX_ITEMS=64;
const SAFE_ID=/^[a-z0-9][a-z0-9-]{0,70}$/;
const names=name=>({en:name,es:name,ja:name,ko:name,'zh-CN':name});
const basenameWithoutExt=value=>basename(value).replace(/\.glb$/i,'');
const slug=value=>(value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
 .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,45)||'model');
const xml=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const modelPoster=name=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" width="480" height="270"><defs><linearGradient id="b" x2="1" y2="1"><stop stop-color="#1c2030"/><stop offset="1" stop-color="#41415a"/></linearGradient></defs><rect width="480" height="270" fill="url(#b)"/><g fill="none" stroke="#d3a2ac" stroke-width="3"><path d="M240 42l85 49v94l-85 50-85-50V91z"/><path d="M155 91l85 51 85-51M240 142v93"/></g><rect x="25" y="210" width="430" height="43" rx="8" fill="#10121b" opacity=".8"/><text x="240" y="238" text-anchor="middle" fill="white" font-family="Arial,sans-serif" font-size="20">'+xml(name.slice(0,35))+'</text></svg>';

function parseGLB(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<24||bytes.length>MAX_FILE)throw Error('GLB file size is invalid (64 MiB limit)');
 if(bytes.toString('ascii',0,4)!=='glTF'||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length)
  throw Error('Invalid glTF 2.0 binary header');
 const jsonLength=bytes.readUInt32LE(12);
 if(bytes.readUInt32LE(16)!==0x4e4f534a||jsonLength<2||jsonLength>bytes.length-20)
  throw Error('Invalid GLB JSON chunk');
 let info;
 try{info=JSON.parse(bytes.subarray(20,20+jsonLength).toString('utf8'))}
 catch{throw Error('Invalid GLB JSON document')}
 if(info?.asset?.version!=='2.0'||!Array.isArray(info.meshes)||info.meshes.length<1||info.meshes.length>5000)
  throw Error('GLB must contain glTF 2.0 meshes');
 if((info.nodes?.length??0)>20000||(info.materials?.length??0)>1000||(info.images?.length??0)>300)
  throw Error('GLB object limits exceeded');
 if((info.buffers??[]).some(b=>b.uri)||(info.images??[]).some(i=>i.uri))
  throw Error('GLB with external resource references is not supported');
 if((info.extensionsRequired??[]).some(n=>['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_texture_basisu'].includes(n)))
  throw Error('Compressed GLB requires a decoder not installed in VideoMaker');
 const materials=(info.materials??[]).map((m,i)=>typeof m.name==='string'&&m.name.trim()?m.name:'Material_'+i);
 const parts=info.meshes.map((m,i)=>typeof m.name==='string'&&m.name.trim()?m.name:'Mesh_'+i);
 const animations=(info.animations??[]).map((a,i)=>a.name||'Animation_'+i);
 return {parts,materials,animations,textureCount:(info.textures??[]).length,meshCount:parts.length,byteLength:bytes.length};
}
function crc32(buf){
 let c=-1;
 for(const byte of buf){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}
 return(c^(-1))>>>0;
}
function extractZipGLBs(buffer){
 if(buffer.length<22||buffer.length>MAX_UPLOAD)throw Error('ZIP size exceeds allowed bounds');
 let eocd=-1;
 for(let pos=buffer.length-22;pos>=Math.max(0,buffer.length-65557);pos--)
  if(buffer.readUInt32LE(pos)===0x06054b50&&pos+22+buffer.readUInt16LE(pos+20)===buffer.length){eocd=pos;break}
 if(eocd<0)throw Error('Invalid ZIP central directory');
 if(buffer.readUInt16LE(eocd+4)!==0||buffer.readUInt16LE(eocd+6)!==0)
  throw Error('Multi-disk ZIP archives are unsupported');
 const count=buffer.readUInt16LE(eocd+10),centralSize=buffer.readUInt32LE(eocd+12),centralOffset=buffer.readUInt32LE(eocd+16);
 if(count>2048||centralOffset+centralSize>eocd||centralOffset===0xffffffff||count===0xffff)throw Error('Invalid ZIP limits');
 const found=[];
 let cursor=centralOffset,total=0;
 for(let i=0;i<count;i++){
  if(cursor+46>buffer.length||buffer.readUInt32LE(cursor)!==0x02014b50)throw Error('Invalid ZIP file table');
  const flags=buffer.readUInt16LE(cursor+8),compression=buffer.readUInt16LE(cursor+10);
  const expectedCrc=buffer.readUInt32LE(cursor+16),packed=buffer.readUInt32LE(cursor+20),size=buffer.readUInt32LE(cursor+24);
  const nameLen=buffer.readUInt16LE(cursor+28),extraLen=buffer.readUInt16LE(cursor+30),commentLen=buffer.readUInt16LE(cursor+32);
  const local=buffer.readUInt32LE(cursor+42),external=buffer.readUInt32LE(cursor+38);
  const next=cursor+46+nameLen+extraLen+commentLen;
  if(next>centralOffset+centralSize||next>buffer.length)throw Error('Invalid ZIP filename');
  const filename=buffer.subarray(cursor+46,cursor+46+nameLen).toString('utf8');
  cursor=next;
  if(filename.includes('\0')||filename.includes('\\')||filename.startsWith('/')||filename.split('/').includes('..')||filename.split('/').includes('.'))
    throw Error('Unsafe ZIP entry name');
  if((external>>>16 & 0xf000)===0xa000)throw Error('Symbolic links in ZIP are unsupported');
  if(!filename.toLowerCase().endsWith('.glb'))continue;
  if(flags&1||![0,8].includes(compression)||size===0xffffffff||packed===0xffffffff||size>MAX_FILE||local+30>buffer.length)
   throw Error('Unsupported or oversized ZIP model: '+filename);
  if(buffer.readUInt32LE(local)!==0x04034b50)throw Error('Invalid ZIP local header');
  const start=local+30+buffer.readUInt16LE(local+26)+buffer.readUInt16LE(local+28);
  if(start+packed>buffer.length)throw Error('Truncated ZIP model');
  total+=size;
  if(total>MAX_UPLOAD||found.length>=MAX_ITEMS)throw Error('Too many GLB assets in ZIP');
  const compressed=buffer.subarray(start,start+packed);
  let bytes;
  try{bytes=compression===0?Buffer.from(compressed):inflateRawSync(compressed,{maxOutputLength:MAX_FILE+1});}
  catch{throw Error('Corrupted ZIP model: '+filename)}
  if(bytes.length!==size||crc32(bytes)!==expectedCrc)throw Error('Corrupted ZIP model: '+filename);
  found.push({filename,bytes});
 }
 if(!found.length)throw Error('ZIP does not contain GLB models');
 return found;
}
async function copyGLTFLoader(folder){
 const three=new URL(import.meta.resolve('three'));
 const addon=new URL(import.meta.resolve('three/addons/loaders/GLTFLoader.js'));
 const vendor=join(folder,'vendor');
 await mkdir(join(vendor,'addons','loaders'),{recursive:true});
 await mkdir(join(vendor,'addons','utils'),{recursive:true});
 await copyFile(three,join(vendor,'three.module.js'));
 await copyFile(new URL('./three.core.js',three),join(vendor,'three.core.js'));
 await copyFile(addon,join(vendor,'addons','loaders','GLTFLoader.js'));
 await copyFile(new URL('../utils/BufferGeometryUtils.js',addon),join(vendor,'addons','utils','BufferGeometryUtils.js'));
 await copyFile(new URL('../utils/SkeletonUtils.js',addon),join(vendor,'addons','utils','SkeletonUtils.js'));
}
async function buildBundle(stage,{id,name,bytes,metadata,sha}){
 const bundle=join(stage,id);
 const files=join(bundle,'files');
 await mkdir(files,{recursive:true});
 await copyFile(new URL('../examples/object3d/glb.html',import.meta.url),join(files,'index.html'));
 await copyFile(new URL('./object3d-camera.mjs',import.meta.url),join(files,'object3d-camera.mjs'));
 await copyFile(new URL('./object3d-scene.mjs',import.meta.url),join(files,'object3d-scene.mjs'));
 await copyGLTFLoader(files);
 await writeFile(join(files,'model.glb'),bytes);
 const meta={id,name,sha256:sha,format:'glb',...metadata};
 const editable=[{name:'Materials (JSON)',type:'var',var:'--object3d-material-overrides'}];
 const saved={version:2,kind:'clip',clip:{src:'index.html',time:[0,8],attrs:{
   'data-openfilm-content-type':'object3d','data-props':JSON.stringify(editable)
 }},durationMs:8000};
 await writeFile(join(bundle,'manifest.json'),JSON.stringify(meta,null,2)+'\n');
 await writeFile(join(bundle,'saved.json'),JSON.stringify(saved,null,2)+'\n');
 await writeFile(join(bundle,'poster.svg'),modelPoster(name));
}
function itemFromManifest(m){
 return {id:LOCAL_OBJECT3D_PREFIX+m.id,cat:'object3d',group:'imports',name:names(m.name),
  kind:'page',durationMs:8000,src:'index.html',poster:LOCAL_OBJECT3D_PREFIX+m.id+'/poster.svg',
  still:true,tags:['3d','glb','imported',...(m.parts??[]).slice(0,8)]};
}
/** The installed library file is separate from the checked-in library catalog. */
let cachedCatalog=null;
export function importedObject3DCatalog(cacheRoot=libraryCache()){
 const path=join(resolve(cacheRoot),'object3d-local','catalog.json');
 let mtime;
 try{mtime=statSyncLocal(path).mtimeMs}catch{
  if(cachedCatalog?.path===path&&cachedCatalog.mtime===null)return cachedCatalog.value;
  const value={version:1,groups:{object3d:[]},items:[]};
  cachedCatalog={path,mtime:null,value};return value;
 }
 if(cachedCatalog?.path===path&&cachedCatalog.mtime===mtime)return cachedCatalog.value;
 try{
  const json=JSON.parse(readFileSyncLocal(path,'utf8'));
  if(json?.version===1&&Array.isArray(json.items)){
   cachedCatalog={path,mtime,value:json};return json;
  }
 }catch{}
 const value={version:1,groups:{object3d:[]},items:[]};
 cachedCatalog={path,mtime,value};return value;
}
// Synchronous read allows the existing libraryIndex() API to stay synchronous.
import { readFileSync as readFileSyncLocal, statSync as statSyncLocal } from 'node:fs';

/**
 * Install a ZIP or single GLB into the user's private library cache. Idempotent
 * for identical bytes, never deletes/overwrites existing source model data.
 */
export async function installObject3DArchive(input,{cacheRoot=libraryCache(),filename}={}){
 if(!Buffer.isBuffer(input))input=Buffer.from(input);
 if(input.length<20||input.length>MAX_UPLOAD)throw Error('3D import exceeds upload size limit');
 const isZip=input.toString('ascii',0,4)==='PK\x03\x04';
 const models=isZip?extractZipGLBs(input):[{filename:filename||'model.glb',bytes:input}];
 if(!models.length||models.length>MAX_ITEMS)throw Error('No acceptable 3D models');
 const prepared=[];
 for(const {filename:name,bytes} of models){
  const info=parseGLB(bytes),sha=createHash('sha256').update(bytes).digest('hex');
  const rawName=basenameWithoutExt(name);
  const friendly=/^[a-z]{6,}[0-9]+$/i.test(rawName)&&info.parts.length===1?info.parts[0]:rawName;
  const display=friendly.replace(/[_-]+/g,' ').trim().slice(0,90)||'3D Model';
  const id=slug(display)+'-'+sha.slice(0,10);
  if(!SAFE_ID.test(id))throw Error('Invalid model identifier');
  prepared.push({id,name:display,bytes,metadata:info,sha});
 }
 const unique=[...new Map(prepared.map(m=>[m.id,m])).values()];
 const root=join(resolve(cacheRoot),'object3d-local');
 await mkdir(root,{recursive:true});
 const staging=await mkdtemp(join(root,'.staging-'));
 const created=[],skipped=[];
 try{
  for(const model of unique){
   const target=join(root,model.id);
   const existing=await stat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e});
   if(existing){
    const known=JSON.parse(await readFile(join(target,'manifest.json'),'utf8').catch(()=>'null'));
    if(known?.sha256!==model.sha)throw Error('Existing imported 3D model differs: '+model.id);
    skipped.push(model.id);
    continue;
   }
   await buildBundle(staging,model);
  }
  for(const model of unique){
   if(skipped.includes(model.id))continue;
   const dest=join(root,model.id);
   await rename(join(staging,model.id),dest);
   created.push(model.id);
  }
  const manifests=[];
  for(const name of (await readdir(root)).sort()){
   if(!SAFE_ID.test(name))continue;
   try{
    const m=JSON.parse(await readFile(join(root,name,'manifest.json'),'utf8'));
    if(m?.id!==name||typeof m.name!=='string'||!(await stat(join(root,name,'saved.json'))).isFile())continue;
    manifests.push(m);
   }catch{}
  }
  const catalog={version:1,groups:{object3d:[{id:'imports',name:names('Imported Models')}]},items:manifests.map(itemFromManifest)};
  const tmp=join(staging,'catalog.json');
  await writeFile(tmp,JSON.stringify(catalog,null,2)+'\n');
  await rename(tmp,join(root,'catalog.json'));
  return {installed:created.length,skipped:skipped.length,total:unique.length,
   models:unique.map(m=>({id:LOCAL_OBJECT3D_PREFIX+m.id,name:m.name,
     meshes:m.metadata.meshCount,materials:m.metadata.materials,animations:m.metadata.animations,
     bytes:m.bytes.length,installed:created.includes(m.id)}))};
 }finally{await rm(staging,{recursive:true,force:true})}
}
export async function installObject3DFile(path,options={}){
 const bytes=await readFile(path);
 return installObject3DArchive(bytes,{...options,filename:basename(path)});
}
export function isLocalObject3DFile(rel){return typeof rel==='string'&&rel.startsWith(LOCAL_OBJECT3D_PREFIX);}
