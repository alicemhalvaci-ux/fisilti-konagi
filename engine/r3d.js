/* Fısıltı Konağı 2.0 · Three.js grafik motoru
   Oyun mantığı bu dosyayı bilmez. Motor, oyunun açtığı salt-okunur VIEW nesnesinden durumu okur
   (harita, odalar, varlıklar, oyuncu, bekçiler, ışıklar) ve her karede sahneyi buna göre çizer.
   Koordinatlar: oyunun (x, y) düzlemi → Three.js (x, z); yukarı +y. 1 birim = 1 harita karesi.
*/
import * as THREE from 'three';
/* Bütün model ve doku yüklemesi merkezi asset yöneticisinden geçer (GLB/glTF, DRACO, Meshopt, KTX2, önbellek, hata kaydı) */
import {Assets} from './assets.js';
import {clone as skClone} from './vendor/addons/SkeletonUtils.js';
/* oyuncu karakteri Silas Crowe (iskeletli GLB) ve elindeki el feneri: ayrı modül; yüklenemezse yerleşik yedek figür kalır */
import {Silas} from './silas.js';

const TAU=Math.PI*2,clamp=(v,a,b)=>v<a?a:v>b?b:v,lerp=(a,b,t)=>a+(b-a)*t,smooth=t=>t*t*(3-2*t);
const EYE=.5;                       // göz yüksekliği (eski motorla aynı)
const FACE=[[1,0],[0,1],[-1,0],[0,-1]]; // e.face → baktığı yön (x, y)

/* ---------- modeller: Meshy GLB'lerinin hafifletilmiş kopyaları (models/) ---------- */
const MODELS={
 wardrobe:{file:'wardrobe.glb',h:1.06,shadow:true},
 chest:{file:'chest.glb',h:.34,shadow:true},
 candles:{file:'candles.glb',h:.4,tips:6},
 floorcandles:{file:'floorcandles.glb',h:.46,tips:5},
 skull:{file:'skull.glb',h:.15,shadow:true},
 handlamp:{file:'handlamp.glb'},
 chandelier:{file:'chandelier.glb',h:.6,tips:8},
 p_gentleman:{file:'painting_gentleman.glb',h:.66,wall:true},
 p_mansion:{file:'painting_mansion.glb',h:.6,wall:true},
 p_vanitas:{file:'painting_vanitas.glb',h:.62,wall:true},
 p_doll:{file:'painting_doll.glb',h:.64,wall:true},
 bat:{file:'bat.glb',h:.16},
 web:{file:'web.glb',h:.5},
 spider:{file:'spider_anim.glb',h:.13,skinned:true}
};
const PAINTS=['p_gentleman','p_mansion','p_vanitas','p_doll'];
/* oyunun kutu biçimli nesneleri (masa, çalışma masası, kasa): GLB gelirse oyundaki çarpışma kutusunun içine sığdırılır */
const ENT_FIT={table:1,tableE:1,vault:1};

/* ---------- zemin / duvar / tavan malzemeleri ----------
   Asıl kaynak: assets/manifest.json → textures.floor|wall|ceil (gerçek 2K/4K PBR seti: baseColor, normal, roughness, metallic, ao ya da orm).
   Set yoksa YEDEK: eski oyunun dokuları KENDİ çözünürlüğünde (512–768 px) kullanılır, büyütülmez. Normal ve pürüzlülük
   bu dokudan aynı çözünürlükte türetilir. rr: [açık bölge, koyu bölge] pürüzlülüğü. Zeminde açık derz çizgileri mat tutulur
   (önceden en parlak, yani en kaygan yer onlardı; fener altında beyaz çizgi olarak parlıyorlardı). knee: açık tonları bastırma eşiği. */
const PBR={
 floor:{map:'floor1.png',tile:1.4,normalStrength:.55,rr:[.93,.82],ns:.42,knee:.42,seams:.85},
 ceil:{map:'ceil1.png',tile:2,normalStrength:1.3,rr:[.9,.95],ns:.8,knee:.62},
 wall:{map:'wall1.png',tile:2,normalStrength:1.0,rr:[.9,.95],ns:.7,knee:.58}
};
const MAXTEX=4096;
// odaların duvar kağıdı tonları (yedek dokularda tuval süzgeci): eski 5 oda stili
const WALL_TONES=['sepia(.22) saturate(.62) brightness(.9)','saturate(.66) brightness(.95)','sepia(.4) hue-rotate(-22deg) saturate(.75) brightness(.72)','sepia(.12) hue-rotate(-14deg) saturate(.55) brightness(.88)','sepia(.3) saturate(.42) brightness(.94)'];
// gerçek PBR dokularında aynı kimlik renk çarpanıyla verilir (kül, gül kurusu, koyu bordo, soluk pembe, eski altın)
const WALL_TINTS=['#c9b7ad','#a8848a','#8e6f72','#b48f8c','#b9a688'];
/* odaların kimliği: duvar stili (room.ws) temayı seçer. kinds: o odada duvara yaslanan detaylar (GLB ya da yedek geometri),
   want: detay sayısı çarpanı. Haritaya, kapılara, görev ve saklanma yerlerine dokunmaz. */
const THEMES=[
 {id:'kutuphane',name:'Kütüphane',kinds:['bookcase','bookcase','shelf','sconce','bookcase','frame'],want:1.2},
 {id:'aynali-salon',name:'Aynalı Salon',kinds:['mirror','sconce','mirror','frame','sconce','mirror'],want:1},
 {id:'calisma',name:'Çalışma Odası',kinds:['shelf','frame','bookcase','sconce','shelf'],want:1},
 {id:'yatak',name:'Yatak Odası',kinds:['mirror','frame','shelf','sconce'],want:.8},
 {id:'hol',name:'Hol',kinds:['sconce','frame','mirror','sconce','frame'],want:.9}
];
/* grafik kalite basamakları. pr: en büyük piksel oranı, minH: hedef iç çözünürlük (satır), samples: MSAA örnek sayısı,
   shadow: el feneri gölge haritası (0 = gölge yok), pool: aynı anda yanan oda ışığı, dust: toz parçacığı, cShadow: en yakın mum da gölge düşürür,
   env: yansıma haritası (metal, ayna), decor: çevre detayı yoğunluğu, ssao: ekran-uzayı ortam kapanması (örnek sayısı, 0 = kapalı),
   bloom: parlama gücü (0 = kapalı), contact: nesne ve karakter altındaki temas gölgeleri, tex: tercih edilen doku seti (2k/4k) */
export const QUALITY={
 low:  {pr:1,   minH:540, samples:0,shadow:0,   pcf:'basic',aniso:2, pool:3,dust:0,  cShadow:false,env:false,decor:.45,ssao:0, bloom:0,  contact:true,tex:'2k',label:'Düşük'},
 med:  {pr:1.25,minH:720, samples:2,shadow:1024,pcf:'soft', aniso:4, pool:4,dust:90, cShadow:false,env:true, decor:.8, ssao:0, bloom:.22,contact:true,tex:'2k',label:'Orta'},
 high: {pr:2,   minH:1080,samples:4,shadow:1024,pcf:'soft', aniso:16,pool:6,dust:150,cShadow:false,env:true, decor:1,  ssao:10,bloom:.26,contact:true,tex:'4k',label:'Yüksek'},
 ultra:{pr:2,   minH:1440,samples:4,shadow:2048,pcf:'soft', aniso:16,pool:6,dust:190,cShadow:true, env:true, decor:1,  ssao:16,bloom:.3, contact:true,tex:'4k',label:'Ultra'}
};
/* karakter animasyon durumları. Eksik klip en yakın olanla değiştirilir (ör. Run yoksa Chase, o da yoksa Walk). */
/* idle: bekleme, walk: devriye, run: koşu, chase: kovalama, attack: saldırı, search: arama, suspicious: şüphelenme (sesi araştırma),
   turnL / turnR: yerinde yön değiştirme */
// move: hızlı yürüyüş (bekçide Walking); arama/şüphelenme katmanlı durumlarda bacakları bu klip verir
const STATES=['idle','walk','move','look','run','chase','attack','search','suspicious','turnL','turnR'];
const FALLBACK={idle:['idle','walk'],walk:['walk','move','run','idle'],move:['move','walk','run'],look:['look','idle'],run:['run','chase','walk'],chase:['chase','run','walk'],attack:['attack','chase','run','walk'],
 search:['search','suspicious','walk'],suspicious:['suspicious','search','walk'],turnL:['turnL','idle'],turnR:['turnR','idle']};
const CLIP_WORDS={idle:['idle','breath','stand'],walk:['walk'],move:[],look:[],run:['run','sprint'],chase:['chase','lunge','charge'],attack:['attack','grab','strike','swipe'],
 search:['look_around','search'],suspicious:['scan','look_back','suspic'],turnL:['turn_left'],turnR:['turn_right']};
// katmanlı animasyon: üst gövde kemikleri (omurga, boyun, baş, kollar, eller). Geri kalanı (kalça, bacaklar) alt gövde.
const UPPER_BONE=/(spine|neck|head|bone_019|shoulder|arm|hand)/i;
function splitClip(clip,upper,tag){
 const tr=clip.tracks.filter(t=>{const b=t.name.slice(0,t.name.lastIndexOf('.'));return UPPER_BONE.test(b)===upper;}).map(t=>t.clone());
 return new THREE.AnimationClip(clip.name+(upper?'_ust':'_alt')+(tag?'_'+tag:''),clip.duration,tr);
}
/* AnimationMixer üstünde yumuşak durum karışımı (crossfade). fade verilirse ağırlıklar sabit sürede (ör. 0,28 sn) doğrusal geçer,
   verilmezse üstel yaklaşır. Bir durum birden çok parçadan oluşabilir: [{a: eylem, sync: hız eşitlemeli mi, src: kaynak klip adı}]
   (ör. arama = Walking bacakları + bakınma üst gövdesi). Aynı kaynak klibi çalan durumlar arasında geçişte faz devralınır,
   böylece ayaklar karışırken birbirini kesmez. Saldırı ve dönüş klipleri girişte baştan başlar. */
class Rig{
 constructor(mixer,actions,fade){
  this.mixer=mixer;this.A={};this.P={};this.w={};this.top=null;this.fade=fade||0;
  for(const s of STATES){const a=actions[s];this.w[s]=0;if(!a){this.A[s]=null;this.P[s]=[];continue;}
   const ps=(Array.isArray(a)?a:[a]).map(p=>p&&p.a?p:{a:p,sync:true});this.P[s]=ps;this.A[s]=ps[0].a;
   for(const p of ps){p.a.enabled=true;p.a.play();p.a.setEffectiveWeight(0);}}
  const i=this.res('idle');if(i){this.w[i]=1;for(const p of this.P[i])p.a.setEffectiveWeight(1);}
 }
 res(s){for(const k of FALLBACK[s]||[s])if(this.A[k])return k;return null;}
 has(s){return !!this.A[s];}
 // want: {durum: ağırlık} (toplamı 1'e normalize edilir); speed: durum başına timeScale (yalnız sync parçalara)
 update(want,speed,dt,rate){
  const tgt={};let sum=0;for(const s of STATES)tgt[s]=0;
  for(const s in want){const k=this.res(s);if(k&&want[s]>0){tgt[k]+=want[s];sum+=want[s];}}
  if(sum<=0){const k=this.res('idle');if(k){tgt[k]=1;sum=1;}}
  const r=1-Math.exp(-dt*(rate||7)),step=this.fade?dt/this.fade:0;let top=null,tw=0;
  // kapalıyken devreye giren durum: başlangıç anı en ağır durumdan devralınır (aynı klipse faz, farklıysa poz eşleme)
  let heavy=null,hw=0;for(const s of STATES)if(this.w[s]>hw){hw=this.w[s];heavy=s;}
  for(const s of STATES){if(s==='attack'||s==='turnL'||s==='turnR'||!this.P[s].length||tgt[s]<=0||this.w[s]>1e-3)continue;
   for(const p of this.P[s]){if(p.rand){p.a.reset().play();p.a.time=Math.random()*p.a.getClip().duration;continue;}
    let ph=this._phase(p,s);if(ph==null&&p.sync&&this.match&&heavy&&heavy!==s)ph=this.match(heavy,s,p);if(ph!=null)p.a.time=ph;}}
  for(const s of STATES){const ps=this.P[s];if(!ps.length)continue;const t=tgt[s]/sum;
   if(step){const d=t-this.w[s];this.w[s]+=Math.sign(d)*Math.min(Math.abs(d),step);}else this.w[s]+=(t-this.w[s])*r;
   const w=this.w[s]<1e-3?0:this.w[s];
   for(const p of ps){p.a.setEffectiveWeight(w);if(p.sync){if(speed&&speed[s]!=null)p.a.timeScale=speed[s];}else p.a.timeScale=p.ts||1;}
   if(t>tw){tw=t;top=s;}}
  if(top!==this.top){const ps=this.P[top]||[];
   if(top==='attack'||top==='turnL'||top==='turnR')ps.forEach(p=>p.a.reset().play());
   this.top=top;}
 }
 /* poz eşleme: farklı klibe geçerken yeni klip, ayakların (iki ayak, köke göre; yükseklik 2 kat ağırlıklı) eski klipteki
    o anki konumuna en yakın olduğu andan başlar. info: durum → {dur, pose: 64 örnek}. Çapraz geçişte ayaklar az yer değiştirir. */
 strideMatch(info){this.match=(from,to,p)=>{const a=from&&this.P[from]&&this.P[from][0],fi=info[from],ti=info[to];
  if(!a||this.w[from]<.05||!fi||!ti||!fi.pose||!ti.pose)return null;
  const A=fi.pose[Math.round((a.a.time%fi.dur)/fi.dur*64)%64];let best=1e9,bj=0;
  ti.pose.forEach((B,j)=>{let d=0;for(let q=0;q<B.length;q++){const x=A[q]-B[q];d+=(q%3===1?4:1)*x*x;}if(d<best){best=d;bj=j;}});
  return bj/64*ti.dur;};}
 // aynı kaynak klibi (src) çalan en ağır öteki durumun zamanı
 _phase(p,skip){if(!p.src)return null;let best=null,bw=.05;for(const s of STATES){if(s===skip)continue;for(const q of this.P[s])if(q!==p&&q.src===p.src&&this.w[s]>bw){bw=this.w[s];best=q.a.time;}}return best;}
}
/* kök hareket (root motion) kilidi: kalça kemiğinin yatay ilerlemesi klipten çıkarılır, yürüyüşün yana salınımı ve inip kalkması kalır.
   Karakteri oyunun kendi bekçi hareketi taşır. Dönüş kliplerinde kalçanın Y ekseni dönüşü de çıkarılır (yönü oyun verir).
   Dönen değer: klibin kendi ilerleme hızı (dosya birimi/sn); ayak kaymasını önlemek için oynatma hızı buna göre ayarlanır. */
function inPlace(clip,stripYaw){
 let speed=0;const tp=clip.tracks.find(t=>/hips\.position$/i.test(t.name));
 if(tp){const v=tp.values,T=tp.times,n=T.length,d=T[n-1]-T[0]||1,dx=v[(n-1)*3]-v[0],dz=v[(n-1)*3+2]-v[2];speed=Math.hypot(dx,dz)/d;
  for(let i=0;i<n;i++){const k=(T[i]-T[0])/d;v[i*3]-=dx*k;v[i*3+2]-=dz*k;}}
 if(stripYaw){const tq=clip.tracks.find(t=>/hips\.quaternion$/i.test(t.name));
  if(tq){const v=tq.values,q=new THREE.Quaternion(),tw=new THREE.Quaternion(),t0=new THREE.Quaternion();
   const twist=(x,y,z,w,o)=>{const l=Math.hypot(y,w)||1;return o.set(0,y/l,0,w/l);};
   twist(v[0],v[1],v[2],v[3],t0);
   for(let i=0;i<v.length;i+=4){q.set(v[i],v[i+1],v[i+2],v[i+3]);twist(q.x,q.y,q.z,q.w,tw);q.premultiply(tw.invert()).premultiply(t0);v[i]=q.x;v[i+1]=q.y;v[i+2]=q.z;v[i+3]=q.w;}}}
 return speed;
}
// klip bulucu: manifestteki ad (tam / büyük-küçük harf duyarsız / içerir), sonra bilinen kelimeler
function findClip(anims,name,state){
 if(!anims||!anims.length)return null;const low=s=>String(s||'').toLowerCase();
 if(name){const n=low(name);let c=anims.find(a=>a.name===name)||anims.find(a=>low(a.name)===n)||anims.find(a=>low(a.name).endsWith('|'+n))||anims.find(a=>low(a.name).includes(n));if(c)return c;}
 for(const w of CLIP_WORDS[state]||[])for(const a of anims)if(low(a.name).includes(w))return a;
 return null;
}

function loadImage(src){return new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=rej;im.src=src;});}
function toCanvas(im,size,filter){const s=Math.min(size||MAXTEX,MAXTEX);const w=Math.min(s,im.width),h=Math.round(w*im.height/im.width);const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d');if(filter)x.filter=filter;x.imageSmoothingQuality='high';x.drawImage(im,0,0,w,h);return c;}
/* açık tonları yumuşakça bastır (yedek zemin dokusundaki beyaz derzler fener altında patlamasın). Çözünürlük değişmez. */
function tameHighlights(c,knee){
 const x=c.getContext('2d'),im=x.getImageData(0,0,c.width,c.height),d=im.data;
 for(let i=0;i<d.length;i+=4){const l=(d[i]*.299+d[i+1]*.587+d[i+2]*.114)/255;if(l<=knee)continue;const t=l-knee,nl=knee+t/(1+t*3.2),k=nl/l;d[i]*=k;d[i+1]*=k;d[i+2]*=k;}
 x.putImageData(im,0,0);return c;
}
/* derz bastırma: çevresinden belirgin açık ince çizgiler (parke derzleri) yerel ortalamaya çekilir. Çözünürlük değişmez. */
function suppressSeams(c,amt){
 const w=c.width,h=c.height,x=c.getContext('2d'),im=x.getImageData(0,0,w,h),d=im.data;
 const s=document.createElement('canvas');s.width=Math.max(1,w>>3);s.height=Math.max(1,h>>3);const sx=s.getContext('2d');sx.imageSmoothingQuality='high';sx.drawImage(c,0,0,s.width,s.height);
 const b=document.createElement('canvas');b.width=w;b.height=h;const bx=b.getContext('2d');bx.imageSmoothingQuality='high';bx.filter='blur(2px)';bx.drawImage(s,0,0,w,h);const a=bx.getImageData(0,0,w,h).data;
 for(let i=0;i<d.length;i+=4){const l=d[i]*.299+d[i+1]*.587+d[i+2]*.114,m=a[i]*.299+a[i+1]*.587+a[i+2]*.114+1;const ex=l/m;if(ex<=1.12)continue;
  const k=Math.min(1,(ex-1.12)*2.2)*amt;for(let j=0;j<3;j++)d[i+j]=d[i+j]*(1-k)+a[i+j]*k;}
 x.putImageData(im,0,0);return c;
}
/* renk dokusundan normal ve pürüzlülük haritası: parlaklık = yükseklik, Sobel türevi = normal */
function deriveMaps(src,strength,rr){
 const w=src.width,h=src.height,d=src.getContext('2d').getImageData(0,0,w,h).data,L=new Float32Array(w*h);
 for(let i=0;i<w*h;i++)L[i]=(d[i*4]*.299+d[i*4+1]*.587+d[i*4+2]*.114)/255;
 const nc=document.createElement('canvas');nc.width=w;nc.height=h;const nx=nc.getContext('2d'),ni=nx.createImageData(w,h),nd=ni.data;
 const rc=document.createElement('canvas');rc.width=w;rc.height=h;const rx=rc.getContext('2d'),ri=rx.createImageData(w,h),rd=ri.data;
 const at=(x,y)=>L[((y+h)%h)*w+((x+w)%w)];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const gx=(at(x+1,y-1)+2*at(x+1,y)+at(x+1,y+1))-(at(x-1,y-1)+2*at(x-1,y)+at(x-1,y+1));
  const gy=(at(x-1,y+1)+2*at(x,y+1)+at(x+1,y+1))-(at(x-1,y-1)+2*at(x,y-1)+at(x+1,y-1));
  let X=-gx*strength,Y=gy*strength,Z=1;const m=Math.hypot(X,Y,Z);X/=m;Y/=m;Z/=m;const i=(y*w+x)*4;
  nd[i]=(X*.5+.5)*255;nd[i+1]=(Y*.5+.5)*255;nd[i+2]=(Z*.5+.5)*255;nd[i+3]=255;
  const r=rr[0]+(rr[1]-rr[0])*(1-L[y*w+x]);rd[i]=rd[i+1]=rd[i+2]=r*255;rd[i+3]=255;}
 nx.putImageData(ni,0,0);rx.putImageData(ri,0,0);return {normal:nc,rough:rc};
}

export class Engine{
 constructor(view,canvas){
  this.V=view;this.canvas=canvas;this.ready=false;this.built=false;
  this.retro=false;this.mode='fp';this.blend=1;this.time=0;this.fpsT=0;this.frames=0;this.fps=0;this.ms=0;
  const touch=view.isTouch;
  // kenar yumuşatma ayrı bir HDR çizim hedefinde (MSAA) yapılır: kalite basamağına göre açılıp kapanabilsin diye tuvalinki kapalı
  this.R=new THREE.WebGLRenderer({canvas,antialias:false,powerPreference:'high-performance',alpha:false,stencil:false});
  // pozlama 1.4 → 1.12: fener altında duvar, zemin ve karakterler beyazlaşıyordu. Karanlık bölgeler ortam ışığıyla dengelenir.
  const R=this.R;R.outputColorSpace=THREE.SRGBColorSpace;R.toneMapping=THREE.ACESFilmicToneMapping;R.toneMappingExposure=1.12;R.info.autoReset=false;
  R.shadowMap.enabled=true;R.shadowMap.type=THREE.PCFSoftShadowMap;
  this.anisoMax=R.capabilities.getMaxAnisotropy();this.aniso=Math.min(touch?4:16,this.anisoMax);
  this.maxTex=Math.min(touch?2048:MAXTEX,R.capabilities.maxTextureSize);
  this.assets=new Assets(R,{aniso:this.aniso,maxTex:this.maxTex});this.manifest={};this.chars={};
  this.scene=new THREE.Scene();this.scene.background=new THREE.Color('#04050a');
  this.fog=new THREE.FogExp2('#06070c',.085);this.scene.fog=this.fog;
  this.cam=new THREE.PerspectiveCamera(60,1,.03,60);this.cam.rotation.order='YXZ';this.scene.add(this.cam);
  // ortam: soğuk ay ışığı (gökyüzü tonu + yukarıdan zayıf yönlü ışık), sıcak tonu mumlar verir
  this.hemi=new THREE.HemisphereLight('#4b5a82','#120f0d',.3);this.scene.add(this.hemi);
  this.moon=new THREE.DirectionalLight('#8ea6dc',.0);this.moon.position.set(-4,9,3);this.scene.add(this.moon,this.moon.target);
  // el feneri: gölgeli spot, yansıtıcı halka deseni (cookie) ve yumuşak kenar
  this.spot=new THREE.SpotLight('#fff0dc',0,15,.6,.72,1.25);this.spot.castShadow=true;
  this.spot.shadow.mapSize.set(1024,1024);this.spot.shadow.camera.near=.05;this.spot.shadow.camera.far=14;this.spot.shadow.bias=-.00035;this.spot.shadow.normalBias=.025;this.spot.shadow.radius=3;
  this.spot.map=this._cookie();
  this.scene.add(this.spot,this.spot.target);this.spDir=new THREE.Vector3(1,0,0);
  this.lensGlow=null;
  // oda ışıkları havuzu: en yakın mumlar/avizeler/bekçi buraya atanır (sabit sayıda ışık: gölgelendirici yeniden derlenmez)
  this.lanternLight=new THREE.PointLight('#ffd9b0',1,2,2);this.scene.add(this.lanternLight);
  this.pool=[];for(let i=0;i<6;i++){const l=new THREE.PointLight('#ffc890',0,4,1.7);l.shadow.mapSize.set(512,512);l.shadow.camera.near=.05;l.shadow.bias=-.002;l.shadow.normalBias=.03;l.shadow.radius=4;this.scene.add(l);this.pool.push(l);}
  this.world=new THREE.Group();this.scene.add(this.world);
  this.models={};this.mats={};this.texCache=new Map();this.ents=new Map();this.mixers=[];
  this.tmpV=new THREE.Vector3();this.tmpQ=new THREE.Quaternion();
  this.camPose={p:new THREE.Vector3(),q:new THREE.Quaternion(),fov:60};this.fromPose=null;
  this.wallK=1;this.qName=null;
  this._envMap();this._dust();this._beam();this._player();this._retroPass();this._cinePass();
  this.setQuality(view.set.q||(touch?'med':'high'),true);
  this.loading=this._loadAll();
 }

 /* ---------- yükleme ---------- */
 async _loadAll(){
  const t0=performance.now();
  // deneme için başka bir manifest: adresin sonuna ?manifest=assets/deneme.json
  let mp='assets/manifest.json';try{const q=new URLSearchParams(location.search).get('manifest');if(q&&/^[\w\-\/.]+\.json$/.test(q)&&!q.includes('..'))mp=q;}catch(e){}
  this.manifest=await this.assets.loadManifest(mp);
  this._metre();                              // oyun ölçeği yedek figürden, karakter değişmeden önce
  await Promise.all([this._loadMaterials(),this._loadModels(),this._loadCharacters(),this._loadDecorModels()]);
  // Silas: malzemeler (alev dokusu) hazır olduktan sonra. Yüklenemezse ya da hata verirse yedek figür ve eski fener kalır.
  const sp=((this.manifest||{}).characters||{}).silas;
  if(Assets.active(sp)){try{const s=await Silas.load(this,sp);if(s)this._useSilas(s);}catch(e){console.warn('Silas',e);this.assets._err('model',sp.file,e);}}
  if(this.models.handlamp&&!this.silas)this._fpLamp();
  this.loadMs=Math.round(performance.now()-t0);this.ready=true;
 }
 _tex(canvasOrImg,srgb,repeat){
  const t=new THREE.CanvasTexture(canvasOrImg);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=this.aniso;
  t.colorSpace=srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;t.generateMipmaps=true;t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;
  if(repeat)t.repeat.set(repeat,repeat);(this.worldTex||(this.worldTex=[])).push(t);return t;
 }
 /* yüzey seti: önce manifestteki gerçek PBR (kalite basamağının 2k/4k tercihine göre), yoksa yedek doku (kendi çözünürlüğünde) */
 async _pbrSet(key,filters,tints){
  const s=PBR[key],man=((this.manifest||{}).textures||{})[key];this.texInfo=this.texInfo||{};
  if(man&&man.on!==false){
   const pref=this.q.tex==='4k'&&this.maxTex>=4096?['4k','2k']:['2k','4k'];let real=null,used=null;
   for(const p of [...pref,null]){const spec=p?man[p]:man;if(!spec||!spec.baseColor)continue;real=await this.assets.pbr(Object.assign({on:true},spec));if(real){used=p||'tek';break;}}
   if(real){
    const ns=man.normalScale!=null?man.normalScale:1;
    for(const t of [real.map,real.normalMap,real.roughnessMap,real.metalnessMap,real.aoMap])if(t){t.repeat.set(1,1);(this.worldTex||(this.worldTex=[])).push(t);}
    this.texInfo[key]={kaynak:'manifest',set:used,boyut:real.size};
    return (tints||[null]).map(c=>new THREE.MeshStandardMaterial({map:real.map,normalMap:real.normalMap,normalScale:new THREE.Vector2(ns,ns),roughnessMap:real.roughnessMap,roughness:1,
     metalnessMap:real.metalnessMap,metalness:real.metalnessMap?1:0,aoMap:real.aoMap,aoMapIntensity:real.aoMap?1:0,color:c||'#ffffff'}));
   }
  }
  // yedek: eski oyunun dokusu, BÜYÜTÜLMEDEN. Normal/pürüzlülük aynı çözünürlükte türetilir; açık tonlar bastırılır.
  const im=await loadImage(s.map),prep=c=>{if(s.seams)suppressSeams(c,s.seams);return tameHighlights(c,s.knee);},base=prep(toCanvas(im,this.maxTex));
  const m=deriveMaps(base,s.normalStrength,s.rr),normal=this._tex(m.normal,false),rough=this._tex(m.rough,false);
  this.texInfo[key]={kaynak:'yedek',dosya:s.map,boyut:base.width+'×'+base.height};
  const ns=s.ns||.6;
  return (filters||[null]).map(f=>new THREE.MeshStandardMaterial({map:this._tex(f?prep(toCanvas(im,this.maxTex,f)):base,true),normalMap:normal,normalScale:new THREE.Vector2(ns,ns),roughnessMap:rough,roughness:1,metalness:0}));
 }
 async _loadMaterials(){
  const [floor]=await this._pbrSet('floor');const [ceil]=await this._pbrSet('ceil');const walls=await this._pbrSet('wall',WALL_TONES,WALL_TINTS);
  const M=this.mats;M.floor=floor;M.ceil=ceil;M.walls=walls;if(this.texInfo.ceil.kaynak==='yedek')ceil.color.set('#8f8984');
  // doku tekrarı: gerçek setlerde UV'ler düzlem boyunca ölçeklenir (build içinde tile), yedekte de aynı
  // eski, yıpranmış ahşap: parke setinin normal/pürüzlülük haritalarını paylaşır
  M.wood=new THREE.MeshStandardMaterial({color:'#3a2a1e',roughness:.85,metalness:0,map:floor.map,normalMap:floor.normalMap,normalScale:new THREE.Vector2(.6,.6),roughnessMap:floor.roughnessMap});
  M.trim=new THREE.MeshStandardMaterial({color:'#1c140e',roughness:.6,metalness:.05,side:THREE.DoubleSide});
  M.brass=new THREE.MeshStandardMaterial({color:'#7a5a2c',metalness:.88,roughness:.4,envMap:this.env,envMapIntensity:.9});
  // tek yüzlü duvar dörtgenleri ışığa ön yüzlerini döner: gölge haritasına iki yüzüyle girmeleri gerekir
  for(const m of [...walls,M.wood])m.shadowSide=THREE.DoubleSide;
  M.darkWood=new THREE.MeshStandardMaterial({color:'#24180f',roughness:.8,normalMap:floor.normalMap,normalScale:new THREE.Vector2(.5,.5),roughnessMap:floor.roughnessMap,metalness:0});
  M.cap=new THREE.MeshStandardMaterial({color:'#0b090c',roughness:1});
  M.body=new THREE.MeshStandardMaterial({color:'#24170e',roughness:.8});
  M.coin=new THREE.MeshStandardMaterial({color:'#d9a441',metalness:.9,roughness:.32,emissive:'#3a2405',emissiveIntensity:.6});
  M.thread=new THREE.LineBasicMaterial({color:'#9a9a9a',transparent:true,opacity:.35});
  const flame=document.createElement('canvas');flame.width=flame.height=64;{const x=flame.getContext('2d'),g=x.createRadialGradient(32,36,0,32,36,30);g.addColorStop(0,'rgba(255,246,214,1)');g.addColorStop(.25,'rgba(255,196,110,.85)');g.addColorStop(.6,'rgba(255,120,40,.25)');g.addColorStop(1,'rgba(255,90,20,0)');x.fillStyle=g;x.fillRect(0,0,64,64);}
  M.flameTex=new THREE.CanvasTexture(flame);M.flameTex.colorSpace=THREE.SRGBColorSpace;
  M.flame=new THREE.SpriteMaterial({map:M.flameTex,color:'#ffd9a0',blending:THREE.AdditiveBlending,depthWrite:false,transparent:true,fog:true});
 }
 /* modeller: yerleşik (models/) + manifest.models ile değiştirilenler/eklenenler (assets/models/...).
    Manifestteki dosya yüklenemezse yerleşik model kalır; o da yoksa motor geometrik yedeğe düşer (kutu, ilan panosu, yordamsal detay). */
 async _loadModels(){
  const man=(this.manifest||{}).models||{};
  const keys=new Set([...Object.keys(MODELS),...Object.keys(man)]);
  await Promise.all([...keys].map(async k=>{
   const m=MODELS[k]||{},o=man[k];let tpl=null,src='yerleşik';
   if(Assets.active(o)){tpl=await this.assets.model({file:o.file,height:o.height||m.h,yaw:o.yaw,wall:o.wall!=null?o.wall:m.wall,shadow:o.shadow!=null?o.shadow:(m.shadow||k in ENT_FIT)});src=o.file;}
   if(!tpl&&m.file){tpl=await this.assets.model({file:'models/'+m.file,height:m.h,wall:m.wall,shadow:!!m.shadow});src='yerleşik';}
   if(!tpl)return;
   tpl.holder.traverse(c=>{if(c.isMesh){const mt=c.material;if(mt&&mt.map)(this.modelTex||(this.modelTex=[])).push(mt.map);}});
   const nTips=(o&&o.flames)||m.tips;const tips=nTips?this._tipsFrom(tpl,nTips):[];
   this.models[k]={holder:tpl.holder,size:tpl.size,tips,skinned:tpl.skinned||m.skinned,anims:tpl.anims,src,tris:tpl.tris};
  }));
  if(this.models.spider)this._spiderClip();
 }
 // mum ucu: modelde "flame" adlı boş nesneler varsa onlar, yoksa geometriden en yüksek noktalar
 _tipsFrom(tpl,n){
  // holder sahnede değil ve kendi dönüşümü birim: dünya koordinatı = holder'ın yerel koordinatı (alev sprite'ları oraya eklenir)
  const H=tpl.holder;H.updateMatrixWorld(true);const named=[];
  H.traverse(o=>{if(/^(flame|alev)/i.test(o.name)&&!o.isMesh)named.push(o);});
  if(named.length)return named.slice(0,n).map(o=>o.getWorldPosition(new THREE.Vector3()));
  return this._tips(H,n,1);
 }
 /* karakterler: manifest.characters.keeper / silas (iskeletli GLB). Boy, yordamsal yedeğin boyuna eşitlenir: oyun ölçeği ve çarpışma aynı kalır. */
 async _loadCharacters(){
  const C=(this.manifest||{}).characters||{};
  const want=[['keeper',()=>this._keeperHeight()]];   // oyuncu karakteri (silas) ayrı yüklenir: engine/silas.js
  await Promise.all(want.map(async([k,hf])=>{const spec=C[k];if(!Assets.active(spec))return;
   // heightM: metre cinsinden boy (1 m = this._metre() oyun birimi); height: doğrudan oyun birimi; ikisi de yoksa yedek modelin boyu
   const h=spec.heightM?spec.heightM*this._metre():spec.height||hf();
   const tpl=await this.assets.model({file:spec.file,height:h,yaw:spec.yaw,shadow:true});if(!tpl)return;
   const clips={};for(const s of STATES){const n=(spec.clips||{})[s];clips[s]=n===null?null:findClip(tpl.anims,n,s);}
   if(!Object.values(clips).some(Boolean)){this.assets._err('animasyon',spec.file,'klip yok (Idle/Walk/Run/Chase/Attack beklenir)');}
   // kök hareket: oyunun kendi hareketi karakteri taşır; klipteki yatay kalça ilerlemesi (dönüşlerde Y dönüşü de) çıkarılır
   if(spec.rootMotion!==true){const done=new Map();for(const s of STATES){const c=clips[s];if(!c)continue;if(!done.has(c)){const cc=c.clone();inPlace(cc,s==='turnL'||s==='turnR');done.set(c,cc);}clips[s]=done.get(c);}}
   // yakalama: modelde Attack klibi yoksa iskeletten prosedürel bir klip üretilir (mikser içinde oynar, kemiklere elle yazılmaz)
   if(k==='keeper'&&!clips.attack&&spec.catch!==false&&!(spec.catch&&spec.catch.enabled===false)&&clips.idle){try{clips.attack=this._buildCatchClip(tpl,clips.idle,spec.catch||{});}catch(e){console.warn('yakalama klibi',e);}}
   const ch={tpl,spec,clips,src:spec.file,height:h,layers:null};
   // katmanlı arama/şüphelenme: bacaklar hızlı yürüyüşten (move), üst gövde kendi klibinden. move klibi yoksa tam klipler kullanılır.
   const info={...clips};
   if(k==='keeper'&&spec.layers!==false&&clips.move){ch.layers={};
    for(const s of ['search','suspicious'])if(clips[s]){const lo=splitClip(clips.move,false,s),up=splitClip(clips[s],true);ch.layers[s]={lower:lo,upper:up,src:clips.move.name};info[s]=lo;}}
   // devriyede durup çevreyi inceleme: bacaklar Idle (yerinde), üst gövde bakınma klibinden (rastgele bir anından başlar)
   if(k==='keeper'&&clips.look&&clips.idle){ch.layers=ch.layers||{};const lo=splitClip(clips.idle,false,'look'),up=splitClip(clips.look,true,'look');ch.layers.look={lower:lo,upper:up,src:clips.idle.name,rand:true};info.look=lo;}
   try{ch.info=this._clipInfo(tpl,info);}catch(e){ch.info={};console.warn('klip ölçümü',e);}
   if(k==='keeper'){try{ch.tips=this._candleTips(tpl,spec);}catch(e){ch.tips=[];console.warn('mum ucu',e);}}
   this.chars[k]=ch;}));
 }
 /* prosedürel yakalama klibi (2,5 sn). Taban poz Idle'ın ilk karesi; tüm kemikler için anahtar kare üretilir, böylece mikserde
    tek bir klip gibi karışır (Running'den 0,28 sn'de geçiş) ve prosedürel kemik hareketi mikserle çakışmaz. Kemikler adla bulunur
    (Mixamo: Spine/Spine1/Spine2/Neck/Head, Arm/ForeArm/Hand, parmaklar 1–3). Yönler model uzayında: ileri +z, yukarı +y.
      0,00 Idle → 0,30 hazırlık (hafif geriye, kollar yarıya) → 0,75 atılma (gövde Idle'a göre ~25° öne, kollar öne-yukarı, parmaklar açık)
      → 1,05 kavrama (pençe) → 2,5'e kadar titreyerek tutma. Bacaklar Idle'da kalır (koşma durur). */
 _buildCatchClip(tpl,idle,opt){
  const o=Assets.instance(tpl);let sk=null;o.traverse(n=>{if(n.isSkinnedMesh&&!sk)sk=n;});if(!sk)return null;
  const bones=sk.skeleton.bones,F=re=>bones.find(b=>re.test(b.name)),V3=THREE.Vector3,Q=THREE.Quaternion,D2R=Math.PI/180;
  const mix=new THREE.AnimationMixer(o),act=mix.clipAction(idle);act.play();mix.setTime(0);o.updateMatrixWorld(true);
  const base=new Map(bones.map(b=>[b,b.quaternion.clone()])),hips=F(/hips$/i),hipPos=hips?hips.position.clone():null;
  const oq=o.getWorldQuaternion(new Q()).invert(),oi=o.matrixWorld.clone().invert();
  const mq=b=>oq.clone().multiply(b.getWorldQuaternion(new Q()));                 // kemiğin model uzayı yönelimi
  const mp=b=>b.getWorldPosition(new V3()).applyMatrix4(oi);                       // kemiğin model uzayı konumu
  const pq=b=>b.parent&&b.parent.isBone?mq(b.parent):oq.clone().multiply(b.parent.getWorldQuaternion(new Q()));
  const rot=(b,Dq)=>{if(!b)return;const P=pq(b),L=P.clone().invert().multiply(Dq).multiply(P);b.quaternion.premultiply(L);b.updateMatrixWorld(true);};
  const rotAxis=(b,ax,deg)=>rot(b,new Q().setFromAxisAngle(ax.clone().normalize(),deg*D2R));
  const kid=b=>b&&b.children.find(c=>c.isBone);
  const aim=(b,dir,w)=>{const c=kid(b);if(!b||!c)return;const cur=mp(c).sub(mp(b)).normalize(),D=new Q().setFromUnitVectors(cur,dir.clone().normalize());rot(b,new Q().slerp(D,w));};
  const X=new V3(1,0,0);
  const S=[F(/spine$/i),F(/spine1$/i),F(/spine2$/i)],neck=F(/neck$/i),headB=F(/bone_019$/i)||F(/head$/i);
  const side=s=>({arm:F(new RegExp(s+'arm$','i')),fore:F(new RegExp(s+'forearm$','i')),hand:F(new RegExp(s+'hand$','i')),
   fingers:['Thumb','Index','Middle','Ring','Pinky'].map(f=>[1,2,3].map(i=>F(new RegExp(s+'hand'+f+i+'$','i'))).filter(Boolean))});
  const H={L:side('left'),R:side('right')};
  // avuç normali (elin kendi uzayında): sarkık kolda avuç bacağa bakar (sol el -x, sağ el +x)
  for(const [s,h] of Object.entries(H)){if(!h.hand)continue;const mid=F(new RegExp((s==='L'?'left':'right')+'handmiddle1$','i')),ix=F(new RegExp((s==='L'?'left':'right')+'handindex1$','i')),pk=F(new RegExp((s==='L'?'left':'right')+'handpinky1$','i'));
   const fd=mid?mp(mid).sub(mp(h.hand)).normalize():new V3(0,-1,0),sd=ix&&pk?mp(ix).sub(mp(pk)).normalize():new V3(0,0,1);let n=new V3().crossVectors(fd,sd).normalize();
   if(n.x*(s==='L'?-1:1)<0)n.negate();h.nLocal=n.applyQuaternion(mq(h.hand).invert());}
  const mir=(v,s)=>s==='L'?v.clone():new V3(-v.x,v.y,v.z);
  // parmak kıvırma: her eklem, kemik yönü × avuç normali ekseni çevresinde avuca doğru döner
  const curl=(h,deg,thumb)=>{h.fingers.forEach((ch,fi)=>{const k=fi===0?thumb:1;ch.forEach((b,j)=>{const n=h.nLocal.clone().applyQuaternion(mq(h.hand));const c=kid(b)||null;
    const dir=c?mp(c).sub(mp(b)).normalize():mp(b).sub(mp(b.parent)).normalize();const ax=new V3().crossVectors(dir,n);if(ax.lengthSq()<1e-6)return;rotAxis(b,ax,deg*k*[.75,1,.85][j]);});});};
  const pose=p=>{for(const b of bones)b.quaternion.copy(base.get(b));o.updateMatrixWorld(true);
   S.forEach((b,i)=>rotAxis(b,X,p.lean[i]));rotAxis(neck,X,p.neck);rotAxis(headB,X,p.head);
   for(const s of ['L','R']){const h=H[s];const j=p.j||0;
    aim(h.arm,mir(p.arm,s).add(new V3(0,j*(s==='L'?1:-.7),0)),p.w);aim(h.fore,mir(p.fore,s),p.w);aim(h.hand,mir(p.hand,s),p.w);
    if(h.hand)curl(h,p.curl,p.thumb);}
   return bones.map(b=>b.quaternion.clone());};
  const v=(x,y,z)=>new V3(x,y,z),C=opt.curl||55,L=opt.lean||1;
  const keys=[
   [0,   {lean:[0,0,0],neck:0,head:0,arm:v(.3,-1,0),fore:v(.3,-1,0),hand:v(.2,-1,0),w:0,curl:0,thumb:0}],
   [.30, {lean:[-2*L,-3*L,-2*L],neck:-4,head:-3,arm:v(.55,-.35,.75),fore:v(.35,.1,1),hand:v(.1,.1,1),w:.55,curl:-8,thumb:-.5}],
   [.75, {lean:[6*L,9*L,9*L],neck:5,head:-8,arm:v(.32,.38,1),fore:v(.06,.18,1),hand:v(-.05,.05,1),w:1,curl:-12,thumb:-.6}],
   [1.05,{lean:[7*L,10*L,10*L],neck:6,head:-10,arm:v(.22,.22,1),fore:v(-.06,.02,1),hand:v(-.1,-.35,1),w:1,curl:C,thumb:.55}]];
  // tutma: küçük titremeler (kemikli pençe sıkıyor)
  [[1.35,1],[1.65,-1],[1.95,1],[2.25,-1],[2.5,0]].forEach(([t,s])=>{const b=keys[3][1];keys.push([t,{...b,lean:b.lean.map(x=>x+s*1.2),neck:b.neck+s*1.5,head:b.head-s*2,arm:b.arm.clone().add(v(0,s*.04,0)),j:s*.03,curl:C+s*6}]);});
  const times=keys.map(k=>k[0]),vals=bones.map(()=>[]);
  for(const [,p] of keys){const qs=pose(p);qs.forEach((q,i)=>vals[i].push(q.x,q.y,q.z,q.w));}
  const tracks=bones.map((b,i)=>new THREE.QuaternionKeyframeTrack(b.name+'.quaternion',times,vals[i]));
  if(hips&&hipPos)tracks.push(new THREE.VectorKeyframeTrack(hips.name+'.position',[0,2.5],[...hipPos.toArray(),...hipPos.toArray()]));
  act.stop();mix.uncacheRoot(o);
  const clip=new THREE.AnimationClip('Catch_Procedural',2.5,tracks);clip.userData={once:true};return clip;
 }
 // oyun ölçeği: yedek Silas figürü 1,8 m kabul edilir (1 m ≈ 0,38 birim; tavan 1,75 birim ≈ 4,6 m)
 _metre(){if(!this._m)this._m=this._playerHeight()/1.8;return this._m;}
 /* her klip için: ayakların zemine göre kayması (bağlama pozuna göre) ve klibin doğal yürüme hızı (yere basan ayağın geriye kayma hızı).
    Bunlarla ayaklar zemine oturtulur ve oynatma hızı oyunun hızına eşitlenir (ayak kayması azalır). */
 _clipInfo(tpl,clips){
  const o=Assets.instance(tpl);let mesh=null;o.traverse(n=>{if(n.isSkinnedMesh&&!mesh)mesh=n;});if(!mesh)return {};
  const feet=mesh.skeleton.bones.filter(b=>/(toe|foot)/i.test(b.name)&&!/(end|top)/i.test(b.name));if(!feet.length)return {};
  const mix=new THREE.AnimationMixer(o),inv=new THREE.Matrix4(),v=new THREE.Vector3();
  const fp=()=>{o.updateMatrixWorld(true);inv.copy(o.matrixWorld).invert();return feet.map(f=>f.getWorldPosition(v).applyMatrix4(inv).clone());};
  mesh.skeleton.pose();const bind=Math.min(...fp().map(p=>p.y)),H=tpl.size.y,out={},seen=new Map();
  /* doğal hız: yere basan ayağın (en düşük noktasının 0,012·boy yakınındaki kareler) model köküne göre geriye kayma hızının ortancası.
     Kök hareketi çıkarılmış klipte bu, karakterin klipte kat ettiği gerçek hızdır. 120 örnek/sn. */
  const toes=feet.filter(b=>/toe/i.test(b.name)),F=toes.length?toes:feet;
  for(const s of Object.keys(clips)){const c=clips[s];if(!c)continue;if(seen.has(c)){out[s]=seen.get(c);continue;}
   mix.stopAllAction();const a=mix.clipAction(c);a.play();const N=Math.max(48,Math.round(c.duration*120)),S=F.map(()=>[]);let mn=1e9;
   for(let i=0;i<=N;i++){mix.setTime(c.duration*i/N);o.updateMatrixWorld(true);inv.copy(o.matrixWorld).invert();
    F.forEach((f,j)=>{f.getWorldPosition(v).applyMatrix4(inv);S[j].push([v.y,v.x,v.z]);});
    const P=fp();for(const p of P)mn=Math.min(mn,p.y);}
   a.stop();mix.uncacheAction(c);
   // td: sol ayağın yere değdiği anlar (0–1 arası klip fazı); geçişlerde adım fazını eşlemek için
   const vel=[],td=[];let steps=0;const dt=c.duration/N,jl=Math.max(0,F.findIndex(f=>/left/i.test(f.name)));
   S.forEach((T,j)=>{const m=Math.min(...T.map(p=>p[0])),lim=m+.012*H;let st0=T[0][0]<lim;
    for(let i=1;i<=N;i++){const st=T[i][0]<lim&&T[i-1][0]<lim;if(st)vel.push(Math.hypot(T[i][1]-T[i-1][1],T[i][2]-T[i-1][2])/dt);if(st&&!st0)steps++;st0=st;}
    // temas anı: histerezisli (girer < m+%2 boy, çıkar > m+%4 boy) ve iki temas arası en az klibin %15'i
    if(j===jl){let on=T[N][0]<m+.04*H;for(let i=0;i<=N;i++){const y=T[i][0];if(!on&&y<m+.02*H){on=true;const u=i/N;if(!td.length||u-td[td.length-1]>.15)td.push(u);}else if(on&&y>m+.04*H)on=false;}
     if(td.length>1&&td[0]+1-td[td.length-1]<.15)td.pop();}});
   vel.sort((x,y)=>x-y);const sp=vel.length?vel[vel.length>>1]:0;
   // ayak poz tablosu: 64 eşit aralıklı anda iki ayağın (sol önce) köke göre konumu, boya bölünmüş. Geçişlerde en yakın poz aranır.
   const ord=F.map((f,j)=>j).sort((a,b)=>(/left/i.test(F[a].name)?0:1)-(/left/i.test(F[b].name)?0:1)).slice(0,2),pose=[];
   for(let q=0;q<64;q++){const i=Math.round(q*N/64);pose.push(ord.flatMap(j=>[S[j][i][1]/H,S[j][i][0]/H,S[j][i][2]/H]));}
   const r={ground:clamp(bind-mn,-.08*H,.08*H),speed:sp,dur:c.duration,steps,td,pose,stepLen:sp*c.duration/Math.max(1,steps),name:c.name};out[s]=r;seen.set(c,r);}
  mix.stopAllAction();return out;
 }
 /* şamdan başındaki mum uçları: baş kemiğine (ve alt kemiklerine) bağlı köşelerden en yüksek bantta (boyun %6'sı) birbirinden ayrık tepeler.
    Gereğinden çok tepe varsa öndekiler (+Z) seçilir. manifest: candles (sayı), candleTips (elle [x,y,z], model birimi), headBone. */
 _candleTips(tpl,spec){
  let mesh=null;tpl.holder.traverse(n=>{if(n.isSkinnedMesh&&!mesh)mesh=n;});if(!mesh)return [];
  const bones=mesh.skeleton.bones,want=spec.headBone?String(spec.headBone).replace(/[\[\]\.:\/]/g,''):null;
  const hb=bones.findIndex(b=>want?b.name===want:/head$/i.test(b.name));if(hb<0)return [];
  const set=new Set();bones.forEach((b,i)=>{for(let p=b;p;p=p.parent)if(p===bones[hb]){set.add(i);break;}});
  const g=mesh.geometry,P=g.attributes.position,SI=g.attributes.skinIndex,SW=g.attributes.skinWeight;let tips;
  if(Array.isArray(spec.candleTips)&&spec.candleTips.length)tips=spec.candleTips.map(t=>t.slice(0,3));
  else{
   const pts=[];let top=-1e9,bot=1e9;
   for(let i=0;i<P.count;i++){const y=P.getY(i);bot=Math.min(bot,y);let w=0;for(let j=0;j<4;j++)if(set.has(SI.getComponent(i,j)))w+=SW.getComponent(i,j);if(w>.5){pts.push([P.getX(i),y,P.getZ(i)]);top=Math.max(top,y);}}
   const H=top-bot,band=top-H*.06,sep=H*.035;pts.sort((a,b)=>b[1]-a[1]);tips=[];
   for(const p of pts){if(p[1]<band)break;if(tips.every(t=>Math.hypot(t[0]-p[0],t[2]-p[2])>sep))tips.push(p);}
   tips.sort((a,b)=>b[2]-a[2]);tips=tips.slice(0,spec.candles||5);this._tipsAll=tips.length;
  }
  // köşe (model uzayı) → baş kemiği yerel uzayı: boneInverse · bindMatrix · v. Alev merkezi fitilin biraz üstünde.
  tpl.holder.updateMatrixWorld(true);const s=mesh.getWorldScale(new THREE.Vector3()).y/tpl.holder.getWorldScale(new THREE.Vector3()).y||1;
  const lift=.018/s,M=new THREE.Matrix4().multiplyMatrices(mesh.skeleton.boneInverses[hb],mesh.bindMatrix);
  return tips.map(t=>({bone:bones[hb].name,pos:new THREE.Vector3(t[0],t[1]+lift,t[2]).applyMatrix4(M)}));
 }
 _keeperHeight(){if(this._kh)return this._kh;const k=this._keeper(true);const b=new THREE.Box3().setFromObject(k.root);this._kh=b.max.y-b.min.y;return this._kh;}
 _playerHeight(){const b=new THREE.Box3().setFromObject(this.player);return b.max.y-Math.min(0,b.min.y);}
 /* duvar detayı GLB'leri: manifest.decor. Her biri bir ya da birkaç oda temasına bağlanır; "replaces" verilirse o yordamsal detayın yerine geçer. */
 async _loadDecorModels(){
  const list=((this.manifest||{}).decor||[]).filter(d=>Assets.active(d)&&d.key);this.decorModels={};
  await Promise.all(list.map(async d=>{const tpl=await this.assets.model({file:d.file,height:d.height,wall:true,shadow:d.shadow!==false,fit:d.height?null:{w:d.maxWidth||.9,h:d.maxHeight||1.4,d:d.maxDepth||.17}});
   if(!tpl)return;
   // derinlik sınırı: oyuncunun çarpışma yarıçapı .2, detay duvardan en çok .17 taşabilir (yürüme yollarını daraltmaz)
   const md=Math.min(d.maxDepth||.17,.17);if(tpl.size.z>md){const k=md/tpl.size.z;tpl.holder.scale.multiplyScalar(k);tpl.size.multiplyScalar(k);}
   if(d.flames)tpl.tips=this._tipsFrom(tpl,d.flames);
   this.decorModels[d.key]={tpl,spec:d};}));
 }
 /* mum uçları: modelin xz ızgarasında yerel en yüksek noktalar; alevler buraya konur */
 _tips(root,n,s){
  root.updateMatrixWorld(true);const pts=[];root.traverse(o=>{if(!o.isMesh)return;const p=o.geometry.attributes.position,v=new THREE.Vector3();for(let i=0;i<p.count;i+=3){v.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);pts.push(v.x,v.y,v.z);}});
  let mx=-1e9,mn=1e9,x0=1e9,x1=-1e9,z0=1e9,z1=-1e9;for(let i=0;i<pts.length;i+=3){mx=Math.max(mx,pts[i+1]);mn=Math.min(mn,pts[i+1]);x0=Math.min(x0,pts[i]);x1=Math.max(x1,pts[i]);z0=Math.min(z0,pts[i+2]);z1=Math.max(z1,pts[i+2]);}
  const G=28,cell=Math.max(x1-x0,z1-z0)/G,grid=new Map();
  for(let i=0;i<pts.length;i+=3){const gx=Math.floor((pts[i]-x0)/cell),gz=Math.floor((pts[i+2]-z0)/cell),k=gx+','+gz,o=grid.get(k);if(!o||pts[i+1]>o[1])grid.set(k,[pts[i],pts[i+1],pts[i+2],gx,gz]);}
  const cand=[];for(const v of grid.values()){let top=true;for(let dz=-2;dz<=2&&top;dz++)for(let dx=-2;dx<=2;dx++){if(!dx&&!dz)continue;const o=grid.get((v[3]+dx)+','+(v[4]+dz));if(o&&o[1]>v[1]){top=false;break;}}if(top&&v[1]>mn+(mx-mn)*.25)cand.push(v);}
  cand.sort((a,b)=>b[1]-a[1]);return cand.slice(0,n).map(v=>new THREE.Vector3(v[0],v[1]+.015*(mx-mn),v[2]));
 }
 inst(k){const m=this.models[k];if(!m)return null;const o=m.skinned?skClone(m.holder):m.holder.clone();o.userData.model=k;return o;}

 /* ---------- dünya ---------- */
 build(){
  const V=this.V;this.clearWorld();
  const {map,MW,MH,rooms,RW,WH}=V;this.WH=WH;
  const M=this.mats,W=this.world;
  // zemin ve tavan: tek düzlem, doku 2×2 karede bir tekrar eder
  const plane=(y,up,mat,tile)=>{const g=new THREE.PlaneGeometry(MW,MH);const uv=g.attributes.uv;for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*MW/tile,uv.getY(i)*MH/tile);const m=new THREE.Mesh(g,mat);m.rotation.x=up?-Math.PI/2:Math.PI/2;m.position.set(MW/2,y,MH/2);m.receiveShadow=true;W.add(m);return m;};
  const TX=(this.manifest||{}).textures||{},tl=k=>(this.texInfo[k]&&this.texInfo[k].kaynak==='manifest'&&TX[k].tile)||PBR[k].tile;
  this.floor=plane(0,true,M.floor,tl('floor'));this.ceil=plane(WH,false,M.ceil,tl('ceil'));
  // duvarlar: açık kareye bakan her yüz bir dörtgen; aynı malzemeler tek geometride birleşir
  const B=new Map(),bucket=k=>{let b=B.get(k);if(!b){b={p:[],n:[],u:[],i:[]};B.set(k,b);}return b;};
  const quad=(b,a,bb,c,d,n,uv)=>{const o=b.p.length/3;b.p.push(...a,...bb,...c,...d);for(let k=0;k<4;k++)b.n.push(...n);b.u.push(...uv);b.i.push(o,o+1,o+2,o,o+2,o+3);};
  const open=(x,y)=>x>=0&&y>=0&&x<MW&&y<MH&&map[y*MW+x]===0;
  const wallsGroup=new THREE.Group();this.walls=wallsGroup;W.add(wallsGroup);
  this.paintSlots=[];this.freeFaces=[];
  for(let ty=0;ty<MH;ty++)for(let tx=0;tx<MW;tx++){const t=map[ty*MW+tx];if(!t)continue;let any=false;
   for(const [dx,dy] of FACE){const nx=tx+dx,ny=ty+dy;if(!open(nx,ny))continue;any=true;
    const room=rooms[V.roomOf(nx+.5,ny+.5)],key=t===2?'wood':'w'+(room.ws||0),b=bucket(key);
    // yüzün köşeleri (sol-alt, sağ-alt, sağ-üst, sol-üst; yüze bakan kişiye göre)
    let x0,z0,x1,z1;if(dx===1){x0=x1=tx+1;z0=ty+1;z1=ty;}else if(dx===-1){x0=x1=tx;z0=ty;z1=ty+1;}else if(dy===1){z0=z1=ty+1;x0=tx;x1=tx+1;}else{z0=z1=ty;x0=tx+1;x1=tx;}
    const n=[dx,0,dy],ua=(dx?-dx*z0:dy*x0)/2,ub=(dx?-dx*z1:dy*x1)/2;
    quad(b,[x0,0,z0],[x1,0,z1],[x1,WH,z1],[x0,WH,z0],n,[ua,0,ub,0,ub,1,ua,1]);
    // süpürgelik ve tavan pervazı
    const tr=bucket('trim'),o1=.022,o2=.03,ex=dx*o1,ez=dy*o1,fx=dx*o2,fz=dy*o2;
    quad(tr,[x0+ex,0,z0+ez],[x1+ex,0,z1+ez],[x1+ex,.075,z1+ez],[x0+ex,.075,z0+ez],n,[0,0,1,0,1,1,0,1]);
    quad(tr,[x0,.075,z0],[x1,.075,z1],[x1+ex,.075,z1+ez],[x0+ex,.075,z0+ez],[0,1,0],[0,0,1,0,1,1,0,1]);
    quad(tr,[x0+fx,WH-.07,z0+fz],[x1+fx,WH-.07,z1+fz],[x1+fx,WH,z1+fz],[x0+fx,WH,z0+fz],n,[0,0,1,0,1,1,0,1]);
    quad(tr,[x0,WH-.07,z0],[x1,WH-.07,z1],[x1+fx,WH-.07,z1+fz],[x0+fx,WH-.07,z0+fz],[0,-1,0],[0,0,1,0,1,1,0,1]);
    // tablo/saat yeri: eski motordaki kural (wallVar + hash), kapı yüzü hariç
    const side=dx?0:1,isDoor=V.DOOR&&tx===V.DOOR.tx&&ty===V.DOOR.ty&&dy===1;
    if(t===1&&!isDoor&&V.wallVar(tx,ty,side)){const hv=((tx*73856093)^(ty*19349663)^(side*83492791))>>>0;this.paintSlots.push({x:(x0+x1)/2+dx*.004,z:(z0+z1)/2+dy*.004,dx,dy,clock:((hv>>>7)%5)===0,k:hv});}
    else if(t===1&&!isDoor)this.freeFaces.push({x:(x0+x1)/2,z:(z0+z1)/2,dx,dy,room:V.roomOf(nx+.5,ny+.5),k:((tx*2654435761)^(ty*40503)^(dx*7+dy*13))>>>0});
   }
   if(any)quad(bucket('cap'),[tx,WH,ty+1],[tx+1,WH,ty+1],[tx+1,WH,ty],[tx,WH,ty],[0,1,0],[0,0,1,0,1,1,0,1]);
  }
  for(const [k,b] of B){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.u,2));g.setIndex(b.i);g.computeBoundingSphere();
   const mat=k==='wood'?M.wood:k==='trim'?M.trim:k==='cap'?M.cap:M.walls[+k.slice(1)]||M.walls[0];const m=new THREE.Mesh(g,mat);m.receiveShadow=true;
   // duvarlar gölge düşürür: fener ışığı duvarın arkasındaki odaya sızmaz (önceden yalnız ahşap duvarlar düşürüyordu)
   m.castShadow=k!=='trim';wallsGroup.add(m);}
  // halılar
  for(const R of V.RUGS){const t=this._tex(R.c,true);t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;const m=new THREE.Mesh(new THREE.PlaneGeometry(R.w,R.h),new THREE.MeshStandardMaterial({map:t,roughness:.95,normalMap:M.floor.normalMap,normalScale:new THREE.Vector2(.4,.4)}));m.rotation.x=-Math.PI/2;m.position.set(R.x0+R.w/2,.004,R.y0+R.h/2);m.receiveShadow=true;W.add(m);}
  // kapı
  this.door=null;if(V.DOOR){const g=new THREE.PlaneGeometry(V.DOOR_W,V.DOOR_H);g.translate(0,V.DOOR_H/2,0);const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({transparent:true,alphaTest:.4,roughness:.85}));m.position.set(V.DOOR.tx+.5,0,V.DOOR.ty+1.006);m.receiveShadow=true;W.add(m);this.door=m;this.doorState=null;}
  // tablolar ve duvar saatleri
  this.props=[];
  // saat görseli sabit: dokusu ve malzemesi bir kez kurulur, bölümler arasında paylaşılır (_sharedRes)
  const clockImg=V.S.wclock;if(clockImg&&(!this._clockMat||this._clockMat.map.image!==clockImg)){const t=this._tex(clockImg,true);t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;this._clockMat=new THREE.MeshStandardMaterial({map:t,transparent:true,alphaTest:.4,roughness:.6});}
  const clockMat=clockImg?this._clockMat:null;
  for(const s of this.paintSlots){let o;
   if(s.clock&&clockMat){const h=V.CLOCK_H*.62,w=h*clockImg.width/clockImg.height;const g=new THREE.PlaneGeometry(w,h);o=new THREE.Mesh(g,clockMat);o.position.y=.4+h/2;}
   else{o=this.inst(PAINTS[s.k%PAINTS.length]);if(!o)continue;o.position.y=.48;}
   o.position.x=s.x;o.position.z=s.z;o.rotation.y=Math.atan2(s.dx,s.dy);o.traverse(c=>{if(c.isMesh)c.castShadow=false;});W.add(o);this.props.push(o);}
  // avizeler
  for(const c of V.CHANDS){const o=this.inst('chandelier');if(!o)continue;o.position.set(c.x,WH-this.models.chandelier.size.y,c.y);o.rotation.y=c.v*.4;this._flames(o,this.models.chandelier.tips,.07);W.add(o);this.props.push(o);o.userData.ceil=true;}
  this._decor();
  this.ents.clear();this.built=true;this.lastView=null;
  this.player.visible=false;W.add(this.player);
  for(const t of this.texCache.values())t.needsUpdate=true;
  // eski dünyanın kaynakları burada değil, yeni dünyanın ilk karesinden sonra bırakılır (render → _flushStale)
 }
 /* kaynak yaşam döngüsü: eski dünyanın malzeme ve dokuları toplanır (this._stale). build() yeni dünyayı kurduktan sonra
    yeni dünyada kullanılmayan ve ortak önbelleklerde (motor malzemeleri, doku önbelleği, model şablonları) olmayanlar dispose edilir.
    Böylece ortak dokular silinip yeniden yüklenmez; her bölümde üretilenler (halı, saat, ayna çatlağı, temas lekesi malzemesi,
    bekçi alev malzemesi…) birikmez. İskeletli kopyaların kemik dokusu ve AnimationMixer önbellekleri de burada bırakılır. */
 clearWorld(){
  const W=this.world,old=this._stale||new Set();
  for(const c of [...W.children]){W.remove(c);if(c===this.player)continue;
   c.traverse(o=>{if(o.geometry&&!o.userData.shared&&!this._isModelGeo(o))o.geometry.dispose();
    if(o.isSkinnedMesh&&o.skeleton)o.skeleton.dispose();this._collectRes(o,old);});}
  this._stale=old;
  // aynaların PMREM yansıma hedefleri (_updateMirrors) bölümle birlikte bırakılır
  for(const c of this.cubeRTs||[])c.dispose();this.cubeRTs=[];this.mirrors=[];
  for(const m of this.mixers)if(m!==this.playerMixer){m.stopAllAction();m.uncacheRoot(m.getRoot());}
  if(this.V&&this.V.ghostSpeed)this.V.ghostSpeed=null;
  if(this.V&&this.V.catchScene)this.V.catchScene=null;this.catchK=null;
  this.ents.clear();this.mixers=this.mixers.filter(m=>m===this.playerMixer);this.built=false;this.ghostObjs=[];this.pirl=null;this.wisps=[];
 }
 _collectRes(o,set){const ms=o.material?(Array.isArray(o.material)?o.material:[o.material]):[];
  for(const m of ms){if(!m)continue;set.add(m);for(const k in m){const v=m[k];if(v&&v.isTexture&&!v.isRenderTargetTexture)set.add(v);}
   if(m.uniforms)for(const u of Object.values(m.uniforms)){const v=u&&u.value;if(v&&v.isTexture&&!v.isRenderTargetTexture)set.add(v);}}}
 // ortak (kalıcı) kaynaklar: bölümler arasında yeniden kullanılır, dispose edilmez
 _sharedRes(){const S=new Set(),addM=m=>{if(!m)return;if(Array.isArray(m)){m.forEach(addM);return;}if(m.isTexture){S.add(m);return;}if(m.isMaterial)this._collectRes({material:m},S);};
  for(const v of Object.values(this.mats||{}))addM(v);for(const t of this.texCache.values())S.add(t);
  for(const x of [this.env,this._blob,this._rag,this._wax,this.cookieTex,this._clockMat])addM(x);for(const m of Object.values(this._bm||{}))addM(m);
  const tpl=h=>h&&h.traverse(o=>this._collectRes(o,S));
  for(const m of Object.values(this.models||{}))tpl(m.holder);for(const d of Object.values(this.decorModels||{}))tpl(d.tpl&&d.tpl.holder);
  for(const c of Object.values(this.chars||{}))tpl(c.tpl&&c.tpl.holder);if(this.player)this.player.traverse(o=>this._collectRes(o,S));
  if(this.silas){tpl(this.silas.tpl.holder);tpl(this.silas.ttpl&&this.silas.ttpl.holder);if(this.silas.lensTex)S.add(this.silas.lensTex);}
  if(this.fpLamp)this.fpLamp.traverse(o=>this._collectRes(o,S));return S;}
 /* Yeni dünyanın ilk karesinden sonra çağrılır. O anda bekçi, varlıklar ve ışık hüzmesi gibi ilk karede kurulan nesneler de
    sahnededir. Önce bütün sahne ana çizim hedefi bağlıyken derlenir (görüş dışındaki nesneler de), sonra eski dünya bırakılır.
    Böylece iki bölümün ortak shader programları sayaçlarını kaybetmez; silinip yeniden derlenmez. Eskiden bırakma build()'in
    sonundaydı ve her bölümde ~10 program (gölge derinlik programları dahil) silinip ilk karede yeniden derleniyordu. */
 _flushStale(){if(!this._stale)return 0;const R=this.R,t0=R.getRenderTarget();
  try{R.setRenderTarget(this.retro?this.rt:this.hdr);R.compile(this.scene,this.cam);}catch(e){console.warn('derleme',e);}finally{R.setRenderTarget(t0);}
  return this._disposeStale();}
 _disposeStale(){if(!this._stale)return 0;const live=this._sharedRes();this.world.traverse(o=>this._collectRes(o,live));let n=0;
  const gone=new Set();for(const r of this._stale)if(!live.has(r)){r.dispose();gone.add(r);n++;}this._stale=null;this.lastDisposed=n;
  // bırakılan dokular kalite/retro listesinden de çıkar (yoksa halı ve saat tuvalleri JS tarafında her bölümde birikiyordu)
  if(this.worldTex&&gone.size)this.worldTex=this.worldTex.filter(t=>!gone.has(t));return n;}
 _isModelGeo(o){let p=o;while(p){if(p.userData&&p.userData.model)return true;p=p.parent;}return false;}
 _flames(parent,tips,size){for(const t of tips){const s=new THREE.Sprite(this.mats.flame);s.position.copy(t);s.scale.setScalar(size/parent.scale.x);s.userData.flame=Math.random()*9;s.renderOrder=2;parent.add(s);}}

 /* ---------- çevre detayları: çatlak aynalar, raflar, kitaplıklar, aplikler, devrilmiş çerçeveler, köşe ağları ----------
    Hepsi görsel: duvara yaslıdır ve duvardan en çok 0,17 birim taşar (oyuncunun çarpışma yarıçapı 0,2).
    Yani yürüyüşü, çarpışmayı, görev ve saklanma yerlerini değiştirmez. Yerleşim haritadan türetilir, her bölümde aynı kalır. */
 _decor(){
  const V=this.V,Q=this.q,M=this.mats,W=this.world;this.mirrors=[];
  if(!M.darkWood)return;
  const rnd=k=>(Math.imul(k|0,2654435761)>>>0)/4294967296;
  const busy=[];for(const e of V.ents)busy.push([e.x,e.y]);for(const L of V.LIGHTS)busy.push([L.x,L.y]);for(const s of this.paintSlots)busy.push([s.x,s.z]);
  if(V.DOOR)busy.push([V.DOOR.tx+.5,V.DOOR.ty+1]);
  const free=(x,z,r)=>busy.every(b=>Math.hypot(b[0]-x,b[1]-z)>r);
  const byRoom=new Map();for(const f of this.freeFaces){if(!byRoom.has(f.room))byRoom.set(f.room,[]);byRoom.get(f.room).push(f);}
  this.roomThemes=[];const DM=this.decorModels||{};this.decorStats={glb:0,yedek:0};
  for(const [rid,faces] of byRoom){
   // oda kimliği: duvar stili temayı seçer. Temaya bağlı GLB'ler o odanın detay havuzuna girer.
   const room=V.rooms[rid],th=THEMES[((room&&room.ws)||0)%THEMES.length];this.roomThemes[rid]=th.id;
   const glbKeys=Object.keys(DM).filter(k=>{const t=DM[k].spec.themes;return !t||!t.length||t.includes(th.id);});
   const pool=[...th.kinds,...glbKeys.filter(k=>!DM[k].spec.replaces)];
   faces.sort((a,b)=>a.k-b.k);let n=0;const want=Math.round(5*Q.decor*th.want);
   for(const f of faces){if(n>=want)break;if(!free(f.x,f.z,1.05))continue;
    let kind=pool[(f.k>>>5)%pool.length];
    // GLB öncelikli: bu türün yerine geçen bir model varsa (replaces) o kullanılır
    const rep=glbKeys.find(k=>DM[k].spec.replaces===kind);if(rep)kind=rep;
    const o=DM[kind]?this._placeModel(DM[kind].tpl,DM[kind].spec):this._decorItem(kind,f.k);if(!o)continue;
    if(DM[kind])this.decorStats.glb++;else{this.decorStats.yedek++;if(kind==='bookcase'){const c=this._contact(o,.66,.3,.55);if(c)c.position.z=.09;}}
    o.position.set(f.x+f.dx*.003,0,f.z+f.dy*.003);o.rotation.y=Math.atan2(f.dx,f.dy);W.add(o);this.props.push(o);busy.push([f.x,f.z]);n++;
    if(o.userData.glass)this.mirrors.push({glass:o.userData.glass,x:f.x+f.dx*.12,z:f.z+f.dy*.12,done:false});}
  }
  // köşe ağları: tavan köşelerine, farklı boyda
  if(this.models.web){const ws=this.models.web.size;
   for(const r of V.rooms){const x0=r.rx*V.RW+1,y0=r.ry*V.RW+1,x1=x0+V.RW-1,y1=y0+V.RW-1;
    [[x0,y0],[x1,y0],[x0,y1],[x1,y1]].forEach(([cx,cy],i)=>{
     if(rnd(r.id*31+i*7+3)>.5*Q.decor)return;
     if(V.ents.some(e=>e.type==='web'&&Math.hypot(e.x-cx,e.y-cy)<1.6))return;
     const ix=cx===x0?1:-1,iy=cy===y0?1:-1,o=this.inst('web'),s=.65+rnd(r.id*5+i)*.55,dd=ws.z/2*.72*s;o.scale.multiplyScalar(s);
     o.position.set(cx+ix*dd,this.WH-ws.y*s-.02,cy+iy*dd);o.rotation.y=Math.atan2(ix,iy);o.userData.ceil=true;W.add(o);this.props.push(o);});}}
 }
 _decorItem(kind,k){
  const M=this.mats,g=new THREE.Group(),R=i=>(Math.imul((k+i*977)|0,2246822519)>>>0)/4294967296;
  const box=(w,h,d,mat,x,y,z,rx,rz)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);m.position.set(x,y,z);if(rx)m.rotation.x=rx;if(rz)m.rotation.z=rz;m.castShadow=m.receiveShadow=true;g.add(m);return m;};
  const books=(x0,x1,y,depth,n,lean)=>{const cols=['#3b2a22','#2a3430','#4a2826','#262b38','#55462f','#1e1d20','#3d3328'];let x=x0;
   for(let i=0;i<n&&x<x1-.03;i++){const w=.022+R(i)*.022,h=.11+R(i+9)*.08,mat=this._bookMat(cols[(k+i)%cols.length]);
    const tilt=lean&&i===n-1?.35:0;const b=box(w,h,depth*(.75+R(i+3)*.2),mat,x+w/2,y+h/2,depth/2+.004,0,tilt);if(tilt)b.position.x+=h*.15;x+=w+.002;if(R(i+21)>.82)x+=.04;}};
  if(kind==='mirror'){
   const w=.34,h=.5,y=.86,f=.035,gilt=M.brass;
   box(w+f*2,f,.03,gilt,0,y+h/2+f/2,.015);box(w+f*2,f,.03,gilt,0,y-h/2-f/2,.015);box(f,h,.03,gilt,-w/2-f/2,y,.015);box(f,h,.03,gilt,w/2+f/2,y,.015);
   box(w,h,.008,M.darkWood,0,y,.006);
   const crack=this._crackTex(k);
   const glass=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshStandardMaterial({color:'#d4d8dc',metalness:.95,roughness:.06,roughnessMap:crack.rough,envMap:this.env,envMapIntensity:1.6}));glass.position.set(0,y,.012);g.add(glass);
   const lines=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshStandardMaterial({map:crack.lines,transparent:true,roughness:.4,metalness:.3,depthWrite:false}));lines.position.set(0,y,.013);g.add(lines);
   g.userData.glass=glass;
  }else if(kind==='shelf'){
   const y=.92;box(.58,.022,.15,M.darkWood,0,y,.075);for(const x of [-.22,.22])box(.02,.09,.11,M.brass,x,y-.055,.055);books(-.27,.27,y+.011,.13,9,true);
   const jar=new THREE.Mesh(new THREE.CylinderGeometry(.03,.03,.09,14),new THREE.MeshStandardMaterial({color:'#6a7a70',roughness:.15,metalness:0,transparent:true,opacity:.55,envMap:this.env}));jar.position.set(.2,y+.056,.07);g.add(jar);
  }else if(kind==='bookcase'){
   const W=.62,H=1.12,D=.16,mat=M.darkWood;
   box(.025,H,D,mat,-W/2,H/2,D/2);box(.025,H,D,mat,W/2,H/2,D/2);box(W+.025,.03,D+.01,mat,0,H,D/2);box(W,H,.012,mat,0,H/2,.006);box(W+.025,.05,D,mat,0,.025,D/2);
   [.3,.56,.82].forEach((y,i)=>{const broken=i===1&&R(40)>.55;box(W-.02,.018,D-.01,mat,0,y-(broken?.03:0),D/2,0,broken?.1:0);if(!broken)books(-W/2+.03,W/2-.03-R(i+50)*.2,y+.009,D-.03,14,i===2);});
  }else if(kind==='sconce'){
   const y=1.02;box(.07,.13,.012,M.brass,0,y,.006);
   const arm=new THREE.Mesh(new THREE.TorusGeometry(.06,.007,6,14,Math.PI),M.brass);arm.rotation.y=Math.PI/2;arm.position.set(0,y-.02,.062);g.add(arm);
   const cup=new THREE.Mesh(new THREE.CylinderGeometry(.028,.015,.022,14),M.brass);cup.position.set(0,y+.05,.12);g.add(cup);
   const ch=.05+R(2)*.06,c=new THREE.Mesh(new THREE.CylinderGeometry(.013,.014,ch,12),this._waxMat());c.position.set(0,y+.06+ch/2,.12);g.add(c);
   if(R(5)>.3){const s=new THREE.Sprite(this.mats.flame);s.position.set(0,y+.075+ch,.12);s.scale.setScalar(.045);s.userData.flame=R(7)*9;s.renderOrder=2;g.add(s);}
  }else if(kind==='frame'){
   // duvardan düşmüş, yere dayalı eski çerçeve
   const w=.44,h=.32,fr=new THREE.Group();const gilt=M.brass;
   for(const [bw,bh,x,y] of [[w,.03,0,h/2],[w,.03,0,-h/2],[.03,h,-w/2,0],[.03,h,w/2,0]]){const m=new THREE.Mesh(new THREE.BoxGeometry(bw,bh,.025),gilt);m.position.set(x,y,0);m.castShadow=true;fr.add(m);}
   const cv=new THREE.Mesh(new THREE.PlaneGeometry(w-.03,h-.03),new THREE.MeshStandardMaterial({color:'#1a1512',roughness:.9}));cv.position.z=.005;fr.add(cv);
   fr.position.set((R(3)-.5)*.3,h/2*.96,.075);fr.rotation.x=-.24;fr.rotation.z=(R(4)-.5)*.08;g.add(fr);
  }
  return g;
 }
 /* yeniden kullanılabilir yerleştirme: model şablonundan bir kopya. Ön yüzü +Z, arka yüzü z=0 (duvar). spec.y: duvara asılı
    modelin alt kenar yüksekliği (0 = yerde). Alev noktaları, temas gölgesi ve gölge ayarı burada eklenir. */
 _placeModel(tpl,spec){
  const g=new THREE.Group(),o=Assets.instance(tpl);o.userData.model='decor';g.add(o);o.position.y=spec.y||0;
  if(tpl.tips&&tpl.tips.length)this._flames(o,tpl.tips,spec.flameSize||.045);
  if(!spec.y){const c=this._contact(g,tpl.size.x,Math.max(tpl.size.z,.1)*1.6,.5);if(c)c.position.z=tpl.size.z/2;}
  if(tpl.skinned&&tpl.anims.length){const mx=new THREE.AnimationMixer(o);mx.clipAction(tpl.anims[0]).play();this.mixers.push(mx);g.userData.mixer=mx;}
  return g;
 }
 _bookMat(c){this._bm=this._bm||{};return this._bm[c]||(this._bm[c]=new THREE.MeshStandardMaterial({color:c,roughness:.82,metalness:0}));}
 _waxMat(){return this._wax||(this._wax=new THREE.MeshStandardMaterial({color:'#d9cfb6',roughness:.55,emissive:'#3a2508',emissiveIntensity:.25}));}
 /* ayna çatlağı: çarpma noktasından ışınsal kırıklar, birkaç halka ve düşmüş bir parça */
 _crackTex(seed){
  const W=256,H=376,lc=document.createElement('canvas'),rc=document.createElement('canvas');lc.width=rc.width=W;lc.height=rc.height=H;
  const x=lc.getContext('2d'),r=rc.getContext('2d');let s=seed>>>0;const rand=()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};
  r.fillStyle='#0d0d0d';r.fillRect(0,0,W,H);
  const cx=W*(.3+rand()*.4),cy=H*(.25+rand()*.45),rays=[];
  // kopmuş parça
  const a0=rand()*6.28,a1=a0+.5+rand()*.5,d0=40+rand()*30,d1=d0+60+rand()*60;x.fillStyle='rgba(10,8,7,1)';x.beginPath();x.moveTo(cx+Math.cos(a0)*d0,cy+Math.sin(a0)*d0);x.lineTo(cx+Math.cos(a0)*d1,cy+Math.sin(a0)*d1);x.lineTo(cx+Math.cos(a1)*d1*.9,cy+Math.sin(a1)*d1*.9);x.lineTo(cx+Math.cos(a1)*d0,cy+Math.sin(a1)*d0);x.closePath();x.fill();
  const n=11+Math.floor(rand()*6);
  for(let i=0;i<n;i++){let a=i/n*6.28+rand()*.3,px=cx,py=cy;const len=120+rand()*200,pts=[[px,py]];for(let d=0;d<len;d+=12+rand()*16){a+=(rand()-.5)*.35;px+=Math.cos(a)*14;py+=Math.sin(a)*14;pts.push([px,py]);}rays.push(pts);}
  const stroke=(ctx,col,w)=>{ctx.strokeStyle=col;ctx.lineWidth=w;for(const p of rays){ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);for(const q of p)ctx.lineTo(q[0],q[1]);ctx.stroke();}
   for(let k=1;k<4;k++){const rr=k*26+rand()*10;ctx.beginPath();for(let a=0;a<6.3;a+=.4+rand()*.3){const q=rr*(1+(rand()-.5)*.25);ctx.lineTo(cx+Math.cos(a)*q,cy+Math.sin(a)*q);}ctx.stroke();}};
  stroke(x,'rgba(0,0,0,.6)',2.6);stroke(x,'rgba(235,240,245,.8)',1.1);stroke(r,'#d8d8d8',3);
  x.fillStyle='rgba(230,235,240,.25)';x.beginPath();x.arc(cx,cy,5,0,6.3);x.fill();
  const lines=new THREE.CanvasTexture(lc);lines.colorSpace=THREE.SRGBColorSpace;lines.anisotropy=this.aniso;const rough=new THREE.CanvasTexture(rc);
  return {lines,rough};
 }
 /* aynalar: oyuncu yaklaşınca bir kez çevrenin küp haritasını çeker (statik yansıma; oyuncu ve bekçi yansımaz) */
 _updateMirrors(){
  if(!this.mirrors||!this.q.env||this.retro)return;const P=this.V.P;
  for(const m of this.mirrors){if(m.done||Math.hypot(m.x-P.x,m.z-P.y)>4.5)continue;
   const crt=new THREE.WebGLCubeRenderTarget(128,{type:THREE.HalfFloatType,generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter});
   const cc=new THREE.CubeCamera(.05,14,crt);cc.position.set(m.x,.86,m.z);this.scene.add(cc);
   const hi=this.hemi.intensity,vis=[];this.hemi.intensity=hi*3.5+.5;for(const o of [this.beam,this.dust,this.player,this.fpLamp])if(o){vis.push([o,o.visible]);o.visible=false;}
   for(const go of this.ghostObjs||[]){vis.push([go.root,go.root.visible]);go.root.visible=false;}
   m.glass.visible=false;cc.update(this.R,this.scene);m.glass.visible=true;this.hemi.intensity=hi;for(const [o,v] of vis)o.visible=v;this.scene.remove(cc);
   // küp yansıma burada PMREM'e çevrilir (Three.js'nin içeride yaptığı dönüşümün aynısı, aynı görüntü). Hedef motorda kalır ve
   // bölüm kapanınca dispose edilir. Küp hedefin işi biter, hemen bırakılır. (Küp dokuyu doğrudan envMap yapınca Three r160
   // kendi PMREM hedefini üretir ve onu hiç bırakmaz: her bölümde 384×512'lik bir hedef GPU'da kalıyordu.)
   const pm=this._pmrem||(this._pmrem=new THREE.PMREMGenerator(this.R)),env=pm.fromCubemap(crt.texture);crt.dispose();
   m.glass.material.envMap=env.texture;m.glass.material.needsUpdate=true;m.done=true;(this.cubeRTs=this.cubeRTs||[]).push(env);break;}
 }

 /* ---------- yansıma ortamı, fener deseni, son işlem ---------- */
 _envMap(){
  // metal yüzeyler (fener, pirinç, ayna) için küçük bir "oda": karanlık duvarlar, iki sıcak mum, bir soğuk ay penceresi
  const pm=new THREE.PMREMGenerator(this.R),s=new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.BoxGeometry(6,3,6),new THREE.MeshBasicMaterial({color:'#100e10',side:THREE.BackSide})));
  const add=(c,x,y,z,w,h,ry)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:c,side:THREE.DoubleSide}));m.position.set(x,y,z);m.rotation.y=ry||0;s.add(m);};
  add(new THREE.Color(3.2,2.2,1.3),-2.9,.2,.6,.2,.3,Math.PI/2);add(new THREE.Color(2.6,1.9,1.15),1.4,1.0,-2.9,.25,.3);
  add(new THREE.Color(.55,.68,1.05),2.9,.6,-.5,.9,1.3,-Math.PI/2);
  const fl=new THREE.Mesh(new THREE.PlaneGeometry(6,6),new THREE.MeshBasicMaterial({color:'#1d1610'}));fl.rotation.x=-Math.PI/2;fl.position.y=-1.45;s.add(fl);
  this.env=pm.fromScene(s,.02).texture;pm.dispose();
 }
 _cookie(){
  // gaz/yağ lambası reflektörünün desen haritası: sıcak merkez, hafif halkalar, camdaki kusurlar, yumuşak dış kenar
  const c=document.createElement('canvas');c.width=c.height=256;const x=c.getContext('2d'),g=x.createRadialGradient(128,128,0,128,128,128);
  // merkez artık düz (önceden tam beyaz bir sıcak nokta yakın yüzeyleri patlatıyordu); enerji daha geniş alana yayılır
  g.addColorStop(0,'#e4e0da');g.addColorStop(.22,'#e8e4dd');g.addColorStop(.38,'#f0ece6');g.addColorStop(.5,'#cfc9c0');g.addColorStop(.68,'#8f887f');g.addColorStop(.85,'#35312d');g.addColorStop(1,'#000000');
  x.fillStyle=g;x.fillRect(0,0,256,256);
  x.globalAlpha=.022;for(let i=0;i<6;i++){x.strokeStyle=i%2?'#000':'#fff';x.lineWidth=2+i;x.beginPath();x.arc(128,128,26+i*16,0,Math.PI*2);x.stroke();}
  x.globalAlpha=.05;for(let i=0;i<46;i++){x.fillStyle='#000';x.beginPath();x.arc(128+(Math.random()-.5)*160,128+(Math.random()-.5)*160,1+Math.random()*3.5,0,Math.PI*2);x.fill();}
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
 }
 _cinePass(){
  // sahne doğrusal HDR olarak (kalite basamağının MSAA örneğiyle) çizilir; bu geçiş ton eşleme ve renk dengesini yapar
  // derinlik dokusu MSAA çözümlemesiyle birlikte kopyalanır: SSAO bunu okur
  this.hdr=new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType,samples:4,depthBuffer:true});
  this.hdr.depthTexture=new THREE.DepthTexture(4,4);this.hdr.depthTexture.type=THREE.UnsignedIntType;
  const VS=`varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`;
  const half=()=>new THREE.WebGLRenderTarget(4,4,{depthBuffer:false,type:THREE.UnsignedByteType});
  const hdrHalf=()=>new THREE.WebGLRenderTarget(4,4,{depthBuffer:false,type:THREE.HalfFloatType});
  this.aoA=half();this.aoB=half();this.blA=hdrHalf();this.blB=hdrHalf();
  for(const t of [this.aoA,this.aoB,this.blA,this.blB])t.texture.minFilter=t.texture.magFilter=THREE.LinearFilter;
  this.fsScene=new THREE.Scene();this.fsQuad=new THREE.Mesh(new THREE.PlaneGeometry(2,2));this.fsQuad.frustumCulled=false;this.fsScene.add(this.fsQuad);
  /* SSAO: yarım çözünürlük. Derinlikten görünüm uzayı konumu, türevden yüzey normali; sarmal örnekleme (4×4 sabit desen, rastgele gren yok).
     Yalnız yakındaki girinti/köşe kararır (yarıçap ~0,35 birim), uzakta söner. Sonra derinliğe duyarlı 4×4 bulanıklık deseni yok eder. */
  this.aoMat=new THREE.ShaderMaterial({defines:{N:12},uniforms:{tDepth:{value:null},uPi:{value:new THREE.Matrix4()},uP:{value:new THREE.Matrix4()},uRes:{value:new THREE.Vector2(1,1)},uR:{value:.38},uI:{value:5.5}},
   vertexShader:VS,fragmentShader:`uniform sampler2D tDepth;uniform mat4 uPi,uP;uniform vec2 uRes;uniform float uR,uI;varying vec2 vUv;
    vec3 vp(vec2 uv){float d=texture2D(tDepth,uv).x;vec4 c=uPi*vec4(uv*2.-1.,d*2.-1.,1.);return c.xyz/c.w;}
    void main(){float d=texture2D(tDepth,vUv).x;if(d>=.99999){gl_FragColor=vec4(1.);return;}
     vec3 p=vp(vUv);vec3 n=normalize(cross(dFdx(p),dFdy(p)));if(dot(n,p)>0.)n=-n;
     vec2 f=mod(floor(gl_FragCoord.xy),4.);float ang=(f.x*4.+f.y)*0.3927+mod(f.x+f.y,2.)*1.57;
     float sr=uR*uP[1][1]/max(-p.z,.05)*.5;float occ=0.;
     for(int i=0;i<N;i++){float fi=float(i);float a=ang+fi*2.39996,r=(fi+.5)/float(N);
      vec2 o=vec2(cos(a),sin(a))*r*sr;o.x*=uRes.y/uRes.x;vec3 q=vp(vUv+o);vec3 v=q-p;float vv=dot(v,v);
      float fall=max(0.,1.-vv/(uR*uR*2.));occ+=max(0.,dot(v,n)-.012*-p.z)/(vv+.02)*fall;}
     float ao=1.-clamp(occ*uI*uR*.9/float(N),0.,1.);ao=mix(1.,ao,1.-smoothstep(6.,11.,-p.z));gl_FragColor=vec4(ao,ao,ao,1.);}`});
  this.aoBlurMat=new THREE.ShaderMaterial({uniforms:{tAO:{value:null},tDepth:{value:null},uTx:{value:new THREE.Vector2(1,1)},uN:{value:.03},uF:{value:60}},vertexShader:VS,
   fragmentShader:`uniform sampler2D tAO,tDepth;uniform vec2 uTx;uniform float uN,uF;varying vec2 vUv;
    float lz(vec2 uv){float d=texture2D(tDepth,uv).x*2.-1.;return 2.*uN*uF/(uF+uN-d*(uF-uN));}
    void main(){float z0=lz(vUv),s=0.,w=0.;for(int x=-2;x<2;x++)for(int y=-2;y<2;y++){vec2 uv=vUv+(vec2(float(x),float(y))+.5)*uTx;float k=1./(1.+abs(lz(uv)-z0)*24.);s+=texture2D(tAO,uv).r*k;w+=k;}
     float a=s/w;gl_FragColor=vec4(a,a,a,1.);}`});
  /* bloom (kontrollü): yalnız gerçekten parlak kaynaklar (alevler, fener camı, sıcak mum ucu) eşik üstünde kalır; yüzeyler parlamaz.
     Yarım çözünürlükte eşik + iki yönlü 9 dokunuşlu Gauss. */
  this.bpMat=new THREE.ShaderMaterial({uniforms:{tD:{value:null},uTh:{value:1.6},uTx:{value:new THREE.Vector2(1,1)}},vertexShader:VS,
   fragmentShader:`uniform sampler2D tD;uniform float uTh;uniform vec2 uTx;varying vec2 vUv;
    void main(){vec3 c=(texture2D(tD,vUv+uTx*vec2(-.5,-.5)).rgb+texture2D(tD,vUv+uTx*vec2(.5,-.5)).rgb+texture2D(tD,vUv+uTx*vec2(-.5,.5)).rgb+texture2D(tD,vUv+uTx*vec2(.5,.5)).rgb)*.25;
     float l=max(c.r,max(c.g,c.b));float k=clamp((l-uTh)/(l*.6+1e-3),0.,1.);gl_FragColor=vec4(min(c*k,vec3(8.)),1.);}`});
  this.blurMat=new THREE.ShaderMaterial({uniforms:{tD:{value:null},uDir:{value:new THREE.Vector2(1,0)}},vertexShader:VS,
   fragmentShader:`uniform sampler2D tD;uniform vec2 uDir;varying vec2 vUv;
    void main(){vec3 c=texture2D(tD,vUv).rgb*.227;c+=(texture2D(tD,vUv+uDir*1.385).rgb+texture2D(tD,vUv-uDir*1.385).rgb)*.316;c+=(texture2D(tD,vUv+uDir*3.231).rgb+texture2D(tD,vUv-uDir*3.231).rgb)*.07;gl_FragColor=vec4(c,1.);}`});
  this.cineScene=new THREE.Scene();
  this.cineMat=new THREE.ShaderMaterial({uniforms:{tD:{value:this.hdr.texture},tAO:{value:null},tBl:{value:null},uAO:{value:0},uBl:{value:0},uT:{value:0},uG:{value:1/255}},
   vertexShader:VS,
   fragmentShader:`uniform sampler2D tD,tAO,tBl;uniform float uT,uG,uAO,uBl;varying vec2 vUv;
    float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
    void main(){vec3 c=texture2D(tD,vUv).rgb;
     float l=dot(c,vec3(.2126,.7152,.0722));
     // ortam kapanması: köşeler ve temas noktaları kararır; doğrudan ışıklı (parlak) bölgede etkisi yarıya iner
     if(uAO>0.){float ao=texture2D(tAO,vUv).r;c*=mix(1.,ao,uAO*(1.-.5*smoothstep(.3,1.2,l)));}
     // yakın yüzeylerdeki aşırı fener ışığı: 0,55 üstü parlaklık yumuşakça tavanlanır (beyaza patlama yok, renk korunur)
     l=dot(c,vec3(.2126,.7152,.0722));if(l>.55){float t=l-.55;c*=(.55+t/(1.+t*1.1))/l;}
     if(uBl>0.)c+=texture2D(tBl,vUv).rgb*uBl;
     l=dot(c,vec3(.2126,.7152,.0722));
     // turuncu baskınlığını kır: sıcak tonların doygunluğu azalır, mum ışığı sıcak ama "turuncu filtre" değil
     float warm=clamp((c.r-c.b)/max(c.r,1e-4),0.,1.);c=mix(c,vec3(l)*vec3(1.06,1.,.92),warm*.3);
     // en karanlık bölgeler ay ışığı gibi hafif soğuk
     float sh=1.-smoothstep(0.,.05,l);c+=vec3(-.001,.0006,.0035)*sh;
     c=toneMapping(c);c=linearToOutputTexel(vec4(c,1.)).rgb;
     c+=(h(vUv*1000.+uT)-.5)*uG; // yalnız renk bantlaşmasını kıran 1/255 titreşim
     gl_FragColor=vec4(c,1.);}`});
  this.cineScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.cineMat));
 }
 _fs(mat,target){this.fsQuad.material=mat;this.R.setRenderTarget(target);this.R.render(this.fsScene,this.postCam);}
 /* son işlem zinciri: SSAO (yarım çözünürlük + bulanıklık), bloom (yarım çözünürlük), sinematik birleştirme */
 _post(){
  const q=this.q,bw=this.hdr.width,bh=this.hdr.height;
  if(q.ssao){const A=this.aoMat;A.defines.N!==q.ssao&&(A.defines.N=q.ssao,A.needsUpdate=true);
   A.uniforms.tDepth.value=this.hdr.depthTexture;A.uniforms.uPi.value.copy(this.cam.projectionMatrixInverse);A.uniforms.uP.value.copy(this.cam.projectionMatrix);A.uniforms.uRes.value.set(bw,bh);
   this._fs(A,this.aoA);const B=this.aoBlurMat;B.uniforms.tAO.value=this.aoA.texture;B.uniforms.tDepth.value=this.hdr.depthTexture;B.uniforms.uTx.value.set(1/this.aoA.width,1/this.aoA.height);B.uniforms.uN.value=this.cam.near;B.uniforms.uF.value=this.cam.far;this._fs(B,this.aoB);}
  if(q.bloom){const P=this.bpMat;P.uniforms.tD.value=this.hdr.texture;P.uniforms.uTx.value.set(1/bw,1/bh);this._fs(P,this.blA);
   const Bm=this.blurMat;for(let i=0;i<2;i++){Bm.uniforms.tD.value=this.blA.texture;Bm.uniforms.uDir.value.set((1+i)/this.blA.width,0);this._fs(Bm,this.blB);Bm.uniforms.tD.value=this.blB.texture;Bm.uniforms.uDir.value.set(0,(1+i)/this.blA.height);this._fs(Bm,this.blA);}}
  const U=this.cineMat.uniforms;U.uAO.value=q.ssao&&this.mode!=='iso'?.85:q.ssao?.5:0;U.tAO.value=this.aoB.texture;U.uBl.value=q.bloom;U.tBl.value=this.blA.texture;U.uT.value=(this.time%10);
  this.R.setRenderTarget(null);this.R.render(this.cineScene,this.postCam);
 }
 setQuality(name,init){
  const q=QUALITY[name]||QUALITY.high;if(this.qName===name&&!init)return;this.qName=QUALITY[name]?name:'high';this.q=q;
  this.R.shadowMap.type=q.pcf==='soft'?THREE.PCFSoftShadowMap:THREE.PCFShadowMap;
  if(q.shadow){this.spot.shadow.mapSize.set(q.shadow,q.shadow);if(this.spot.shadow.map){this.spot.shadow.map.dispose();this.spot.shadow.map=null;}}
  this.aniso=Math.min(q.aniso,this.anisoMax);
  for(const t of [...(this.worldTex||[]),...(this.modelTex||[])]){t.anisotropy=this.retro?1:this.aniso;t.needsUpdate=true;}
  this.pool.forEach((l,i)=>{l.visible=i<q.pool;l.castShadow=i===0&&q.cShadow;});
  this.dust.geometry.setDrawRange(0,q.dust);this.dust.visible=q.dust>0;
  if(this.hdr){this.hdr.samples=q.samples;this.hdr.dispose();}
  this.pr=null;this._applyRes();
  this.scene.traverse(o=>{if(o.material&&o.material.isMaterial)o.material.needsUpdate=true;});
 }

 /* ---------- varlıklar: oyunun ents listesine bakıp sahnede karşılığını kurar ---------- */
 _billboard(img,h,opts){
  opts=opts||{};let tex=this.texCache.get(img);if(!tex){tex=new THREE.CanvasTexture(img);tex.colorSpace=THREE.SRGBColorSpace;tex.anisotropy=this.aniso;this.texCache.set(img,tex);}
  const w=h*img.width/img.height,g=new THREE.PlaneGeometry(w,h);g.translate(0,h/2,0);
  const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({map:tex,transparent:true,alphaTest:.35,roughness:.8,side:THREE.DoubleSide,emissive:opts.glow?'#ffffff':'#000000',emissiveMap:opts.glow?tex:null,emissiveIntensity:opts.glow||0,depthWrite:true}));
  m.userData.bill=true;m.castShadow=!!opts.shadow;return m;
 }
 _boxDims(e,img){const V=this.V,bb=V.imgBB(img),si=V.SPI[e.type]||{sz:.8},sz=e.type==='vault'?.82:si.sz||.8,d=V.BOXD[e.type]||.38;return {w:sz*(bb.b1-bb.b0),h:sz*(bb.y1-bb.y0),d,y0:sz*(1-bb.y1),bb,sz};}
 // nesnenin zemindeki izi (genişlik, derinlik), yerel eksenlerde
 _footOf(o){const b=new THREE.Box3();o.updateMatrixWorld(true);const inv=new THREE.Matrix4().copy(o.matrixWorld).invert();let any=false;
  o.traverse(c=>{if(c.isMesh&&!c.userData.contact&&!c.isSprite){c.geometry.computeBoundingBox&&!c.geometry.boundingBox&&c.geometry.computeBoundingBox();if(!c.geometry.boundingBox)return;const bb=c.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv,c.matrixWorld));b.union(bb);any=true;}});
  if(!any||b.min.y>.25)return null;const s=o.scale.x||1;return [(b.max.x-b.min.x)*s,(b.max.z-b.min.z)*s];}
 /* temas gölgesi: yumuşak kenarlı koyu bir zemin lekesi. Çarpımsal değil, düşük opaklıklı siyah; ışıklı zeminde de doğal durur. */
 _contact(parent,w,d,op){
  if(this.q&&!this.q.contact)return null;if(!this._blob){const c=document.createElement('canvas');c.width=c.height=128;const x=c.getContext('2d'),g=x.createRadialGradient(64,64,0,64,64,64);g.addColorStop(0,'rgba(0,0,0,1)');g.addColorStop(.45,'rgba(0,0,0,.75)');g.addColorStop(1,'rgba(0,0,0,0)');x.fillStyle=g;x.fillRect(0,0,128,128);this._blob=new THREE.CanvasTexture(c);this._blobGeo=new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2);}
  const m=new THREE.Mesh(this._blobGeo,new THREE.MeshBasicMaterial({map:this._blob,color:'#000',transparent:true,opacity:op||.5,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
  const s=parent.scale.x||1;m.scale.set(w*1.35/s,1,d*1.35/s);m.position.y=.004/s;m.renderOrder=1;m.userData.contact=true;m.userData.shared=true;m.castShadow=m.receiveShadow=false;parent.add(m);return m;
 }
 _box(e,img){
  const D=this._boxDims(e,img),w=D.w,h=D.h,d=D.d,y0=D.y0,bb=D.bb;const g=new THREE.Group();
  const body=new THREE.Mesh(new THREE.BoxGeometry(w*.98,h*.97,d),this.mats.body);body.position.set(0,y0+h*.485,0);body.castShadow=body.receiveShadow=true;g.add(body);
  let tex=this.texCache.get(img);if(!tex){tex=new THREE.CanvasTexture(img);tex.colorSpace=THREE.SRGBColorSpace;tex.anisotropy=this.aniso;this.texCache.set(img,tex);}
  const fg=new THREE.PlaneGeometry(w,h),uv=fg.attributes.uv;for(let i=0;i<uv.count;i++)uv.setXY(i,lerp(bb.b0,bb.b1,uv.getX(i)),lerp(1-bb.y1,1-bb.y0,uv.getY(i)));
  const front=new THREE.Mesh(fg,new THREE.MeshStandardMaterial({map:tex,transparent:true,alphaTest:.3,roughness:.75}));front.position.set(0,y0+h/2,d/2+.003);front.receiveShadow=true;g.add(front);
  g.userData.front=front;return g;
 }
 _makeEnt(e){
  const V=this.V,S=V.S,si=V.SPI[e.type]||V.SPI.skull;let o=null,kind='static';
  switch(e.type){
   case 'cabinet':o=this.inst('wardrobe');break;
   case 'chest':o=this.inst('chest');break;
   case 'candle':o=this.inst('candles');if(o)this._flames(o,this.models.candles.tips,.05);break;
   case 'lamp':o=this.inst('floorcandles');if(o)this._flames(o,this.models.floorcandles.tips,.055);break;
   case 'skull':o=this.inst('skull');if(o)o.rotation.y=e.t0*7;break;
   case 'web':o=this.inst('web');kind='web';break;
   case 'bat':o=this._bat();kind='bat';break;
   case 'spider':o=this._spider(e);kind='spider';break;
   case 'easel':if(this.models.easel){o=this.inst('easel');break;}o=this.inst('p_doll');if(o){// ahşap şövale ve üstünde tablo
    const g=new THREE.Group(),lg=new THREE.BoxGeometry(.022,.82,.022),M=this.mats.wood;
    for(const [x,z,rz,rx] of [[-.17,.04,.16,-.12],[.17,.04,-.16,-.12],[0,-.2,0,.32]]){const l=new THREE.Mesh(lg,M);l.position.set(x,.39,z);l.rotation.set(rx,0,rz);l.castShadow=true;g.add(l);}
    const shelf=new THREE.Mesh(new THREE.BoxGeometry(.5,.025,.06),M);shelf.position.set(0,.27,.075);g.add(shelf);
    o.scale.multiplyScalar(.82);o.rotation.x=-.12;o.position.set(0,.28,.05);g.add(o);o=g;}break;
   case 'coin':{const g=new THREE.CylinderGeometry(.055,.055,.012,20);g.rotateX(Math.PI/2);o=new THREE.Group();const c=new THREE.Mesh(g,this.mats.coin);c.position.y=.08;c.castShadow=true;o.add(c);kind='coin';break;}
   case 'table':case 'tableE':case 'vault':{const img=S[e.type];
    // GLB varsa: oyundaki kutunun (genişlik × yükseklik × derinlik) içine oranı bozulmadan sığdırılır; çarpışma oyunda aynı kalır
    if(this.models[e.type]&&img){const f=this._boxDims(e,img),m=this.models[e.type];o=this.inst(e.type);const k=Math.min(f.w/m.size.x,f.h/m.size.y,f.d/m.size.z);o.scale.multiplyScalar(k);kind='static';o.userData.foot=[m.size.x*k,m.size.z*k];}
    else if(img){o=this._box(e,img);kind='box';}break;}
   case 'exit':if(V.DOOR)return {skip:true,type:e.type};break;
  }
  if(!o){const img=S[e.type];if(!img)return null;o=this._billboard(img,si.sz||.3,{glow:e.type==='eyes'?1.4:e.kind==='battery'?.15:0,shadow:(si.z||0)<.2});kind='bill';}
  // yönü: duvara yaslı kutular e.face, sandık oda ortasına, diğerleri rastgele
  if(e.face!=null){const f=FACE[e.face];o.rotation.y=Math.atan2(f[0],f[1]);}
  else if(e.type==='chest'||e.type==='easel'){const r=V.rooms[V.roomOf(e.x,e.y)],cx=r.rx*V.RW+4.5,cy=r.ry*V.RW+4.5;o.rotation.y=Math.atan2(cx-e.x,cy-e.y);}
  o.position.set(e.x,(si.z||0),e.y);
  if(e.type==='bat')o.position.y=0;
  if(e.type==='web'){// köşe ağı: odanın en yakın köşesine, tavana yakın asılır; içbükey yüzü odaya bakar
   const r=V.rooms[V.roomOf(e.x,e.y)],x0=r.rx*V.RW+1,y0=r.ry*V.RW+1,x1=x0+V.RW-1,y1=y0+V.RW-1,cx=e.x-x0<x1-e.x?x0:x1,cy=e.y-y0<y1-e.y?y0:y1,ix=cx===x0?1:-1,iy=cy===y0?1:-1;
   const ws=this.models.web?this.models.web.size:{y:.5,z:.3},dd=ws.z/2*.72;
   o.position.set(cx+ix*dd,this.WH-ws.y-.02,cy+iy*dd);o.rotation.y=Math.atan2(ix,iy);}
  if(e.type==='spider'){o.position.y=.48;}
  // temas gölgesi: zemine oturan nesnelerin altında yumuşak koyuluk (gölge haritasının çözemediği ince temas)
  if(kind!=='bill'&&kind!=='bat'&&kind!=='spider'&&kind!=='web'&&e.type!=='coin'){const f=o.userData.foot||this._footOf(o);if(f)this._contact(o,f[0],f[1],e.type==='cabinet'?.7:.55);}
  if(e.kind==='task'){const s=new THREE.Sprite(this.mats.flame);s.scale.setScalar(.12);s.position.y=(this.models[e.type==='chest'?'chest':'p_doll']||{size:{y:.5}}).size.y+.12;s.userData.task=true;o.add(s);o.userData.taskGlow=s;}
  this.world.add(o);return {o,kind,type:e.type};
 }
 _bat(){
  const o=this.inst('bat');if(!o)return null;const g=new THREE.Group(),body=new THREE.Group();body.name='batBody';body.add(o);g.add(body);
  const mixer=new THREE.AnimationMixer(g);
  // yerde tüneyen yarasa: soluk alıp verir, kanatlarını hafifçe açıp kapar; ürkünce sıçrar
  const flap=new THREE.AnimationClip('flap',1.1,[new THREE.VectorKeyframeTrack('batBody.scale',[0,.3,.55,.8,1.1],[1,1,1, 1.07,.97,1.04, 1,1,1, 1.12,.95,1.05, 1,1,1]),new THREE.VectorKeyframeTrack('batBody.position',[0,.55,1.1],[0,0,0, 0,.006,0, 0,0,0])]);
  const hover=new THREE.AnimationClip('hover',3.2,[new THREE.QuaternionKeyframeTrack('batBody.quaternion',[0,1.6,3.2],[...new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-.25,.05)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(0,.25,-.05)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-.25,.05)).toArray()])]);
  const a=mixer.clipAction(flap);a.play();a.time=Math.random()*.36;mixer.clipAction(hover).play();g.userData.mixer=mixer;g.userData.flap=a;this.mixers.push(mixer);return g;
 }
 _spiderClip(){
  // örümcek modelinde iskelet var ama hazır animasyon yok: bacak zincirlerinin kök kemiklerini sırayla salla
  const m=this.models.spider,bones={};m.holder.traverse(o=>{if(o.isBone)bones[o.name]=o;});
  const roots=['Bone_006','Bone_012','Bone_018','Bone_024','Bone_030','Bone_036','Bone_042','Bone_048'].filter(n=>bones[n]);
  const tracks=[],T=[0,.15,.3,.45,.6];
  roots.forEach((n,i)=>{const b=bones[n],q0=b.quaternion.clone(),ph=(i%2?1:-1)*(i<4?1:-1),qs=[];
   for(const k of [0,1,0,-1,0]){const q=q0.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(.28*k*ph,.18*k*ph,0)));qs.push(...q.toArray());}
   tracks.push(new THREE.QuaternionKeyframeTrack(n+'.quaternion',T,qs));});
  m.clip=new THREE.AnimationClip('crawl',.6,tracks);
 }
 _spider(e){
  const o=this.inst('spider');if(!o)return null;const g=new THREE.Group();o.rotation.x=Math.PI/2;g.add(o);
  // tavana uzanan ipek
  const lg=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,.06,0),new THREE.Vector3(0,this.WH,0)]);const line=new THREE.Line(lg,this.mats.thread);g.add(line);
  const m=this.models.spider;if(m.clip){const mixer=new THREE.AnimationMixer(o);const a=mixer.clipAction(m.clip);a.play();a.time=Math.random()*.6;a.timeScale=.35;g.userData.mixer=mixer;g.userData.act=a;this.mixers.push(mixer);}
  return g;
 }
 _syncEnts(){
  const V=this.V,G=V.G,seen=new Set();
  for(const e of V.ents){
   seen.add(e);let r=this.ents.get(e);
   if(r&&r.type!==e.type){this._dropEnt(r);r=null;this.ents.delete(e);}
   if(!r){r=this._makeEnt(e)||{skip:true,type:e.type};this.ents.set(e,r);}
   if(r.skip||!r.o)continue;const o=r.o;
   o.visible=!e.gone&&!(G.hidden===e&&this.mode!=='iso');
   if(!o.visible)continue;
   if(r.kind==='coin'){o.children[0].rotation.y=this.time*2.4+e.t0;o.children[0].position.y=.08+Math.sin(this.time*3+e.t0)*.02;}
   else if(r.kind==='bat'){o.position.y=e.trig?Math.abs(Math.sin(this.time*9+e.t0))*.12:0;if(o.userData.flap)o.userData.flap.timeScale=e.trig?6:1;}
   else if(r.kind==='spider'){o.position.y=.48+(e.trig?-.25*Math.min(1,(e.tt||0)*2):Math.sin(this.time*1.1+e.t0)*.04);if(o.userData.act)o.userData.act.timeScale=e.trig?1.6:.35;}
   else if(e.type==='eyes'){o.material.opacity=.35+.65*Math.abs(Math.sin(this.time*.8+e.t0));}
   if(o.userData.taskGlow)o.userData.taskGlow.visible=!e.done;
  }
  for(const [e,r] of this.ents)if(!seen.has(e)){this._dropEnt(r);this.ents.delete(e);}
 }
 _dropEnt(r){if(r.o){this.world.remove(r.o);if(r.o.userData.mixer)this.mixers=this.mixers.filter(m=>m!==r.o.userData.mixer);}}

 /* ---------- bekçi, kıvılcım, ruhlar ---------- */
 _syncGhosts(){
  const V=this.V,G=V.G;this.ghostObjs=this.ghostObjs||[];
  const dt=this.dtLast||1/60;
  while(this.ghostObjs.length<G.ghosts.length){const k=(this.chars.keeper&&this._keeperGLB(this.chars.keeper))||this._keeper();this.world.add(k.root);this.ghostObjs.push(k);}
  // yakalama anında en yakın bekçi saldırı animasyonunu oynar (oyun mantığına dokunmadan, durumdan okunur)
  let catcher=null;if(G.state==='caught'){let bd=1e9;for(const gh of G.ghosts){const d=Math.hypot(gh.x-V.P.x,gh.y-V.P.y);if(d<bd){bd=d;catcher=gh;}}}
  G.ghosts.forEach((gh,i)=>{const k=this.ghostObjs[i];if(!V.ghostFrame(gh)){k.root.visible=false;return;}k.root.visible=true;
   // boy: eski sprite ile aynı oran; fark edince dikilip büyür (ghostScale)
   // dış GLB: boy manifestte (heightM) ayarlı, yürüyüş salınımı animasyondan gelir (oyunun bob/lean değerleri kullanılmaz)
   k.root.scale.setScalar(V.ghostScale(gh)/.84*(k.ext?1:.8));if(!k.ext)k.root.position.set(gh.x,gh.bob||0,gh.y);
   let hd=gh.hd==null?Math.PI/2:gh.hd;
   if(k.ext)hd=this._placeKeeperGLB(k,gh,hd,gh===catcher,dt);
   k.root.rotation.y=Math.atan2(Math.cos(hd),Math.sin(hd));
   if(k.ext){this._driveKeeperGLB(k,gh,hd,catcher,dt);return;}
   k.body.rotation.z=(gh.lean||0)*.9;
   // durum seçimi: bekleme (koklama) / devriye yürüyüşü / koşu (ses peşinde, arama) / takip (oyuncuya yakın, dikildi) / saldırı (yakaladı)
   const v=gh.vel||0,near=gh.d<4.2,scary=gh.rise>0||near||(gh.mode!=='patrol'&&gh.d<10),hunting=gh.mode==='investigate'||gh.mode==='search';
   const mv=clamp(v/1.1,0,1),want={};
   if(gh===catcher)want.attack=1;
   else if(scary)want.chase=1;
   else if(hunting&&v>.5){want.run=mv;want.idle=1-mv;}
   else{want.walk=mv;want.idle=1-mv;}
   k.rig.update(want,{idle:1,walk:.55+v*.8,run:.8+v*.5,chase:.85+v*.45,attack:1},dt,k.glb?8:6);});
  for(let i=G.ghosts.length;i<this.ghostObjs.length;i++)this.ghostObjs[i].root.visible=false;
  // kıvılcım
  if(!this.pirl){this.pirl=new THREE.Sprite(new THREE.SpriteMaterial({blending:THREE.AdditiveBlending,depthWrite:false,transparent:true}));this.pirl.scale.setScalar(.12);this.world.add(this.pirl);}
  this.pirl.visible=!!G.comp;if(G.comp){const img=G.pirlRed?V.S.pirlRed:V.S.pirl;if(img){const t=this._canvasTex(img);if(this.pirl.material.map!==t){this.pirl.material.map=t;this.pirl.material.needsUpdate=true;}}this.pirl.position.set(G.pirl.x,.55+.05*Math.sin(G.time*3),G.pirl.y);}
  this.wisps=this.wisps||[];while(this.wisps.length<G.wisps.length){const s=new THREE.Sprite(new THREE.SpriteMaterial({map:this._canvasTex(V.S.wisp),blending:THREE.AdditiveBlending,depthWrite:false,transparent:true}));s.scale.setScalar(.16);this.world.add(s);this.wisps.push(s);}
  this.wisps.forEach((s,i)=>{const w=G.wisps[i];s.visible=!!w;if(w){s.position.set(w.x,w.z,w.y);s.material.opacity=w.life*.55;}});
 }
 /* Fitil Bekçisi: 3D karakter. Pirinç şamdan gövde, başı beş mumlu şamdan, yırtık cüppe, uzun kemikli kollar ve pençeler.
    Eklemli hiyerarşi (kalça, bacaklar, gövde, baş, omuz-dirsek-el, pençe, paçavralar) AnimationMixer ile oynatılır. */
 _keeper(probe){
  const brass=new THREE.MeshStandardMaterial({color:'#5a4120',metalness:.85,roughness:.36,envMap:this.env,envMapIntensity:.85}),
   cloth=new THREE.MeshStandardMaterial({color:'#0b0908',roughness:1,side:THREE.DoubleSide}),
   bone=new THREE.MeshStandardMaterial({color:'#3a2e22',metalness:.5,roughness:.45,envMap:this.env,envMapIntensity:.5}),
   rag=new THREE.MeshStandardMaterial({color:'#120e0b',roughness:1,side:THREE.DoubleSide,alphaMap:this._ragTex(),alphaTest:.5}),
   wax=this._waxMat();
  const root=new THREE.Group(),body=new THREE.Group();body.name='body';root.add(body);
  const N=(n,p,x,y,z)=>{const g=new THREE.Group();g.name=n;g.position.set(x,y,z);p.add(g);return g;};
  const mesh=(geo,mat,p,x,y,z)=>{const m=new THREE.Mesh(geo,mat);m.position.set(x||0,y||0,z||0);m.castShadow=true;m.receiveShadow=true;p.add(m);return m;};
  // bacaklar: cüppenin altından görünen ince, eklemli kemik bacaklar
  const hips=N('hips',body,0,.44,0);
  for(const [n,s] of [['legL',-1],['legR',1]]){const l=N(n,hips,s*.06,0,0);mesh(new THREE.CylinderGeometry(.011,.017,.43,6),bone,l,0,-.215,0);mesh(new THREE.BoxGeometry(.03,.018,.1),bone,l,0,-.43,.03);}
  // yırtık cüppe: aşağı genişleyen, alt kenarı düzensiz kesik
  const rg=new THREE.CylinderGeometry(.1,.22,.84,32,10,true);{const p=rg.attributes.position;for(let i=0;i<p.count;i++){const y=p.getY(i),x=p.getX(i),z=p.getZ(i),a=Math.atan2(z,x),t=(.4-y)/.8;
   const n=Math.sin(a*7)*.5+Math.sin(a*13+1.3)*.35+Math.sin(a*23)*.2;const r=1+n*.09*t;p.setX(i,x*r);p.setZ(i,z*r);if(t>.97)p.setY(i,y+Math.abs(Math.sin(a*9))*.16+Math.max(0,Math.sin(a*5+.7))*.1);}rg.computeVertexNormals();}
  const robe=N('robe',body,0,.86,0);mesh(rg,cloth,robe,0,-.42,0);
  // gövde: tornalanmış pirinç şamdan sütunu
  const torso=N('torso',body,0,.84,0);
  const prof=[[0,0],[.075,0],[.055,.04],[.036,.09],[.062,.14],[.03,.21],[.024,.31],[.052,.35],[.027,.39],[.021,.47],[.045,.51],[0,.53]].map(([r,y])=>new THREE.Vector2(r,y));
  mesh(new THREE.LatheGeometry(prof,24),brass,torso);
  const bar=mesh(new THREE.CylinderGeometry(.012,.012,.34,8),brass,torso,0,.42,0);bar.rotation.z=Math.PI/2;
  // omuzlara dökülen, delik deşik örtü (çıplak çubuğu ve sütunun üstünü saklar)
  {const sg=new THREE.ConeGeometry(.24,.42,24,6,true);const p=sg.attributes.position;for(let i=0;i<p.count;i++){const y=p.getY(i),a=Math.atan2(p.getZ(i),p.getX(i)),t=(.21-y)/.42;if(t>.9)p.setY(i,y-Math.abs(Math.sin(a*6))*.12-Math.max(0,Math.sin(a*11))*.06);const k=1+Math.sin(a*9)*.06*t;p.setX(i,p.getX(i)*k);p.setZ(i,p.getZ(i)*k*.8);}sg.computeVertexNormals();mesh(sg,cloth,torso,0,.3,0);}
  // omuzlardan sarkan paçavralar
  for(let i=0;i<7;i++){const a=(i/7)*Math.PI*2,rp=N('rag'+i,torso,Math.cos(a)*.2,.2,Math.sin(a)*.16);rp.rotation.y=-a+Math.PI/2;const m=mesh(new THREE.PlaneGeometry(.12,.5+(i%3)*.12),rag,rp,0,-.26-(i%3)*.06,0);m.rotation.x=.1;}
  // baş: beş mumlu şamdan (yelpaze), tepsiler ve eriyen mumlar
  const head=N('head',torso,0,.53,0);mesh(new THREE.CylinderGeometry(.03,.02,.03,14),brass,head,0,.015,0);
  this.keeperTips=[];
  const candle=(x,y,h)=>{mesh(new THREE.CylinderGeometry(.03,.012,.018,14),brass,head,x,y,0);mesh(new THREE.CylinderGeometry(.016,.018,h,12),wax,head,x,y+.009+h/2,0);
   for(let d=0;d<3;d++){const dr=mesh(new THREE.SphereGeometry(.006,6,5),wax,head,x+Math.cos(d*2.1)*.016,y+.01+h*(.3+d*.2),Math.sin(d*2.1)*.016);dr.scale.y=2.4;}
   const s=new THREE.Sprite(this.mats.flame);s.position.set(x,y+h+.03,0);s.scale.setScalar(.06);s.userData.flame=Math.random()*9;s.renderOrder=2;head.add(s);};
  candle(0,.03,.15);
  for(const [x,y] of [[-.1,.06],[.1,.06],[-.19,.0],[.19,.0]]){const cv=new THREE.CatmullRomCurve3([new THREE.Vector3(0,.02,0),new THREE.Vector3(x*.45,-.035,0),new THREE.Vector3(x*.9,-.02,0),new THREE.Vector3(x,y,0)]);
   mesh(new THREE.TubeGeometry(cv,16,.007,6,false),brass,head);candle(x,y,.07+Math.abs(x)*.25);}
  // kollar: omuz → dirsek → el → pençe (dört kıvrık parmak)
  for(const [n,s] of [['L',-1],['R',1]]){
   const arm=N('arm'+n,torso,s*.19,.42,0);mesh(new THREE.SphereGeometry(.022,10,8),brass,arm);mesh(new THREE.CylinderGeometry(.013,.017,.36,7),bone,arm,0,-.18,0);
   const fore=N('fore'+n,arm,0,-.36,0);mesh(new THREE.SphereGeometry(.017,8,6),bone,fore);mesh(new THREE.CylinderGeometry(.01,.014,.34,7),bone,fore,0,-.17,0);
   const hand=N('hand'+n,fore,0,-.34,0);mesh(new THREE.BoxGeometry(.045,.05,.018),bone,hand,0,-.025,0);
   const claw=N('claw'+n,hand,0,-.05,0);
   for(let f=0;f<4;f++){const fx=(f-1.5)*.014,f1=N('f'+n+f,claw,fx,0,0);f1.rotation.z=(f-1.5)*.12;mesh(new THREE.ConeGeometry(.006,.08,5),bone,f1,0,-.04,0).rotation.x=Math.PI;
    const f2=N('g'+n+f,f1,0,-.08,0);f2.rotation.x=-.5;mesh(new THREE.ConeGeometry(.005,.07,5),brass,f2,0,-.035,0).rotation.x=Math.PI;}}
  // klipler
  const E=(x,y,z)=>new THREE.Quaternion().setFromEuler(new THREE.Euler(x,y,z)).toArray();
  const QT=(n,T,v)=>new THREE.QuaternionKeyframeTrack(n+'.quaternion',T,v.flatMap(a=>E(a[0],a[1],a[2])));
  const T5=[0,.4,.8,1.2,1.6],C5=[0,.19,.38,.56,.75];
  const walk=new THREE.AnimationClip('walk',1.6,[ // ağır, aksak yürüyüş: sağ bacak sürüklenir, gövde yana yatar
   QT('legL',T5,[[-.38,0,0],[0,0,0],[.32,0,0],[0,0,0],[-.38,0,0]]),QT('legR',T5,[[.22,0,0],[0,0,.05],[-.18,0,0],[0,0,.05],[.22,0,0]]),
   new THREE.VectorKeyframeTrack('hips.position',T5,[0,.44,0, 0,.46,0, 0,.43,0, 0,.45,0, 0,.44,0]),
   QT('torso',T5,[[.12,.05,.07],[.1,0,.02],[.13,-.05,-.03],[.1,0,.02],[.12,.05,.07]]),QT('robe',T5,[[-.07,0,.03],[0,0,0],[.07,0,-.03],[0,0,0],[-.07,0,.03]]),
   QT('armL',T5,[[.2,0,-.1],[.05,0,-.08],[-.14,0,-.1],[.05,0,-.08],[.2,0,-.1]]),QT('armR',T5,[[-.16,0,.1],[0,0,.08],[.18,0,.1],[0,0,.08],[-.16,0,.1]]),
   QT('foreL',T5,[[-.2,0,0],[-.32,0,0],[-.2,0,0],[-.32,0,0],[-.2,0,0]]),QT('foreR',T5,[[-.3,0,0],[-.18,0,0],[-.3,0,0],[-.18,0,0],[-.3,0,0]]),
   QT('head',T5,[[0,.1,.14],[.05,0,.08],[0,-.1,.16],[.05,0,.08],[0,.1,.14]])]);
  const chase=new THREE.AnimationClip('chase',.75,[ // takip: öne eğik, kollar uzanmış, pençeler açılıp kapanır, baş titrer
   QT('legL',C5,[[-.62,0,0],[0,0,0],[.55,0,0],[0,0,0],[-.62,0,0]]),QT('legR',C5,[[.55,0,0],[0,0,0],[-.62,0,0],[0,0,0],[.55,0,0]]),
   new THREE.VectorKeyframeTrack('hips.position',C5,[0,.42,0, 0,.46,0, 0,.42,0, 0,.46,0, 0,.42,0]),
   QT('torso',C5,[[.42,.06,0],[.48,0,.04],[.42,-.06,0],[.48,0,-.04],[.42,.06,0]]),QT('robe',C5,[[-.3,0,0],[-.18,0,.05],[-.3,0,0],[-.18,0,-.05],[-.3,0,0]]),
   QT('armL',C5,[[-1.2,0,-.18],[-1.42,0,-.12],[-1.25,0,-.2],[-1.42,0,-.12],[-1.2,0,-.18]]),QT('armR',C5,[[-1.35,0,.14],[-1.2,0,.2],[-1.45,0,.12],[-1.2,0,.2],[-1.35,0,.14]]),
   QT('foreL',C5,[[-.35,0,0],[-.1,0,0],[-.35,0,0],[-.1,0,0],[-.35,0,0]]),QT('foreR',C5,[[-.12,0,0],[-.38,0,0],[-.12,0,0],[-.38,0,0],[-.12,0,0]]),
   QT('clawL',C5,[[.6,0,0],[-.2,0,0],[.6,0,0],[-.2,0,0],[.6,0,0]]),QT('clawR',C5,[[-.2,0,0],[.6,0,0],[-.2,0,0],[.6,0,0],[-.2,0,0]]),
   QT('head',C5,[[-.25,.15,.22],[-.3,-.1,-.12],[-.22,.2,.28],[-.32,-.05,-.18],[-.25,.15,.22]])]);
  const I=[0,.8,1.6,2.4,3.2];
  const idle=new THREE.AnimationClip('idle',3.2,[ // bekleme: baş yana yatıp koklar, pençeler seğirir
   QT('head',I,[[0,.35,.18],[.08,.1,.3],[0,-.35,.12],[.1,-.1,.28],[0,.35,.18]]),QT('torso',I,[[.08,0,.04],[.1,0,.06],[.08,0,.02],[.1,0,.06],[.08,0,.04]]),
   QT('armL',I,[[.05,0,-.08],[0,0,-.1],[.05,0,-.08],[0,0,-.1],[.05,0,-.08]]),QT('armR',I,[[-.25,0,.12],[-.3,0,.1],[-.22,0,.12],[-.3,0,.1],[-.25,0,.12]]),
   QT('clawL',I,[[0,0,0],[.45,0,0],[0,0,0],[.1,0,0],[0,0,0]]),QT('clawR',I,[[.2,0,0],[0,0,0],[.5,0,0],[0,0,0],[.2,0,0]]),
   new THREE.VectorKeyframeTrack('torso.scale',I,[1,1,1, 1.02,1.015,1.02, 1,1,1, 1.02,1.015,1.02, 1,1,1])]);
  const flutter=new THREE.AnimationClip('flutter',1.3,Array.from({length:7},(_,i)=>QT('rag'+i,[0,.65,1.3],[[.1+i*.02,0,0],[-.18,0,.06],[.1+i*.02,0,0]])));
  if(probe)return {root};   // yalnız boy ölçümü
  const mixer=new THREE.AnimationMixer(root);
  // yedek bekçide Run ve Attack klibi yok: Rig eksikleri Chase ile karşılar
  const rig=new Rig(mixer,{idle:mixer.clipAction(idle),walk:mixer.clipAction(walk),chase:mixer.clipAction(chase)});
  const fa=mixer.clipAction(flutter);fa.play();fa.time=Math.random();rig.A.idle.time=Math.random()*3;
  this._contact(root,.42,.42,.55);
  this.mixers.push(mixer);return {root,body,mixer,rig,glb:false};
 }
 /* GLB bekçi: iskeletli model, klipler manifestten. Mum alevleri modeldeki "flame…" boş nesnelerine eklenir (kemikle birlikte hareket eder). */
 _keeperGLB(ch){
  const root=new THREE.Group(),body=new THREE.Group();root.add(body);const o=Assets.instance(ch.tpl);body.add(o);
  // aynı klip iki duruma verildiyse (ör. Running hem koşu hem kovalama) tek eylem kurulur, öteki durum yedek zincirinden ona düşer.
  // katmanlı durumlar (arama, şüphelenme): alt gövde hızlı yürüyüş (hız eşitlemeli, faz paylaşımlı) + üst gövde kendi klibi (normal hız)
  const mixer=new THREE.AnimationMixer(o),acts={},used=new Set(),L=ch.layers||{};
  for(const s of STATES){const c=ch.clips[s];if(!c)continue;
   if(L[s]){acts[s]=[{a:mixer.clipAction(L[s].lower),sync:true,src:L[s].src},{a:mixer.clipAction(L[s].upper),sync:false,rand:!!L[s].rand}];continue;}
   if(used.has(c))continue;used.add(c);const ac=mixer.clipAction(c);
   if(c.userData&&c.userData.once){ac.setLoop(THREE.LoopOnce,1);ac.clampWhenFinished=true;}   // yakalama: bir kez oynar, son pozda kalır
   acts[s]=[{a:ac,sync:true,src:c.name}];}
  if(!Object.keys(acts).length)return null;
  o.updateMatrixWorld(true);const wsOf=n=>n.getWorldScale(new THREE.Vector3()).x||1;
  // alevler: modelde "flame…" boş nesneleri varsa onlar, yoksa geometriden bulunan mum uçları (baş kemiğine bağlı, animasyonla birlikte hareket eder)
  const anchors=[];o.traverse(n=>{if(/^(flame|alev)/i.test(n.name)&&!n.isMesh)anchors.push({node:n,pos:new THREE.Vector3()});});
  if(!anchors.length)for(const t of ch.tips||[]){const b=o.getObjectByName(t.bone);if(b)anchors.push({node:b,pos:t.pos});}
  const mk=(c,op)=>new THREE.SpriteMaterial({map:this.mats.flameTex,color:c,blending:THREE.AdditiveBlending,depthWrite:false,transparent:true,opacity:op,fog:true});
  const fm={core:mk('#ffe2a0',1),halo:mk('#ffb860',.32)},flames=[];
  for(const a of anchors){const ws=wsOf(a.node),core=new THREE.Sprite(fm.core),halo=new THREE.Sprite(fm.halo);
   core.position.copy(a.pos);halo.position.copy(a.pos);core.renderOrder=halo.renderOrder=2;a.node.add(halo);a.node.add(core);
   flames.push({core,halo,base:a.pos.clone(),inv:1/ws,ph:Math.random()*9});}
  // iskeletli mesh: sınır küresi bağlama pozundan %50 büyütülür (kollar/eğilme taşmasın), böylece ekran dışındayken çizilmez
  o.traverse(n=>{if(n.isMesh){n.castShadow=true;n.receiveShadow=true;if(n.isSkinnedMesh){n.computeBoundingSphere();n.boundingSphere.radius*=1.5;}n.frustumCulled=true;}});
  this._contact(root,.42,.42,.55);
  const fade=clamp(ch.spec.fade||.28,.2,.35);
  // oyunun bekçi hızı bu modelin kliplerine göre dengelenir (yalnız 3D motor çizerken; bkz. _ghostSpeed)
  this.V.ghostSpeed=(gh,sp)=>this._ghostSpeed(gh,sp);
  // yakalama sahnesi: prosedürel (ya da modeldeki) yakalama klibi varsa oyun sahne süresini buradan okur (sn)
  const atk=ch.clips.attack;this.V.catchScene=atk?Math.max(1.7,Math.min(3.5,(ch.spec.catch&&ch.spec.catch.duration)||2.5)):null;
  const toes=[];let head=null;o.traverse(n=>{if(n.isBone&&/toe(base)?$/i.test(n.name)&&!/end$/i.test(n.name))toes.push(n);if(n.isBone&&!head&&/head$/i.test(n.name))head=n;});
  const rig=new Rig(mixer,acts,fade);rig.strideMatch(ch.info||{});
  this.mixers.push(mixer);return {root,body,mixer,rig,pg:null,glb:true,ext:true,spec:ch.spec||{},info:ch.info||{},flames,fm,al:0,om:0,turnT:0,turn:null,hd0:null,yaw:null,toes,head,ct:0,v:0,vx:0,vz:0,px:null,pz:null,noticed:false};
 }
 /* GLB bekçinin yerleşimi ve yönü (yalnız görüntü; oyunun konumu, çarpışması ve yapay zekâsı değişmez).
    - Yön sınırlı açısal hızla döner (yerinde 1,6 rad/sn, ağır yürüyüşte 2,2, koşuda 5).
    - Pivot telafisi: bir ayak yere basarken model kökün değil o ayağın çevresinde döner; yürüyüş yönüne dik (yanal) kayma da emilir.
      Aradaki küçük fark (en çok 0,15 birim) görsel bir ofsette tutulur ve saniyede ~%60 azalarak sıfırlanır. İleri yöndeki azalma
      klip hızına yansır (hız görsel konumdan ölçülür), böylece ayak kaymaz. */
 _placeKeeperGLB(k,gh,hd,caught,dt){
  const Y=this._yAx||(this._yAx=new THREE.Vector3(0,1,0));
  if(k.yaw==null){k.yaw=hd;k.off=new THREE.Vector3();k.tp=new THREE.Vector3(gh.x,0,gh.y);k.toeMin=1e9;}
  const vv=k.v||0;let d=hd-k.yaw;d=Math.atan2(Math.sin(d),Math.cos(d));
  const mx=(caught?9:vv<.04?1.6:lerp(2.2,5,clamp((vv-.3)/1.5,0,1)))*dt,dy=clamp(d,-mx,mx);
  const tN=(this._tN||(this._tN=new THREE.Vector3())).set(gh.x,0,gh.y),dT=(this._dT||(this._dT=new THREE.Vector3())).subVectors(tN,k.tp);k.tp.copy(tN);
  if(dT.lengthSq()>.25)k.off.set(0,0,0);                                  // ışınlanma / bölüm başı: telafi yok
  else if(k.toes&&k.toes.length&&!caught&&vv<1.2){
   // yere basan ayak: en alçak parmak, kendi en düşük seviyesinin 0,012 birim yakınında
   const w=this._fw||(this._fw=new THREE.Vector3());let lo=null,ly=1e9;for(const t of k.toes){t.getWorldPosition(w);if(w.y<ly){ly=w.y;lo=t;}}
   k.toeMin=Math.min(k.toeMin+dt*.02,ly);
   if(ly<k.toeMin+.012){lo.getWorldPosition(w);const fl=w.sub(k.root.position);fl.y=0;const r=fl.clone().applyAxisAngle(Y,-dy);
    k.off.sub(r.sub(fl));                                                   // dönüşte ayağı yerinde tut
    const fx=Math.cos(k.yaw+dy),fz=Math.sin(k.yaw+dy),f=dT.x*fx+dT.z*fz;k.off.x-=dT.x-fx*f;k.off.z-=dT.z-fz*f;}}  // yanal kaymayı em
  // ofset yalnız yürürken sıfırlanır (dururken modeli kaydırıp ayakları oynatmasın); hız arttıkça biraz daha hızlı
  const tv=dT.length()/Math.max(dt,1e-3);k.off.multiplyScalar(Math.exp(-dt*clamp(tv/.1,0,1)*(.9+tv*.6)));if(k.off.length()>.15)k.off.setLength(.15);
  k.yaw+=dy;k.root.position.set(gh.x+k.off.x,0,gh.y+k.off.z);return k.yaw;
 }
 // klibin doğal hızı (oyun birimi/sn), modelin o anki ölçeğinde
 _nat(k,s){const r=k.info[s];return r&&r.speed>.02?r.speed*k.root.scale.x:0;}
 /* hız-animasyon eşitleme: oyun her karede bekçiyi bu hızla yürütür (index.html → VIEW.ghostSpeed). Yalnız dış GLB bekçide ve
    3D motor son 0,4 sn içinde çizdiyse; aksi halde oyunun kendi hızı aynen kalır (klasik motor, yordamsal yedek).
    devriye  : Elderly_Shaky_Walk doğal hızı × patrolTimeScale (1,15; zorlukla 0,95–1,3 arası)
    takip    : bekçi oyuncuyu görürken Running doğal hızı × chaseTimeScale (0,8), en çok chaseMax (2,3; oyuncunun yürüyüşü 2,7)
    ses/arama: oyunun hızı, ama Walking doğal hızının huntTimeScale (1,45) katını geçmez */
 _ghostSpeed(gh,sp){
  if(!this.built||performance.now()-(this._frameT||0)>400)return sp;
  const i=this.V.G.ghosts.indexOf(gh),k=this.ghostObjs&&this.ghostObjs[i];if(!k||!k.ext)return sp;const S=k.spec;
  if(this.V.G.state==='caught'&&k===this.catchK)return 0;                 // yakalarken koşmayı bırakır, olduğu yerde uzanır
  if(gh.mode==='patrol'){if(k.pg&&k.pg.sp!=null&&!k.pg.out)return k.pg.sp;const w=this._nat(k,'walk');return w>0?w*clamp((S.patrolTimeScale||1.15)*gh.speed,.95,1.3):sp;}
  if(k.noticed&&S.chaseTimeScale!==0){const c=this._nat(k,'chase');if(c>0)return Math.max(sp,Math.min(c*(S.chaseTimeScale||.8),S.chaseMax||2.3));}
  const m=this._nat(k,'move');return m>0?Math.min(sp,m*(S.huntTimeScale||1.45)):sp;
 }
 /* devriye ayarları (manifest characters.keeper.patrol; hepsi isteğe bağlı, denge testlerinde değiştirilebilir):
      mix    : yürüyüş biçimlerinin hedef zaman payları {slow:.6, fast:.3, look:.1}
      slow   : Elderly_Shaky_Walk  {timeScale: 1,15 (klibin doğal hızının katı), dur:[en kısa, en uzun] sn}
      fast   : Walking             {timeScale: 0,95, dur:[2,5; 5,5]}
      look   : durup çevreyi inceleme {dur:[1,5; 3,5]} (bacaklar Idle, üst gövde bakınma klibi)
      blend  : biçimler arası hız geçişi, sn (0,5)
      jitter : her bölümde oynatma hızına ±rastgele pay (0,06); hız her zaman klibin adımıyla eşleşir */
 _patrolCfg(k){if(k.pcfg)return k.pcfg;const P=k.spec.patrol||{},S=k.spec,m=P.mix||{};
  const C={mix:{slow:m.slow??.6,fast:m.fast??.3,look:m.look??.1},
   slow:{timeScale:(P.slow&&P.slow.timeScale)||S.patrolTimeScale||1.15,dur:(P.slow&&P.slow.dur)||[4,9]},
   fast:{timeScale:(P.fast&&P.fast.timeScale)||.95,dur:(P.fast&&P.fast.dur)||[2.5,5.5]},
   look:{dur:(P.look&&P.look.dur)||[1.5,3.5]},blend:P.blend||.5,jitter:P.jitter??.06,on:P.enabled!==false};
  if(!this._nat(k,'move'))C.mix.fast=0;if(!k.rig.has('look')&&!k.rig.has('idle'))C.mix.look=0;return k.pcfg=C;}
 /* devriye yürüyüş biçimi seçici. Her bölüm (segment) rastgele süreli; sıradaki biçim, hedef paylardan geride kalana ağırlık veren
    rastgele seçimle bulunur (ardışık iki bakınma yok). Böylece uzun vadede oranlar tutar ama sıra ve süreler tahmin edilemez.
    Hız hedefe 'blend' sürede doğrusal yaklaşır; oyun bu hızı VIEW.ghostSpeed ile kullanır, animasyon da aynı hızdan oynatılır. */
 _patrolGait(k,gh,dt,active){
  const C=this._patrolCfg(k),R=a=>a[0]+Math.random()*(a[1]-a[0]);
  if(!k.pg)k.pg={g:'slow',t:R(C.slow.dur),j:1,sp:null,acc:{slow:0,fast:0,look:0},seq:[],out:false};
  const pg=k.pg,ns=this._nat(k,'walk'),nf=this._nat(k,'move');
  if(!C.on||!ns){pg.sp=null;return pg;}
  if(!active){pg.out=true;return pg;}                                     // kovalama/ses/arama: devriye biçimi askıda
  if(pg.out){pg.out=false;pg.g='slow';pg.t=R(C.slow.dur);pg.j=1;}         // devriyeye dönüş ağır yürüyüşle başlar
  if(!(gh.linger>0)){pg.acc[pg.g]+=dt;pg.t-=dt;}                           // oyunun kendi beklemesi (dolap açma vb.) süreyi saymaz
  if(pg.t<=0){const tot=pg.acc.slow+pg.acc.fast+pg.acc.look,w={};let sum=0;
   // seçim ağırlığı = hedef pay / ortalama bölüm süresi (zaman payı tutsun diye) × geride kalma düzeltmesi
   for(const g of ['slow','fast','look']){const tg=C.mix[g],md=(C[g].dur[0]+C[g].dur[1])/2,sh=tot>0?pg.acc[g]/tot:tg;
    w[g]=tg<=0||(g==='look'&&pg.g==='look')?0:tg/md*clamp(1+3*(tg-sh)/tg,.15,4);sum+=w[g];}
   let r=Math.random()*sum,ng='slow';for(const g of ['slow','fast','look']){if(r<w[g]){ng=g;break;}r-=w[g];}
   pg.g=ng;pg.t=R(C[ng].dur);pg.j=1+(Math.random()*2-1)*C.jitter;pg.seq.push(ng);if(pg.seq.length>40)pg.seq.shift();}
  const vs=ns*clamp(C.slow.timeScale*gh.speed*(pg.g==='slow'?pg.j:1),.95,1.3),vf=nf?nf*clamp(C.fast.timeScale*gh.speed*(pg.g==='fast'?pg.j:1),.8,1.25):vs;
  /* iki aşamalı geçiş (ayak kaymasın diye her klip her an kendi adımıyla eşleşik oynar):
     ağır → normal: önce ağır yürüyüş hızında Walking'e çapraz geçiş (Walking yavaş çekimde, adımı gövdeyle eşleşik), sonra hızlanma.
     normal → ağır: önce ağır yürüyüş hızına yavaşlama (Walking'le), sonra Elderly'ye çapraz geçiş. */
  pg.vs=vs;pg.vf=vf;if(pg.mix==null)pg.mix=0;const R2=k.rig.w,wm=(R2.move||0),fd=C.fade||.35;let tgt;
  if(pg.g==='fast'){const cur=pg.sp??vs,still=cur<vs*.5;                 // durmuşken (bakınmadan sonra) doğrudan Walking'le kalkar
   if(pg.mix<1&&!still){tgt=Math.min(vs,cur);pg.mix=Math.min(1,pg.mix+dt/fd);}
   else{if(still)pg.mix=1;tgt=wm>.97||still||cur<vs*.9?vf:Math.min(vs,cur);}}
  else if(pg.g==='slow'){tgt=vs;if((pg.sp??vs)<=vs*1.03)pg.mix=Math.max(0,pg.mix-dt/fd);}
  else tgt=0;                                                               // bakınma: hangi yürüyüşteyse onunla yavaşlayıp durur
  if(pg.sp==null)pg.sp=tgt;const step=Math.max(.25,vf-vs)/C.blend*dt;pg.sp+=clamp(tgt-pg.sp,-step,step);return pg;
 }
 /* dış GLB bekçinin her kare güncellemesi: durum seçimi, oynatma hızı, ayak oturtma, alev rengi ve titreşimi */
 _driveKeeperGLB(k,gh,hd,catcher,dt){
  const G=this.V.G,id=1/Math.max(dt,1e-3);
  // gerçek hız: modelin bu karedeki görsel yer değiştirmesi (oyunun gh.vel değeri ~0,12 sn gecikmeli yumuşatılmış; durunca ayaklar kaymasın diye anlık hız)
  const rp=k.root.position;if(k.px==null){k.px=rp.x;k.pz=rp.z;}const vx=(rp.x-k.px)*id,vz=(rp.z-k.pz)*id;k.px=rp.x;k.pz=rp.z;
  const vi=Math.hypot(vx,vz)>6?0:Math.hypot(vx,vz);k.v+=(vi-k.v)*Math.min(1,dt*14);const v=k.v;k.vx+=(vx-(k.vx||0))*Math.min(1,dt*6);k.vz+=(vz-(k.vz||0))*Math.min(1,dt*6);
  // fark etme: çok yakın (3,5) ya da sesin peşindeyken oyuncuyu görüyor (6,5 içinde, duvar yok). Oyunun kendi tehlike uyarısıyla aynı mesafeler.
  const P=this.V.P,los=gh.d<6.5&&this.V.los?this.V.los(gh.x,gh.y,P.x,P.y):false;
  const noticed=gh===catcher||(!G.hidden&&(gh.d<3.5||(gh.mode!=='patrol'&&gh.d<6.5&&los)));k.noticed=noticed;
  // yakalama sahnesi zamanı (kamera, alev ve ışık bunu okur)
  if(gh===catcher){k.ct=(k.ct||0)+dt;this.catchK=k;}else{k.ct=0;if(this.catchK===k)this.catchK=null;}
  // devriye biçimi: yalnız sakin devriyede; oyuncu fark edilince ya da ses/arama başlayınca askıya alınır (mevcut kovalama sistemi işler)
  this._patrolGait(k,gh,dt,gh.mode==='patrol'&&!noticed&&gh!==catcher);
  // yön değiştirme: dururken başın dönüş hızı (rad/sn); en az 0,5 sn tutulur ki klip titremesin
  if(k.hd0==null)k.hd0=hd;let dh=hd-k.hd0;dh=Math.atan2(Math.sin(dh),Math.cos(dh));k.hd0=hd;k.om+=(dh*id-k.om)*Math.min(1,dt*10);
  if(v<.06&&Math.abs(k.om)>.8&&gh!==catcher){const t=k.om>0?'turnR':'turnL';if(k.turnT<=0||k.turn!==t){k.turn=t;k.turnT=.5;}}else k.turnT-=dt;
  // yürüme ağırlığı: klibin doğal hızının %60'ına (en çok 0,3) ulaşınca tam; altında Idle ile karışır
  const want={},loco=s=>{const n=this._nat(k,s),m=clamp(v/Math.max(.02,Math.min(n*.6||.3,.3)),0,1);want[s]=m;if(m<1)want.idle=1-m;};
  if(gh===catcher)want.attack=1;                                          // yakalama: prosedürel Catch_Procedural (bir kez oynar, son pozda kalır)
  else if(noticed&&gh.mode!=='patrol'&&v>.2)loco('chase');                // Running: oyuncuyu görüp üstüne gelirken
  else if(k.turnT>0&&v<.08)want[k.turn]=1;                                // Idle_Turn_Left/Right: yerinde yön değiştirme
  else if(gh.mode==='search')loco('search');                              // arama: Walking bacak + Walk_Slowly_and_Look_Around üst gövde
  else if(gh.mode==='investigate')loco('suspicious');                     // ses: Walking bacak + Walking_Scan_with_Sudden_Look_Back üst gövde
  else{                                                                   // devriye: ağır yürüyüş / normal yürüyüş / durup bakınma
   const pg=k.pg&&k.pg.sp!=null&&!k.pg.out?k.pg:null;
   if(!pg)loco('walk');
   else{const n=this._nat(k,'walk'),m=clamp(v/Math.max(.02,Math.min(n*.6,.3)),0,1);
    // iki yürüyüş arası karışım: _patrolGait'in mix değeri (ağır yürüyüş hızında çapraz geçiş)
    const f=pg.mix||0;if(f>0){want.walk=m*(1-f);want.move=m*f;}else want.walk=m;
    if(m<1)want[pg.g==='look'?'look':'idle']=1-m;}}
  // oynatma hızı = gerçek hız / klibin doğal hızı. Üst sınırlar aşırı hızlandırmayı önler; hız 0'a inerken klip de yavaşlar (ayak kaymaz).
  const MAX={walk:1.35,chase:1.25,search:1.5,suspicious:1.5,move:1.5},ts=s=>{const n=this._nat(k,s);return n>0?clamp(v/n,0,MAX[s]||1.4):1;};
  k.rig.update(want,{idle:1,turnL:1,turnR:1,attack:1,walk:ts('walk'),move:ts('move'),run:ts('chase'),chase:ts('chase'),search:ts('search'),suspicious:ts('suspicious')},dt);
  // ayak oturtma: klip başına ölçülen kaymanın ağırlıklı ortalaması
  let gy=0;for(const s of STATES)if(k.rig.A[s]&&k.info[s])gy+=k.rig.w[s]*k.info[s].ground;k.body.position.y=gy;k.body.rotation.z=0;
  // alevler: normalde sıcak sarı, oyuncuyu fark edince koyu kırmızı (0,4 sn'de geçer). Alev hareketin tersine hafifçe yatar ve hızla uzar.
  k.al+=((noticed?1:0)-k.al)*Math.min(1,dt*5);const a=k.al,t=this.time;
  k.fm.core.color.setRGB(lerp(1,.78,a),lerp(.86,.07,a),lerp(.6,.04,a));k.fm.halo.color.setRGB(lerp(1,.55,a),lerp(.66,.02,a),lerp(.34,.02,a));k.fm.halo.opacity=lerp(.3,.5,a);
  let lean=null;if(k.flames.length){const bn=k.flames[0].core.parent,q=bn.getWorldQuaternion(this._q||(this._q=new THREE.Quaternion())).invert();
   lean=(this._lv||(this._lv=new THREE.Vector3())).set(-k.vx*.012,0,-k.vz*.012).clampLength(0,.03).applyQuaternion(q);}
  const stretch=1+Math.min(v,2.5)*.12;
  // yakalarken alevler şiddetle titrer: yüksek frekans, düzensiz sıçramalar, büyüme ve yana savrulma (0,3 sn'de tam güç)
  const vio=k.ct>0?clamp(k.ct/.3,0,1):0;
  for(const f of k.flames){const q=f.ph,sp=1+a*.6+vio*1.8,fl=.88+.07*Math.sin(t*9.1*sp+q)+.04*Math.sin(t*23.7*sp+q*2.3)+.03*Math.sin(t*3.3+q*5)+vio*(.22*Math.sin(t*37+q*3)+.3*(Math.random()-.5)),big=(1+.2*a)*(1+.35*vio);
   const cw=.034*big*f.inv,hw=.1*big*f.inv;f.core.scale.set(cw*(.92+.08*fl),cw*1.7*Math.max(.4,fl)*stretch*(1+.3*vio),1);f.halo.scale.set(hw*fl,hw*fl,1);
   const lx=lean?lean.x*f.inv:0,ly=lean?lean.y*f.inv:0,lz=lean?lean.z*f.inv:0,jx=vio*(Math.sin(t*23+q*4)*.005+(Math.random()-.5)*.004)*f.inv,jz=vio*Math.sin(t*19+q*2)*.004*f.inv;
   f.core.position.set(f.base.x+lx+jx+Math.sin(t*6.1+q)*.0015*f.inv,f.base.y+ly+.006*f.inv*(fl-.85),f.base.z+lz+jz);f.halo.position.set(f.base.x+lx*.5+jx*.5,f.base.y+ly*.5,f.base.z+lz*.5+jz*.5);}
  if(k.flames.length){k.flames[0].core.getWorldPosition(this._v||(this._v=new THREE.Vector3()));k.fy=this._v.y;}
 }
 _ragTex(){
  if(this._rag)return this._rag;const c=document.createElement('canvas');c.width=64;c.height=256;const x=c.getContext('2d');x.fillStyle='#000';x.fillRect(0,0,64,256);x.fillStyle='#fff';
  x.beginPath();x.moveTo(6,0);x.lineTo(58,0);let y=0;for(;y<256;y+=16){x.lineTo(58-Math.random()*14-y*.05,y);}x.lineTo(32+Math.random()*10,256);for(y=240;y>0;y-=16){x.lineTo(6+Math.random()*14+y*.05,y);}x.closePath();x.fill();
  x.fillStyle='#000';for(let i=0;i<9;i++){x.beginPath();x.ellipse(16+Math.random()*32,30+Math.random()*210,2+Math.random()*5,4+Math.random()*9,0,0,6.3);x.fill();}
  return this._rag=new THREE.CanvasTexture(c);
 }
 _canvasTex(img){let t=this.texCache.get(img);if(!t){t=new THREE.CanvasTexture(img);t.colorSpace=THREE.SRGBColorSpace;this.texCache.set(img,t);}return t;}

 /* ---------- oyuncu karakteri (arkadan ve izometrik kamerada görünür) ---------- */
 _player(){
  const g=new THREE.Group(),coat=new THREE.MeshStandardMaterial({color:'#2c1e17',roughness:.85}),skin=new THREE.MeshStandardMaterial({color:'#6e5040',roughness:.8}),dark=new THREE.MeshStandardMaterial({color:'#141117',roughness:.9});
  const hips=new THREE.Group();hips.name='hips';hips.position.y=.25;g.add(hips);
  const legG=new THREE.CapsuleGeometry(.026,.18,4,8);legG.translate(0,-.12,0);
  for(const [n,s] of [['legL',-1],['legR',1]]){const l=new THREE.Group();l.name=n;l.position.x=s*.038;l.add(new THREE.Mesh(legG,dark));hips.add(l);}
  const torso=new THREE.Group();torso.name='torso';hips.add(torso);
  const body=new THREE.Mesh(new THREE.CylinderGeometry(.06,.092,.29,12),coat);body.position.y=.14;torso.add(body);
  const skirt=new THREE.Mesh(new THREE.CylinderGeometry(.092,.1,.12,12,1,true),coat);skirt.position.y=-.03;torso.add(skirt);
  const head=new THREE.Group();head.name='head';head.position.y=.33;torso.add(head);
  head.add(new THREE.Mesh(new THREE.SphereGeometry(.045,16,12),skin));
  const brim=new THREE.Mesh(new THREE.CylinderGeometry(.075,.075,.008,20),dark);brim.position.y=.03;head.add(brim);
  const crown=new THREE.Mesh(new THREE.CylinderGeometry(.044,.048,.07,16),dark);crown.position.y=.07;head.add(crown);
  const armG=new THREE.CapsuleGeometry(.02,.16,4,8);armG.translate(0,-.1,0);
  for(const [n,s] of [['armL',-1],['armR',1]]){const a=new THREE.Group();a.name=n;a.position.set(s*.08,.26,0);a.add(new THREE.Mesh(armG,coat));torso.add(a);if(s>0){const lamp=new THREE.Group();lamp.name='lantern';lamp.position.set(0,-.22,.03);const glass=new THREE.Mesh(new THREE.CylinderGeometry(.022,.022,.05,10),new THREE.MeshStandardMaterial({color:'#ffcf80',emissive:'#ffb050',emissiveIntensity:2}));lamp.add(glass);const cap=new THREE.Mesh(new THREE.CylinderGeometry(.012,.028,.02,10),dark);cap.position.y=.034;lamp.add(cap);a.add(lamp);this.lanternGlass=glass;this.lantern=lamp;}}
  g.traverse(o=>{if(o.isMesh){o.castShadow=false;o.receiveShadow=true;}});
  // AnimationMixer: yürüme ve bekleme klipleri, hıza göre karışır
  const qx=a=>new THREE.Quaternion().setFromEuler(new THREE.Euler(a,0,0)).toArray(),T=[0,.2,.4,.6,.8];
  const swing=(amp)=>[...qx(amp),...qx(0),...qx(-amp),...qx(0),...qx(amp)];
  const walk=new THREE.AnimationClip('walk',.8,[
   new THREE.QuaternionKeyframeTrack('legL.quaternion',T,swing(.55)),new THREE.QuaternionKeyframeTrack('legR.quaternion',T,swing(-.55)),
   new THREE.QuaternionKeyframeTrack('armL.quaternion',T,swing(-.4)),new THREE.QuaternionKeyframeTrack('armR.quaternion',T,[...qx(-.75),...qx(-.68),...qx(-.75),...qx(-.68),...qx(-.75)]),
   new THREE.VectorKeyframeTrack('hips.position',T,[0,.25,0, 0,.262,0, 0,.25,0, 0,.262,0, 0,.25,0]),
   new THREE.QuaternionKeyframeTrack('torso.quaternion',[0,.4,.8],[...new THREE.Quaternion().setFromEuler(new THREE.Euler(.08,.06,0)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(.08,-.06,0)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(.08,.06,0)).toArray()])]);
  const idle=new THREE.AnimationClip('idle',3,[
   new THREE.VectorKeyframeTrack('torso.scale',[0,1.5,3],[1,1,1, 1.02,1.015,1.02, 1,1,1]),
   new THREE.QuaternionKeyframeTrack('head.quaternion',[0,1.5,3],[...new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-.15,0)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(.05,.18,0)).toArray(),...new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-.15,0)).toArray()]),
   new THREE.QuaternionKeyframeTrack('armR.quaternion',[0,3],[...qx(-.72),...qx(-.72)])]);
  this.playerMixer=new THREE.AnimationMixer(g);this.playerRig=new Rig(this.playerMixer,{idle:this.playerMixer.clipAction(idle),walk:this.playerMixer.clipAction(walk)});this.mixers.push(this.playerMixer);
  this._contact(g,.26,.22,.5);
  this.player=g;
 }
 /* GLB Silas Crowe (engine/silas.js): yedek figürün yerine geçer. Yedek figür ve onun fener camı bırakılır (bir daha kullanılmaz).
    Silas'ın mikseri motorun genel listesinde değildir: kamera ve bakış hesaplandıktan sonra, ışıktan önce güncellenir. */
 _useSilas(s){
  const old=this.player;
  // ortak geometri (temas lekesi) ve motor malzemeleri silinmez; dokular (lekenin dokusu) malzemeyle birlikte silinmez
  if(old){old.traverse(o=>{if(o.isMesh){if(!o.userData.shared)o.geometry.dispose();const m=o.material;if(m&&!Object.values(this.mats).includes(m))m.dispose();}});}
  this.mixers=this.mixers.filter(m=>m!==this.playerMixer);if(this.playerMixer)this.playerMixer.uncacheRoot(this.playerMixer.getRoot());
  this.playerMixer=null;this.playerRig=null;this.lantern=null;this.lanternGlass=null;
  this._contact(s.root,.26,.22,.5);
  this.silas=s;this.player=s.root;this.playerSrc=s.src;
 }
 _fpLamp(){
  const o=this.inst('handlamp');if(!o)return;const s=.13/this.models.handlamp.size.y;o.scale.multiplyScalar(s);
  o.rotation.y=-Math.PI/2+.38;o.rotation.x=.05;const g=new THREE.Group();g.add(o);g.position.set(.15,-.14,-.3);
  // metal gövde: yansıma haritası + gerçekçi metal/pürüzlülük (Meshy dokusunun metal haritası yoksa elle)
  o.traverse(c=>{if(c.isMesh){c.castShadow=false;c.receiveShadow=false;const m=c.material=c.material.clone();m.fog=false;
   if(!m.metalnessMap){m.metalness=.72;m.roughness=.4;}else{m.metalness=1;m.roughness=1;}
   m.envMap=this.env;m.envMapIntensity=.75;if(m.map){m.emissive=new THREE.Color('#ffe6c8');m.emissiveMap=m.map;m.emissiveIntensity=.012;}}});
  const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:this.mats.flameTex||null,color:'#ffe2b0',blending:THREE.AdditiveBlending,depthWrite:false,transparent:true,fog:false}));// fenerin camı modelin -X yüzünde: parıltı oraya bağlanır, model dönünce birlikte döner
  const hs=this.models.handlamp.size,anchor=new THREE.Object3D();anchor.position.set(-hs.x*.52,hs.y*.5,0);o.add(anchor);anchor.add(glow);glow.scale.setScalar(.06/o.scale.x);
  this.lensGlow=glow;this.fpLamp=g;this.cam.add(g);
 }

 /* ---------- toz ve ışık huzmesi ---------- */
 _dust(){
  const N=420,p=new Float32Array(N*3),ph=new Float32Array(N);for(let i=0;i<N;i++){p[i*3]=Math.random()*8-4;p[i*3+1]=Math.random()*1.7;p[i*3+2]=Math.random()*8-4;ph[i]=Math.random()*TAU;}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(p,3));g.setAttribute('ph',new THREE.BufferAttribute(ph,1));
  this.dustU={uT:{value:0},uC:{value:new THREE.Vector3()},uSP:{value:new THREE.Vector3()},uSD:{value:new THREE.Vector3(0,0,-1)},uI:{value:0},uPx:{value:1}};
  const m=new THREE.ShaderMaterial({uniforms:this.dustU,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,
   vertexShader:`attribute float ph;uniform float uT,uI,uPx;uniform vec3 uC,uSP,uSD;varying float vA;
    void main(){vec3 p=position;p.x+=sin(uT*.3+ph)*.25;p.y+=sin(uT*.21+ph*1.7)*.12;p.z+=cos(uT*.27+ph)*.25;
     p.xz=uC.xz+mod(p.xz-uC.xz+4.,8.)-4.;p.y=mod(p.y,1.7);
     vec3 d=p-uSP;float L=length(d);float c=dot(d/L,uSD);float cone=smoothstep(.80,.93,c)/(1.+L*L*.08);
     vA=uI*cone*.9;vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=uPx*(10./-mv.z);}`,
   fragmentShader:`varying float vA;void main(){vec2 q=gl_PointCoord-.5;float r=dot(q,q);if(r>.25)discard;gl_FragColor=vec4(1.,.96,.9,vA*.55*(1.-r*4.));}`});
  this.dust=new THREE.Points(g,m);this.dust.frustumCulled=false;this.scene.add(this.dust);
 }
 _beam(){
  // fener huzmesi: içi boş koni, kenarlarda ve uzakta sönen toplamalı renk (ucuz "hacimsel ışık")
  const L=4.2,g=new THREE.ConeGeometry(Math.tan(.5)*L,L,32,1,true);g.translate(0,-L/2,0);g.rotateX(-Math.PI/2);
  const m=new THREE.ShaderMaterial({uniforms:{uI:{value:0}},transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide,
   vertexShader:`varying float vZ;varying vec3 vN,vV;void main(){vZ=-position.z/${L.toFixed(1)};vec4 mv=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-mv.xyz);gl_Position=projectionMatrix*mv;}`,
   fragmentShader:`uniform float uI;varying float vZ;varying vec3 vN,vV;void main(){float f=pow(1.-abs(dot(vN,vV)),2.);float a=uI*.028*(1.-f)*(1.-vZ)*smoothstep(0.,.08,vZ);gl_FragColor=vec4(1.,.95,.86,a);}`});
  this.beam=new THREE.Mesh(g,m);this.beam.renderOrder=3;this.beam.frustumCulled=false;this.scene.add(this.beam);
 }

 /* ---------- retro geçiş: düşük çözünürlük + renk basamaklama + Bayer titreşimi ---------- */
 _retroPass(){
  this.rt=new THREE.WebGLRenderTarget(4,4,{depthBuffer:true,samples:0});this.rt.texture.minFilter=this.rt.texture.magFilter=THREE.NearestFilter;
  this.postScene=new THREE.Scene();this.postCam=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  this.postMat=new THREE.ShaderMaterial({uniforms:{tD:{value:this.rt.texture},uRes:{value:new THREE.Vector2(4,4)},uLv:{value:20}},
   vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`,
   fragmentShader:`uniform sampler2D tD;uniform vec2 uRes;uniform float uLv;varying vec2 vUv;
    float bayer(vec2 p){ivec2 i=ivec2(mod(p,4.));int k=i.x+i.y*4;float m[16]=float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);return m[k]/16.-.5;}
    void main(){vec3 c=texture2D(tD,vUv).rgb;c=toneMapping(c);c=linearToOutputTexel(vec4(c,1.)).rgb;
     c=floor(c*uLv+.5+bayer(gl_FragCoord.xy)*.9)/uLv;c=mix(c,c*vec3(1.04,.97,.9),.6);gl_FragColor=vec4(c,1.);}`});
  this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.postMat));
 }

 /* ---------- boyut ve kalite ---------- */
 resize(w,h){this.cssW=w;this.cssH=h;this.cam.aspect=w/h;this._applyRes();}
 setRetro(on){if(this.retro===on)return;this.retro=on;this.R.shadowMap.enabled=!on;
  for(const t of this.worldTex||[]){t.magFilter=on?THREE.NearestFilter:THREE.LinearFilter;t.anisotropy=on?1:this.aniso;t.needsUpdate=true;}
  this.canvas.classList.toggle('retro',on);this.scene.traverse(o=>{if(o.material&&o.material.isMaterial&&!o.material.isShaderMaterial)o.material.needsUpdate=true;});this._applyRes();}
 _applyRes(){
  const w=this.cssW||800,h=this.cssH||450,dpr=window.devicePixelRatio||1;
  if(this.retro){this.pr=clamp(240/h,.15,1);}
  else{const q=this.q,want=Math.max(dpr,q.minH/h);this.prMax=Math.min(q.pr,want,this.V.isTouch?Math.max(1,dpr):2);if(this.pr==null||this.pr>this.prMax||this.prWasRetro)this.pr=this.prMax;}
  this.prWasRetro=this.retro;
  this.R.setPixelRatio(this.pr);this.R.setSize(w,h,false);
  const bw=Math.max(1,Math.round(w*this.pr)),bh=Math.max(1,Math.round(h*this.pr));this.rt.setSize(bw,bh);this.postMat.uniforms.uRes.value.set(bw,bh);if(this.hdr)this.hdr.setSize(bw,bh);
  const hw=Math.max(1,bw>>1),hh=Math.max(1,bh>>1);for(const t of [this.aoA,this.aoB,this.blA,this.blB])if(t)t.setSize(hw,hh);
  this.cam.updateProjectionMatrix();
 }
 // kare süresi uzarsa çözünürlüğü düşür, rahatsa yükselt (en az 0.75×, retroda sabit)
 _adapt(dt){
  if(this.retro)return;this.adT=(this.adT||0)+dt;this.adMs=(this.adMs||16)*.95+dt*1000*.05;if(this.adT<1.5)return;this.adT=0;
  const old=this.pr;const lo=Math.max(.6,this.prMax*.6);if(this.adMs>24&&this.pr>lo)this.pr=Math.max(lo,this.pr-.15);else if(this.adMs<17&&this.pr<this.prMax)this.pr=Math.min(this.prMax,this.pr+.1);
  if(old!==this.pr)this._applyRes();
 }

 /* ---------- kamera ---------- */
 setMode(m){if(m===this.mode)return;this.fromPose={p:this.cam.position.clone(),q:this.cam.quaternion.clone(),fov:this.cam.fov};this.blend=0;this.mode=m;}
 _targetPose(dt){
  const V=this.V,P=V.P,G=V.G,WH=this.WH,out=this.camPose,mode=this.mode;
  const a=P.a,fx=Math.cos(a),fz=Math.sin(a),pitch=Math.atan(P.pitch||0);
  const moving=P.spd>.3?1:0,bob=Math.sin(P.bob)*moving*.012,sway=Math.cos(P.bob*.5)*moving*.008;
  const e=new THREE.Euler(0,0,0,'YXZ');let fov=clamp(2*Math.atan(Math.tan(36*Math.PI/180)/this.cam.aspect)*180/Math.PI,46,74);
  if(mode==='fp'||G.hidden&&mode!=='iso'){
   let px=P.x,pz=P.y;if(G.hidden){const f=FACE[G.hidden.face!=null?G.hidden.face:0];px=G.hidden.x+f[0]*.17;pz=G.hidden.y+f[1]*.17;}
   // Silas modeliyle göz hizası modelin kendi gözü (1,85 m boyda ≈ 0,65 birim); dolapta eski yükseklik kalır
   const eye=this.silas&&!G.hidden?this.silas.eyeY:EYE;
   out.p.set(px-fz*sway,eye+bob,pz+fx*sway);e.set(pitch,-a-Math.PI/2,0);
  }else if(mode==='tp'){
   // omuz üstü takip: kamera arkaya çekilir, duvara değerse yaklaşır
   let d=1.05;for(let k=.2;k<=1.05;k+=.05){const x=P.x-fx*k,y=P.y-fz*k;if(V.solid(x,y)){d=Math.max(.25,k-.12);break;}}
   const sx=-fz*.16,sz=fx*.16;out.p.set(P.x-fx*d+sx,EYE+.2-pitch*.3,P.y-fz*d+sz);
   e.set(pitch*.8-.2,-a-Math.PI/2,0);
  }else{
   // izometrik 2.5D: güneyden ve yukarıdan bakar, ekranın yukarısı her zaman kuzey (oyunun kuş bakışı kontrolleriyle aynı)
   const cx=V.CAM.x,cz=V.CAM.y;out.p.set(cx,7.4,cz+5.2);e.set(-Math.atan2(7.4,5.2),0,0);fov=32;
  }
  out.q.setFromEuler(e);out.fov=fov;
 }
 _updateCamera(dt){
  this._targetPose(dt);const c=this.cam,t=this.camPose;
  if(this.blend<1&&this.fromPose){this.blend=Math.min(1,this.blend+dt/.75);const k=smooth(this.blend);c.position.lerpVectors(this.fromPose.p,t.p,k);c.quaternion.slerpQuaternions(this.fromPose.q,t.q,k);c.fov=lerp(this.fromPose.fov,t.fov,k);}
  else{c.position.copy(t.p);c.quaternion.copy(t.q);c.fov=t.fov;}
  const G=this.V.G;
  if(G.state==='caught'&&this.catchK&&this.V.catchScene)this._catchCam(c,this.catchK);else this._ccq=null;
  if(G.shake>0&&this.V.set.shake){c.position.x+=(Math.random()-.5)*G.shake*.05;c.position.y+=(Math.random()-.5)*G.shake*.05;}
  c.updateProjectionMatrix();
  // izometrikte duvarlar alçalır (kesit görünüm), tavan ve avizeler gizlenir
  const wk=this.mode==='iso'?.32:1;this.wallK+=(wk-this.wallK)*Math.min(1,dt*6);if(Math.abs(this.wallK-wk)<.002)this.wallK=wk;
  this.walls.scale.y=this.wallK;this.ceil.visible=this.wallK>.95;for(const p of this.props)p.visible=this.wallK>(p.userData.ceil?.95:.9);
  this.fog.density=this.mode==='iso'?.03:.085;
 }

 /* yakalama kamerası: kamera 0,45 sn'de bekçinin başına (mumlara) döner. Birinci şahısta bekçiye doğru 0,2 birim çekilir ve
    görüş açısı daralır; arkadan takipte kamera biraz yükselip bekçiye bakar; izometrikte bekçiye yaklaşır. Kavrama anında
    (1,05 sn) kısa bir sarsıntı (ayarlardaki "sarsıntı" kapalıysa yok). Oyunun kendi kamera hesabının üstüne uygulanır. */
 _catchCam(c,k){
  const t=k.ct||0,V3=THREE.Vector3,tg=this._ct1||(this._ct1=new V3());
  if(k.head)k.head.getWorldPosition(tg);else tg.set(k.root.position.x,k.root.position.y+.75,k.root.position.z);   // bakış noktası: kafa (mumluk)
  const w=smooth(clamp(t/.45,0,1)),pull=smooth(clamp((t-.55)/.5,0,1));
  if(this.mode==='fp'){const d=(this._ct2||(this._ct2=new V3())).subVectors(tg,c.position);d.y=0;const L=d.length();if(L>.3)c.position.addScaledVector(d.normalize(),Math.min(.2,L-.3)*pull);c.fov-=6*pull;}
  else if(this.mode==='tp'){c.position.y+=.15*w;}
  else{const d=(this._ct2||(this._ct2=new V3())).subVectors(tg,c.position);c.position.addScaledVector(d,.42*w);}
  const m=(this._ctm||(this._ctm=new THREE.Matrix4())).lookAt(c.position,tg,c.up),q=(this._ctq||(this._ctq=new THREE.Quaternion())).setFromRotationMatrix(m);
  c.quaternion.slerp(q,w*(this.mode==='iso'?.7:1));
  if(this.V.set.shake){const s=t>1.05?.9*Math.exp(-(t-1.05)*5):0;if(s>.01){c.rotateX((Math.random()-.5)*.05*s);c.rotateY((Math.random()-.5)*.05*s);c.rotateZ((Math.random()-.5)*.03*s);c.position.y+=(Math.random()-.5)*.03*s;}}
 }
 /* ---------- ışık ---------- */
 // fener gücü (0–1): oyunun aç/kapa düğmesi ve pil/enerji düşüşü (G.fi) aynen
 _fi(){const G=this.V.G;return G.flashOn&&G.fi>0&&!G.hidden?G.fi:0;}
 /* bakış (ışık) yönü: huzme eli takip eder ama bir tık geriden gelir (fenerin ağırlığı). Silas'ta kol bu yöne göre feneri tutar. */
 _aimDir(dt){
  const P=this.V.P,a=P.a,pitch=Math.atan(P.pitch||0);
  const dirY=this.mode==='iso'?-.25:Math.sin(pitch)-.05,want=this.tmpQ2||(this.tmpQ2=new THREE.Vector3());want.set(Math.cos(a),dirY,Math.sin(a)).normalize();
  if(this.blend<1||this.spDir.dot(want)<.5)this.spDir.copy(want);else this.spDir.lerp(want,Math.min(1,dt*13)).normalize();
 }
 _updateLights(){
  const V=this.V,G=V.G,P=V.P,t=G.time,set=V.set;
  const dt=this.dtLast||1/60;
  this.hemi.intensity=.3+(G.amb||0)*2+(set.bright||0)*.8;
  this.moon.intensity=.19+(set.bright||0)*.25;
  // el feneri: fiziksel düşüş, yumuşak kenar ve reflektör deseni. Güç 24 → 15: yakın yüzeyler artık beyaza patlamaz,
  // yakın mesafedeki fazlalığı ayrıca son işlemdeki yumuşak tavan (soft knee) toplar.
  const fi=this._fi(),R=G.flashR||1;
  this.spot.intensity=fi*15*R;this.spot.distance=9.5*R;this.spot.angle=.6;this.spot.castShadow=!this.retro&&this.q.shadow>0;
  const a=P.a,fx=Math.cos(a),fz=Math.sin(a);
  const sp=this.tmpV;const S=this.silas&&this.silas.lensPos&&!G.hidden?this.silas:null;
  // Silas: ışık fenerin lensinden, fenerin kendi ekseni yönünde çıkar (kol IK'sı feneri bakış yönüne tutar)
  if(S){sp.copy(S.lensPos);}
  else if(this.mode==='fp'&&this.blend>=1){sp.set(.07,-.09,-.46).applyQuaternion(this.cam.quaternion).add(this.cam.position);}
  else{sp.set(P.x+fx*.12-fz*.08,.3,P.y+fz*.12+fx*.08);}
  this.spot.position.copy(sp);
  const dir=S?S.lensDir:this.spDir;
  this.spot.target.position.set(sp.x+dir.x*3,sp.y+dir.y*3,sp.z+dir.z*3);this.spot.target.updateMatrixWorld();
  if(this.lensGlow){this.lensGlow.material.opacity=fi;this.lensGlow.visible=fi>0;}
  if(this.lanternGlass)this.lanternGlass.material.emissiveIntensity=.4+fi*2.2;
  // huzme ve toz
  this.beam.visible=fi>0&&!this.retro;this.beam.position.copy(sp);this.beam.lookAt(this.spot.target.position);this.beam.material.uniforms.uI.value=fi;
  const U=this.dustU;U.uT.value=t;U.uC.value.set(P.x,0,P.y);U.uSP.value.copy(sp);U.uSD.value.copy(this.spot.target.position).sub(sp).normalize();U.uI.value=fi;U.uPx.value=this.R.getPixelRatio()*(this.cssH||600)/600;
  // havuz ışıkları: en yakın oda ışıkları + bekçi
  const cand=[];
  // mum rengi: sıcak ama turuncu değil (oyunun [1,.66,.3] tonu beyaza doğru yarı yarıya açılır)
  const wc=(r,g,b)=>[r,lerp(g,.84,.5),lerp(b,.66,.5)];
  for(const L of V.LIGHTS){const d=Math.hypot(L.x-P.x,L.y-P.y);if(d>=13)continue;
   // başka odadaki ışık gölgesiz olduğu için duvardan sızar: önceliği ve gücü düşürülür
   const inRoom=P.x>L.x0-.6&&P.x<L.x1+.6&&P.y>L.y0-.6&&P.y<L.y1+.6,k=inRoom?1:.35;
   const c=wc(L.r,L.g,L.b);cand.push([inRoom?d:d*1.8+2,L.x,L.y,L.rad,k*L.bi*(.82+.12*Math.sin(t*9+L.t0)+.06*Math.sin(t*23+L.t0*3)),c[0],c[1],c[2],L.rad>4?1.35:.55]);}
  G.ghosts.forEach((gh,i)=>{const d=Math.hypot(gh.x-P.x,gh.y-P.y);if(d>=14)return;const k=(this.ghostObjs||[])[i];
   // GLB bekçi: ışık mum alevlerinin yüksekliğinde ve renginde (sıcak sarı → koyu kırmızı)
   // titreşim: birbirine oranı tam olmayan üç yavaş/orta frekans (mum alevi gibi, ±%8; ani sönme yok)
   if(k&&k.ext){const a=k.al,vio=k.ct>0?clamp(k.ct/.3,0,1):0,fl=.92+.04*Math.sin(t*7.3+gh.t)+.025*Math.sin(t*13.1+gh.t*1.7)+.015*Math.sin(t*2.3+gh.t*.3)
     +vio*(.25*Math.sin(t*29+gh.t)+.35*(Math.random()-.5));                 // yakalarken ışık da şiddetle titrer
    cand.push([d*.6,gh.x,gh.y,2.6,lerp(.3,.36,a)*fl,lerp(1,.72,a),lerp(.72,.05,a),lerp(.45,.03,a),k.fy||.9]);}
   else cand.push([d*.6,gh.x,gh.y,2.8,.32*(.85+.15*Math.sin(t*3+gh.t)),1,.66,.42,1.5]);});
  if(G.comp)cand.push([0,G.pirl.x,G.pirl.y,1.6,.5,G.pirlRed?1:1,G.pirlRed?.3:.8,G.pirlRed?.2:.45,.55]);
  cand.sort((p,q)=>p[0]-q[0]);
  this.pool.forEach((l,i)=>{const c=i<this.q.pool?cand[i]:null;if(!c){l.intensity=0;return;}l.position.set(c[1],c[8]>1.2&&c[8]<1.45?this.WH-.75:c[8],c[2]);l.distance=c[3]*1.55;l.color.setRGB(c[5],c[6],c[7]);l.intensity=c[4]*30*(c[3]>4?1.6:1);});
  // fenerin kendi camından çevreye yayılan sıcak ışık (oyuncuyu ve eldeki feneri aydınlatır)
  const ll=this.lanternLight;
  // Silas: hüzmenin çevresine saçılan yumuşak dolgu (duvardan sekme). Lensin 30 cm önünde: eli patlatmaz, çevreyi az aydınlatır.
  // Fener kapalıyken sıfır. Yeni ışık yok, aynı nokta ışık.
  if(S){ll.position.copy(sp).addScaledVector(dir,.3);ll.distance=1.4;ll.intensity=fi*(this.mode==='fp'?.12:.3);}
  else if(this.mode==='fp'&&this.blend>=1){ll.position.set(.12,-.08,-.22).applyQuaternion(this.cam.quaternion).add(this.cam.position);ll.distance=.7;ll.intensity=.06+fi*.14;}
  else{ll.position.set(P.x+fx*.05-fz*.1,.3,P.y+fz*.05+fx*.1);ll.distance=2.2;ll.intensity=.5+fi*3.5;}
 }

 /* ---------- çizim ---------- */
 render(dt){
  if(!this.ready||!this.built)return false;const t0=performance.now();this._frameT=t0;this.R.info.reset();
  const V=this.V,G=V.G,P=V.P;this.time=G.time;this.dtLast=dt;
  this.setMode(V.view());
  this._syncEnts();this._syncGhosts();this._updateCamera(dt);this._aimDir(dt);
  // Silas: kamera ve bakış hesaplandıktan sonra (birinci şahısta el kameraya göre konur), ışıktan önce (ışık lensten çıkar)
  if(this.silas)this.silas.update(dt,{P,G,mode:this.mode,blend:this.blend,aim:this.spDir,cam:this.cam,fi:this._fi()});
  this._updateLights();
  // ilan panoları kameraya döner; izometrikte ekrana paralel durur
  const cp=this.cam.position,iso=this.mode==='iso';
  for(const [,r] of this.ents){if(!r.o||!r.o.visible)continue;if(r.kind==='bill'){if(iso)r.o.quaternion.copy(this.cam.quaternion);else{r.o.rotation.set(0,Math.atan2(cp.x-r.o.position.x,cp.z-r.o.position.z),0);}}
   // uzak nesneleri çizme (sis zaten saklıyor)
   const dx=r.o.position.x-P.x,dz=r.o.position.z-P.y;if(!iso&&dx*dx+dz*dz>196)r.o.visible=false;}
  for(const p of this.props){if(!p.visible)continue;const dx=p.position.x-P.x,dz=p.position.z-P.y;if(!iso&&dx*dx+dz*dz>196)p.visible=false;}
  // kapı
  if(this.door){const img=G.hasKey&&V.S.doorOpen?V.S.doorOpen:V.S.door;if(img&&this.doorState!==img){this.doorState=img;const tx=this._canvasTex(img);this.door.material.map=tx;this.door.material.needsUpdate=true;}}
  // oyuncu modeli
  // (Silas kendi güncellemesinde yerleşir ve canlanır; birinci şahısta ana model gizlenir, yerine ayrı kol modeli çizilir)
  if(!this.silas){
  const pl=this.player,showP=this.mode!=='fp'&&!G.hidden;pl.visible=showP||this.blend<1&&this.mode!=='fp';
  pl.position.set(P.x,0,P.y);pl.rotation.y=-P.a+Math.PI/2;
  // yedek figür: bekleme / yürüme (oyunda koşu eşiği 3.4)
  const spd=Math.hypot(P.vx,P.vy),w=clamp(spd/2.2,0,1),rn=this.playerRig.has('run')?clamp((spd-3)/.7,0,1):0;
  this.playerRig.update({idle:1-w,walk:w*(1-rn),run:w*rn},{walk:.55+spd/2.7*.9,run:.7+spd/4.5*.5},dt,9);}
  if(this.fpLamp)this.fpLamp.visible=this.mode==='fp'&&this.blend>=.6&&!G.hidden;
  if(this.fpLamp){const mv=P.spd>.3?1:0;this.fpLamp.position.set(.15+Math.cos(P.bob*.5)*mv*.006,-.14+Math.abs(Math.sin(P.bob))*mv*.008,-.3);this.fpLamp.rotation.z=-(P.w||0)*.03;}
  // alev titremesi
  this.world.traverse(o=>{if(o.isSprite&&o.userData.flame!=null){const f=.85+.1*Math.sin(G.time*11+o.userData.flame)+.05*Math.sin(G.time*27+o.userData.flame*2);o.material.opacity=1;o.scale.y=o.scale.x*1.5*f;}});
  for(const m of this.mixers)m.update(dt);
  // izometrikte fare ile nişan için oyuncunun ekran konumu
  if(iso||this.mode==='tp'){const v=this.tmpV.set(P.x,.3,P.y).project(this.cam);V.PS.x=(v.x*.5+.5)*this.cssW;V.PS.y=(-v.y*.5+.5)*this.cssH;}else{V.PS.x=this.cssW/2;V.PS.y=this.cssH/2;}
  this._updateMirrors();
  if(this.retro){this.R.setRenderTarget(this.rt);this.R.render(this.scene,this.cam);this.R.setRenderTarget(null);this.R.render(this.postScene,this.postCam);}
  else{this.R.setRenderTarget(this.hdr);this.R.render(this.scene,this.cam);this._post();}
  if(this._stale)this._flushStale();                                       // yeni dünyanın ilk karesinden sonra: eski dünyayı bırak
  this._adapt(dt);
  const ms=performance.now()-t0;this.ms=this.ms*.9+ms*.1;this.frames++;this.fpsT+=dt;if(this.fpsT>=1){this.fps=Math.round(this.frames/this.fpsT);this.frames=0;this.fpsT=0;}
  return true;
 }
 project(x,y,z){const v=this.tmpV.set(x,z,y).project(this.cam);return v.z>1||v.z<-1?null:{x:(v.x*.5+.5)*this.cssW,y:(-v.y*.5+.5)*this.cssH};}
 /* asset durumu: hangi model/doku nereden geldi, ne yüklenemedi */
 assetReport(){const r=this.assets.report();return {
  karakterler:{bekci:this.chars.keeper?this.chars.keeper.src:'yedek (yordamsal)',silas:this.playerSrc||'yedek (yordamsal)',silasAyrinti:this.silas?this.silas.report():null,
   bekciKlipleri:this.chars.keeper?Object.fromEntries(STATES.map(s=>[s,this.chars.keeper.clips[s]?this.chars.keeper.clips[s].name:null])):null,
   bekciBoy:this.chars.keeper?{birim:+this.chars.keeper.height.toFixed(3),metre:+(this.chars.keeper.height/this._metre()).toFixed(2)}:null,
   bekciMum:this.chars.keeper?(this.chars.keeper.tips||[]).length:null},
  modeller:Object.fromEntries(Object.entries(this.models).map(([k,m])=>[k,m.src])),dekor:Object.keys(this.decorModels||{}),dekorSayisi:this.decorStats,
  dokular:this.texInfo,odalar:this.roomThemes,ktx2:r.ktx2,cozuculer:r.decoders,yuklenen:r.loaded.length,hatalar:r.errors};}
 stats(){const i=this.R.info;return {quality:this.q.label,ssao:this.q.ssao,bloom:this.q.bloom,fps:this.fps,cpuMs:+this.ms.toFixed(2),calls:i.render.calls,tris:i.render.triangles,pr:+this.pr.toFixed(2),buffer:[this.R.domElement.width,this.R.domElement.height],retro:this.retro,shadows:this.R.shadowMap.enabled&&this.spot.castShadow,aniso:this.aniso,maxTex:this.maxTex,mode:this.mode,loadMs:this.loadMs,models:Object.keys(this.models).length,textures:i.memory.textures,geometries:i.memory.geometries};}
}
