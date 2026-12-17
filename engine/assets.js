/* Fısıltı Konağı 2.0 · merkezi asset yöneticisi
   - GLB / glTF modeller (GLTFLoader), DRACO ve Meshopt sıkıştırılmış geometri, KTX2 (Basis) dokular
   - Önbellek: aynı dosya bir kez indirilir; aynı model her kullanımda kopyalanır (iskeletli modeller SkeletonUtils ile)
   - Ölçek ve konum: model yere oturtulur, ortalanır, istenen boya ölçeklenir
   - Hata yönetimi: yüklenemeyen dosya null döner, hata bir kez kaydedilir; motor o anda kendi geometrik modeline düşer
   - .glb sunmayan barındırma (Claude artifact) için: x.glb bulunamazsa x.glb.js içindeki base64 kopyası denenir
   Dosya düzeni ve isimler: ASSET-GUIDE.md */
import * as THREE from 'three';
import {GLTFLoader} from './vendor/addons/GLTFLoader.js';
import {DRACOLoader} from './vendor/addons/DRACOLoader.js';
import {KTX2Loader} from './vendor/addons/KTX2Loader.js';
import {MeshoptDecoder} from './vendor/libs/meshopt_decoder.module.js';
import {clone as skClone} from './vendor/addons/SkeletonUtils.js';

const HERE=new URL('./',import.meta.url),ROOT=new URL('../',import.meta.url);
const abs=p=>new URL(p,ROOT).href;
// dosya bir JS modülü olarak da paketlenmiş olabilir (export default '<base64>').
// Büyük dosyalar parçalı paketlenir: x.glb.js yalnız {size, parts:['x.glb.0.js',...]} verir, her parça kendi base64'ünü.
// Parçalar sırayla çözülür; telefonda tek seferde dev bir metin bellekte tutulmaz.
const b64into=(s,u,o)=>{const t=atob(s);for(let i=0;i<t.length;i++)u[o+i]=t.charCodeAt(i);return t.length;};
async function bytesOf(url){
 try{const r=await fetch(url);if(r.ok){const ct=(r.headers.get('content-type')||'').toLowerCase();if(!ct.includes('text/html'))return await r.arrayBuffer();}}catch(e){}
 try{const mod=await import(url+'.js');
  if(mod.parts){const u=new Uint8Array(mod.size);let o=0;for(const p of mod.parts){const m=await import(new URL(p,url).href);o+=b64into(m.default,u,o);}
   if(o!==mod.size)throw new Error('parça boyu tutmuyor');return u.buffer;}
  const s=mod.default,u=new Uint8Array(Math.floor(s.length*3/4)-(s.endsWith('==')?2:s.endsWith('=')?1:0));b64into(s,u,0);return u.buffer;}catch(e){}
 return null;
}

export class Assets{
 constructor(renderer,opts){
  opts=opts||{};this.R=renderer;this.aniso=opts.aniso||8;this.maxTex=opts.maxTex||2048;
  this.files=new Map();     // url → Promise<gltf|null>
  this.textures=new Map();  // url+opts → Promise<Texture|null>
  this.errors=[];this.loaded=[];this.manifest=null;
  // çözücü dosyalarının adresleri bu yöneticiden geçer: .wasm sunmayan barındırmada base64 kopyası (x.wasm.js) Blob adresine çevrilir
  this.urlMap={};this.manager=new THREE.LoadingManager();this.manager.setURLModifier(u=>this.urlMap[u]||u);
  // DRACO: wasm varsa wasm, yoksa saf JS çözücü. Çözücüler yalnız DRACO'lu bir dosya gelince indirilir.
  this.dracoPath=new URL('vendor/libs/draco/',HERE).href;this.basisPath=new URL('vendor/libs/basis/',HERE).href;
  this.draco=new DRACOLoader(this.manager).setDecoderPath(this.dracoPath);
  this.draco.setDecoderConfig({type:typeof WebAssembly==='object'?'wasm':'js'});
  // KTX2/Basis: GPU'nun desteklediği sıkıştırılmış biçime (BC7/ASTC/ETC2/S3TC) çevrilir
  this.ktx2=new KTX2Loader(this.manager).setTranscoderPath(this.basisPath);
  try{this.ktx2.detectSupport(renderer);}catch(e){this.ktx2=null;}
  this.gltf=new GLTFLoader().setDRACOLoader(this.draco).setMeshoptDecoder(MeshoptDecoder);
  if(this.ktx2)this.gltf.setKTX2Loader(this.ktx2);
  this.texLoader=new THREE.TextureLoader();
 }
 _err(what,url,e){const msg=(e&&e.message)||String(e||'bulunamadı');this.errors.push({what,url,msg});console.warn('[asset] '+what+' yüklenemedi:',url,msg);}

 /* manifest: assets/manifest.json. Yoksa ya da bozuksa boş kabul edilir (oyun yerleşik modellerle çalışır). */
 async loadManifest(path){
  path=path||'assets/manifest.json';
  try{const r=await fetch(abs(path),{cache:'no-cache'});if(!r.ok)throw new Error('HTTP '+r.status);this.manifest=await r.json();}
  catch(e){this._err('manifest',path,e);this.manifest={};}
  await this._decoders();
  return this.manifest;
 }
 // .wasm erişilebilir mi? Değilse base64 kopyası (aynı ad + .js) Blob adresine bağlanır; o da yoksa DRACO saf JS'e geçer
 async _decoders(){
  // yalnız başlıklar okunur, gövde indirilmez (bazı sunucular HEAD isteğini desteklemiyor)
  const probe=async u=>{try{const ac=new AbortController();const r=await fetch(u,{signal:ac.signal});const ct=(r.headers.get('content-type')||'').toLowerCase();const ok=r.ok&&!ct.includes('text/html');ac.abort();return ok;}catch(e){return false;}};
  const wrap=async u=>{try{const m=await import(u+'.js');const s=atob(m.default),b=new Uint8Array(s.length);for(let i=0;i<s.length;i++)b[i]=s.charCodeAt(i);this.urlMap[u]=URL.createObjectURL(new Blob([b],{type:'application/wasm'}));return true;}catch(e){return false;}};
  const dw=this.dracoPath+'draco_decoder.wasm',bw=this.basisPath+'basis_transcoder.wasm';
  const [dOk,bOk]=await Promise.all([probe(dw),probe(bw)]);
  this.decoderInfo={draco:dOk?'wasm':'?',ktx2:bOk?'wasm':'?'};
  if(!dOk){if(await wrap(dw))this.decoderInfo.draco='wasm (base64)';else{this.draco.setDecoderConfig({type:'js'});this.decoderInfo.draco='js';}}
  if(!bOk){if(await wrap(bw))this.decoderInfo.ktx2='wasm (base64)';else{this.decoderInfo.ktx2='yok';}}
 }
 // manifestteki bir kaydın kullanılıp kullanılmayacağı: dosya adı var ve "on" kapatılmamış
 static active(spec){return !!(spec&&spec.file&&spec.on!==false);}

 /* ham glTF: önbellekli. .gltf dış dosyalarıyla (bin, doku) URL üzerinden; .glb bayt olarak (base64 yedeğiyle). */
 gltfFile(path){
  const url=abs(path);if(this.files.has(url))return this.files.get(url);
  const p=(async()=>{
   const t0=performance.now();
   try{let g;
    if(/\.gltf$/i.test(path))g=await this.gltf.loadAsync(url);
    else{const b=await bytesOf(url);if(!b)throw new Error('dosya yok');g=await this.gltf.parseAsync(b,url.slice(0,url.lastIndexOf('/')+1));}
    this.loaded.push({url:path,ms:Math.round(performance.now()-t0)});return g;
   }catch(e){this._err('model',path,e);return null;}
  })();
  this.files.set(url,p);return p;
 }

 /* model şablonu: yere oturtulmuş, ortalanmış, ölçeklenmiş bir "holder" grubu.
    spec: {file, height | fit:{w,h,d} | scale, yaw (derece), wall:true (arka yüz z=0'a), shadow, receive} */
 async model(spec){
  const g=await this.gltfFile(spec.file);if(!g)return null;
  const root=g.scene||g.scenes&&g.scenes[0];if(!root)return null;
  if(spec.yaw)root.rotation.y=spec.yaw*Math.PI/180;
  root.updateMatrixWorld(true);
  const box=new THREE.Box3().setFromObject(root),sz=box.getSize(new THREE.Vector3()),c=box.getCenter(new THREE.Vector3());
  if(!isFinite(sz.y)||sz.y<=0){this._err('model',spec.file,'boş sahne');return null;}
  let s=1;
  if(spec.fit){const f=spec.fit;s=Math.min(f.w?f.w/sz.x:1e9,f.h?f.h/sz.y:1e9,f.d?f.d/sz.z:1e9);if(!isFinite(s))s=1;}
  else if(spec.height)s=spec.height/sz.y;else if(spec.scale)s=spec.scale;
  const holder=new THREE.Group();const inner=new THREE.Group();inner.add(root);holder.add(inner);
  inner.position.set(-c.x*s,-box.min.y*s,(spec.wall?-box.min.z:-c.z)*s);inner.scale.setScalar(s);
  let skinned=false,tris=0;
  root.traverse(o=>{
   if(o.isSkinnedMesh)skinned=true;
   if(!o.isMesh)return;o.castShadow=spec.shadow!==false;o.receiveShadow=spec.receive!==false;
   if(o.geometry.index)tris+=o.geometry.index.count/3;else if(o.geometry.attributes.position)tris+=o.geometry.attributes.position.count/3;
   for(const m of Array.isArray(o.material)?o.material:[o.material])this.fixMaterial(m);
  });
  return {holder,size:sz.clone().multiplyScalar(s),anims:g.animations||[],skinned,tris:Math.round(tris),file:spec.file,scale:s};
 }
 // glTF malzemeleri: renk dokuları sRGB, veri dokuları (normal/pürüzlülük/metal/AO) doğrusal. GLTFLoader bunu zaten yapar; burada yalnız süzme.
 fixMaterial(m){
  if(!m)return;
  for(const k of ['map','emissiveMap','normalMap','roughnessMap','metalnessMap','aoMap','alphaMap']){const t=m[k];if(!t)continue;t.anisotropy=this.aniso;
   if(k==='map'||k==='emissiveMap')t.colorSpace=THREE.SRGBColorSpace;else t.colorSpace=THREE.NoColorSpace;}
 }
 static instance(tpl){const o=tpl.skinned?skClone(tpl.holder):tpl.holder.clone();return o;}

 /* doku: .ktx2 → KTX2Loader, diğerleri → TextureLoader. srgb yalnız renk (baseColor) dokusu için true. */
 texture(path,srgb,repeat){
  const key=path+'|'+(srgb?1:0);if(this.textures.has(key))return this.textures.get(key).then(t=>t&&this._rep(t,repeat));
  const url=abs(path);
  const p=(async()=>{const t0=performance.now();
   try{let t;
    if(/\.ktx2$/i.test(path)){if(!this.ktx2)throw new Error('KTX2 desteklenmiyor');
     const b=await bytesOf(url);if(!b)throw new Error('dosya yok');const bu=URL.createObjectURL(new Blob([b]));try{t=await this.ktx2.loadAsync(bu);}finally{URL.revokeObjectURL(bu);}}
    else t=await this.texLoader.loadAsync(url);
    t.colorSpace=srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=this.aniso;
    if(!t.isCompressedTexture){t.generateMipmaps=true;t.minFilter=THREE.LinearMipmapLinearFilter;}
    const im=t.image||{};t.userData.w=im.width||(t.mipmaps&&t.mipmaps[0]&&t.mipmaps[0].width)||0;t.userData.h=im.height||(t.mipmaps&&t.mipmaps[0]&&t.mipmaps[0].height)||0;
    // cihazın sınırından büyük dokuları yükleme (ör. telefonda 4096)
    if(t.userData.w>Math.min(this.maxTex,this.R.capabilities.maxTextureSize)){t.dispose();throw new Error('doku bu cihazın sınırını aşıyor ('+t.userData.w+' > '+this.maxTex+')');}
    this.loaded.push({url:path,ms:Math.round(performance.now()-t0),w:t.userData.w});return t;
   }catch(e){this._err('doku',path,e);return null;}})();
  this.textures.set(key,p);return p.then(t=>t&&this._rep(t,repeat));
 }
 _rep(t,repeat){if(repeat){const c=t.clone();c.repeat.set(repeat,repeat);c.needsUpdate=true;return c;}return t;}

 /* PBR seti: baseColor (sRGB) + normal + roughness + metallic + ao (doğrusal) ya da paketli orm (R=AO, G=roughness, B=metallic).
    Eksik harita olabilir; baseColor yoksa set geçersizdir. */
 async pbr(spec){
  if(!Assets.active({file:spec.baseColor,on:spec.on}))return null;
  const L=(p,srgb)=>p?this.texture(p,srgb):Promise.resolve(null);
  const [map,normal,rough,metal,ao,orm]=await Promise.all([L(spec.baseColor,true),L(spec.normal),L(spec.roughness),L(spec.metallic),L(spec.ao),L(spec.orm)]);
  if(!map)return null;
  return {map,normalMap:normal,roughnessMap:rough||orm,metalnessMap:metal||orm,aoMap:ao||orm,size:map.userData.w,tile:spec.tile,normalScale:spec.normalScale};
 }

 async audio(path,ctx){try{const b=await bytesOf(abs(path));if(!b)throw new Error('dosya yok');return await ctx.decodeAudioData(b);}catch(e){this._err('ses',path,e);return null;}}
 report(){return {loaded:this.loaded.slice(),errors:this.errors.slice(),ktx2:!!this.ktx2,decoders:this.decoderInfo};}
}
