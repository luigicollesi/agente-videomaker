import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve,sep,extname} from 'node:path';
import {chromium} from 'playwright-core';
import {installObject3DArchive} from './object3d-import.mjs';
function triangle(){
 const bin=Buffer.alloc(44);
 [[-1,-1,0],[1,-1,0],[0,1,0]].flat().forEach((v,i)=>bin.writeFloatLE(v,i*4));
 [0,1,2].forEach((v,i)=>bin.writeUInt16LE(v,36+i*2));
 const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,nodes:[{mesh:0}],
  meshes:[{name:'TestTriangle',primitives:[{attributes:{POSITION:0},indices:1,material:0}]}],
  materials:[{name:'TestMaterial',doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[.8,.1,.2,1],metallicFactor:0,roughnessFactor:.8}}],
  buffers:[{byteLength:bin.length}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:6}],
  accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]},
   {bufferView:1,componentType:5123,count:3,type:'SCALAR'}]};
 let json=Buffer.from(JSON.stringify(doc));
 json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);
 const h=Buffer.alloc(20),b=Buffer.alloc(8);
 h.write('glTF');h.writeUInt32LE(2,4);h.writeUInt32LE(28+json.length+bin.length,8);
 h.writeUInt32LE(json.length,12);h.writeUInt32LE(0x4e4f534a,16);
 b.writeUInt32LE(bin.length);b.writeUInt32LE(0x004e4942,4);
 return Buffer.concat([h,json,b,bin]);
}
test('installed private GLB loads, renders, hit-tests, seeks and recolors in Chromium',{timeout:120000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'videomaker-import-visual-'));
 let server,browser;
 try{
  const receipt=await installObject3DArchive(triangle(),{cacheRoot:root,filename:'triangle.glb'});
  assert.equal(receipt.installed,1);
  const id=receipt.models[0].id;
  server=createServer(async(req,res)=>{
   try{
    const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    const at=resolve(root,'.'+name);
    if(at!==root&&!at.startsWith(root+sep)){res.writeHead(403).end();return}
    const body=await readFile(at);
    res.writeHead(200,{'content-type':{'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.glb':'model/gltf-binary'}[extname(at)]??'application/octet-stream'});
    res.end(body);
   }catch{res.writeHead(404).end()}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
  browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-webgl','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:960,height:540}});
  const errors=[];
  page.on('pageerror',e=>errors.push('page: '+e.message));
  page.on('requestfailed',r=>errors.push('resource: '+r.url()));
  await page.goto('http://127.0.0.1:'+server.address().port+'/'+id+'/files/index.html');
  await page.waitForFunction(()=>Boolean(window.film&&window.__object3dComponent),null,{timeout:25000});
  const actual=await page.evaluate(async()=>{
   const c=window.__object3dComponent;
   const mesh=c.scene.children.flatMap(x=>x.children??[]).flatMap(x=>x.children??[]).find(x=>x.isMesh);
   const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2');
   const pixel=async t=>{
    await window.film.frame(t);
    const p=new Uint8Array(4);
    gl.readPixels(Math.floor(gl.drawingBufferWidth/2),Math.floor(gl.drawingBufferHeight/2),1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);
    return [...p];
   };
   const before=await pixel(2),seek=await pixel(5),again=await pixel(2);
   document.documentElement.style.setProperty('--object3d-material-overrides','{"TestMaterial":{"color":"#00ff00"}}');
   const changed=await pixel(2);
   const end=await pixel(8);
   return {meshCount:c.meshCount,animations:c.animationCount,kind:c.kind,
      hit:c.hitTest(.5,.5),miss:c.hitTest(0,0),
      materialName:mesh?.material?.name,before,seek,again,changed,end};
  });
  assert.equal(actual.kind,'glb');
  assert.equal(actual.meshCount,1);
  assert.equal(actual.animations,0);
  assert.equal(actual.hit,true);
  assert.equal(actual.miss,false);
  assert.equal(actual.materialName,'TestMaterial');
  assert.ok(actual.before[3]>10,'3D pixel opaque');
  assert.deepEqual(actual.before,actual.again,'arbitrary reverse seek determinism');
  assert.ok(actual.before[0]>actual.before[1],'original material preserved');
  assert.ok(actual.changed[1]>actual.changed[0],'material override changes GLB surface color');
  assert.equal(actual.end[3],0,'clip end transparent');
  assert.deepEqual(errors,[]);
 }finally{
  await browser?.close();
  if(server)await new Promise(ok=>server.close(()=>ok(null)));
  await rm(root,{recursive:true,force:true});
 }
});
