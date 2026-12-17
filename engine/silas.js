/* Fısıltı Konağı 2.0 · Silas Crowe oyuncu karakteri (iskeletli GLB) ve elindeki el feneri
   Oyunun hareketini, çarpışmasını ve hızlarını değiştirmez: oyuncunun konumunu (P.x, P.y), hızını (P.vx, P.vy) ve bakış yönünü
   (P.a, P.pitch) okur, karakteri buna göre çizer.
   - Ölçek: manifest heightM (1,85 m) × oyunun metresi (yedek figür 1,8 m kabul edilir: 1 m ≈ 0,38 birim).
   - Hareket klipleri yerinde oynar (kök hareket çıkarılır); her klibin oynatma hızı oyuncunun gerçek hızına bölünerek bulunur,
     aynı ailedeki klipler ortak adım fazıyla (sol ayağın yere değdiği an) kilitlenir: karışırken ayaklar birbirini kesmez, kaymaz.
   - Sağ kol: anatomik çözücü (_solveArm). Bilek hep doğal açıda; el yönü fenerden, ön kol elden, dirsek ön koldan çıkar; ön kol
     burulması doğal aralıkta tutulur. Fener ışık yönüne tutulur; gövde kendi klibini oynar (katmanlı tutuş).
   - Parmaklar fenerin gövdesine göre bir kez oturtulur (her parmak tek düzlemde kıvrılır; içine girmez, geriye bükülmez).
   - Palto: kalçaya bağlı 6 etek zinciri, bacak kemiklerine göre her karede dışarı itilir; koşarken arkaya savrulur.
   - Birinci şahıs: ana model gizlenir; yerine ayrı kol modeli (viewmodel: aynı modelin kol, el ve parmak üçgenleri) ekranın sağ altında.
   - Aşırı pozlama: karakter malzemesinde aydınlanma tavanı (yakın oda ışıkları eli ve paltoyu beyaza patlatmaz). */
import * as THREE from 'three';
import {Assets} from './assets.js';

const clamp=(v,a,b)=>v<a?a:v>b?b:v,lerp=(a,b,t)=>a+(b-a)*t,smooth=t=>t*t*(3-2*t);
const angDiff=(a,b)=>{let d=b-a;return Math.atan2(Math.sin(d),Math.cos(d));};
const frac=x=>x-Math.floor(x);
const D2R=Math.PI/180;

/* manifestte ad verilmezse kullanılan klipler (Meshy / Mixamo adları).
   sprint (run_fast_2_inplace) varsayılan olarak kapalı: ölçümde aynı hızda sağ ayağı klibin kendisinde kayıyor
   (basan ayak kayması %19, Running hızlandırılınca %8). Manifestte ad verilirse 3,3–3,8 birim/sn arasında Running'e karışır. */
const DEF_CLIPS={idle:'Idle_4',walk:'Walking',run:'Running',sprint:null,back:'Walk_Backward_inplace',
 turnL:'Idle_Step_Turn_Left',turnR:'Idle_Turn_Right',crouch:'CrouchLookAroundBow',crouchF:'Cautious_Crouch_Walk_Forward',
 crouchB:'Cautious_Crouch_Walk_Backward_inplace',crouchL:'Cautious_Crouch_Walk_Left_inplace',crouchR:'Cautious_Crouch_Walk_Right_inplace',
 collect:'Collect_Object',pickup:'Male_Bend_Over_Pick_Up'};
const LOCO=['walk','run','sprint'],BACK=['back','backRun'],CROUCH_MOVE=['crouchF','crouchB','crouchL','crouchR'];

/* kök hareketi çıkar: kalçanın yatay ilerlemesi (ve istenirse Y dönüşü) klipten silinir; dönen: dönüş açısı (rad, Y ekseni) */
function stripRoot(clip,yaw){
 const tp=clip.tracks.find(t=>/hips\.position$/i.test(t.name));
 if(tp){const v=tp.values,T=tp.times,n=T.length,d=T[n-1]-T[0]||1,dx=v[(n-1)*3]-v[0],dz=v[(n-1)*3+2]-v[2];
  for(let i=0;i<n;i++){const k=(T[i]-T[0])/d;v[i*3]-=dx*k;v[i*3+2]-=dz*k;}}
 let turn=0;
 if(yaw){const tq=clip.tracks.find(t=>/hips\.quaternion$/i.test(t.name));
  if(tq){const v=tq.values,q=new THREE.Quaternion(),tw=new THREE.Quaternion(),t0=new THREE.Quaternion();
   const twist=(y,w,o)=>{const l=Math.hypot(y,w)||1;return o.set(0,y/l,0,w/l);};
   twist(v[1],v[3],t0);const n=v.length/4;const tl=twist(v[(n-1)*4+1],v[(n-1)*4+3],new THREE.Quaternion());
   const d=t0.clone().invert().multiply(tl);turn=2*Math.atan2(d.y,d.w);
   for(let i=0;i<v.length;i+=4){q.set(v[i],v[i+1],v[i+2],v[i+3]);twist(q.y,q.w,tw);q.premultiply(tw.invert()).premultiply(t0);v[i]=q.x;v[i+1]=q.y;v[i+2]=q.z;v[i+3]=q.w;}}}
 return turn;
}
// kemik bul: Three adlardan ':' işaretini siler (mixamorig:RightHand → mixamorigRightHand)
const clean=s=>String(s||'').replace(/[\[\]\.:\/]/g,'');

export class Silas{
 /* yükleme: karakter ve fener şablonları (asset önbelleği), klipler, adım ölçümleri, tutuş oturtması. Başarısızsa null döner (yedek figür kalır). */
 static async load(eng,spec){
  const m=eng._metre(),H=(spec.heightM||1.85)*m;
  const tpl=await eng.assets.model({file:spec.file,height:H,yaw:spec.yaw,shadow:true});if(!tpl||!tpl.skinned)return null;
  const T=spec.torch||{};let ttpl=null;
  if(Assets.active(T))ttpl=await eng.assets.model({file:T.file,scale:1,shadow:false});
  const names=Object.assign({},DEF_CLIPS,spec.clips||{}),clips={},turns={};
  for(const [k,n] of Object.entries(names)){if(!n)continue;const c=tpl.anims.find(a=>a.name===n)||tpl.anims.find(a=>a.name.toLowerCase()===String(n).toLowerCase());if(!c)continue;
   const cc=c.clone();cc.name=c.name;turns[k]=stripRoot(cc,k==='turnL'||k==='turnR');clips[k]=cc;}
  if(!clips.idle||!clips.walk&&!clips.run){eng.assets._err('animasyon',spec.file,'Silas için Idle/Walk klibi yok, yedek figür kullanılıyor');return null;}
  // geri koşu: Running tersten (aynı klip ayrı eylem; ileri koşuyla aynı anda karışabilsin diye kopya)
  if(clips.run){const r=clips.run.clone();r.name=clips.run.name+'_geri';clips.backRun=r;}
  const meas={};for(const k of [...LOCO,...BACK,...CROUCH_MOVE,'idle','crouch','turnL','turnR'])if(clips[k])meas[k]=clips[k];
  let info={};try{info=eng._clipInfo(tpl,meas);}catch(e){console.warn('Silas klip ölçümü',e);}
  return new Silas(eng,spec,tpl,ttpl,clips,info,turns,m);
 }

 constructor(eng,spec,tpl,ttpl,clips,info,turns,m){
  this.eng=eng;this.spec=spec;this.tpl=tpl;this.ttpl=ttpl;this.clips=clips;this.info=info;this.turns=turns;this.m=m;this.H=tpl.size.y;
  this.src=spec.file;this.torchSrc=ttpl?spec.torch.file:null;
  const root=this.root=new THREE.Group(),body=this.body=new THREE.Group();root.add(body);root.name='silas';
  const o=this.o=Assets.instance(tpl);body.add(o);
  o.traverse(n=>{if(n.isMesh){n.castShadow=true;n.receiveShadow=true;if(n.isSkinnedMesh){this.mesh=this.mesh||n;n.computeBoundingSphere();n.boundingSphere.radius*=1.6;}}});
  const bones=this.mesh.skeleton.bones,B=nm=>bones.find(b=>b.name==='mixamorig'+nm)||bones.find(b=>new RegExp(nm+'$','i').test(b.name));
  this.B={hips:B('Hips'),spine:[B('Spine'),B('Spine1'),B('Spine2')],neck:B('Neck'),head:B('Head'),
   arm:B('RightArm'),fore:B('RightForeArm'),hand:B((spec.hand?clean(spec.hand).replace(/^mixamorig/,''):'RightHand')),
   lUp:B('LeftUpLeg'),lLeg:B('LeftLeg'),lFoot:B('LeftFoot'),rUp:B('RightUpLeg'),rLeg:B('RightLeg'),rFoot:B('RightFoot')};
  // animasyon eylemleri: hepsi baştan çalar, ağırlık 0; hareket klipleri elle zamanlanır (timeScale 0, faz kilidi)
  const mixer=this.mixer=new THREE.AnimationMixer(o);this.A={};this.w={};this.tw={};
  for(const [k,c] of Object.entries(clips)){const a=mixer.clipAction(c);a.play();a.setEffectiveWeight(0);this.A[k]=a;this.w[k]=0;
   if([...LOCO,...BACK,...CROUCH_MOVE,'collect','pickup'].includes(k))a.timeScale=0;}
  this.w.idle=1;this.A.idle.setEffectiveWeight(1);
  this.fade=clamp(spec.fade||.25,.12,.5);
  this.phase=0;this.phaseB=0;this.phaseC=0;this.yaw=null;this.turning=0;this.family='idle';this.lean=0;this.prevYaw=null;
  this.seg={search:0,collect:-1};this._seenOpen=new Set();
  this.tmp={v:new THREE.Vector3(),v2:new THREE.Vector3(),v3:new THREE.Vector3(),q:new THREE.Quaternion(),q2:new THREE.Quaternion(),m:new THREE.Matrix4(),m2:new THREE.Matrix4()};
  // göz yüksekliği: Idle ilk karesinde baş kemiği + 8 cm (birinci şahıs kamerası). manifest fpEye: sayı (birim) verilirse o kullanılır.
  this.mixer.update(0);o.updateMatrixWorld(true);const hy=this.B.head.getWorldPosition(new THREE.Vector3()).y;
  this.eyeY=typeof spec.fpEye==='number'?spec.fpEye:hy+(spec.fpEyeOffsetM!=null?spec.fpEyeOffsetM:.08)*m;
  this._initCoat();this._initGrip();
  // pozlama tavanı (karakter + fener malzemesi; iki kopya aynı malzemeyi paylaşır). manifest exposure:[k, M]
  const ex=spec.exposure||[.45,.9];this.expo={knee:{value:ex[0]},max:{value:ex[1]}};
  this.o.traverse(n=>{if(n.isMesh)(Array.isArray(n.material)?n.material:[n.material]).forEach(mt=>this._tame(mt));});
  if(spec.fpView!==false){this._initFPGrip();if(this.fpg)this._initView();}
  this.ikW=1;this.ready=true;
 }

 /* ---------- palto etek zincirleri ---------- */
 _initCoat(){
  const hips=this.B.hips,chains=[];this.mesh.skeleton.pose();this.o.updateMatrixWorld(true);
  const inv=new THREE.Matrix4().copy(this.root.matrixWorld).invert();
  for(const c of hips.children){if(!c.isBone||/mixamorig/i.test(c.name))continue;const ch=[c];let b=c;
   while(b){const k=b.children.find(x=>x.isBone);if(!k)break;ch.push(k);b=k;}if(ch.length<3)continue;
   const p=ch[Math.min(2,ch.length-1)].getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
   chains.push({b:ch,bind:ch[0].quaternion.clone(),side:Math.sign(p.x)||1,front:p.z,off:new THREE.Quaternion(),seg:ch[ch.length-1].position.length()});}
  this.coat=chains;
  /* paltonun bacak ekseninden en az uzaklığı: uyluk 0,17 m, baldır 0,13 m (zincir ucu ve ortası için; eteğin kendisi daha geniştir).
     Ölçüm (bacak eksenine 7 cm'den yakın palto köşesi, kare ortalaması, 3140 örnek köşe): yürüyüş 65 → 15,5, koşu 72 → 22, geri 70 → 29. */
  this.coatR=[.17*this.m,.13*this.m];
 }
 _solveCoat(dt,speed,back){
  const C=this.coat;if(!C||!C.length)return;const T=this.tmp,B=this.B;
  const L=[[B.lUp,B.lLeg,B.lFoot],[B.rUp,B.rLeg,B.rFoot]].map(a=>a.map(b=>b.getWorldPosition(new THREE.Vector3())));
  const up=new THREE.Vector3(0,1,0),bodyQ=this.body.getWorldQuaternion(T.q2),right=T.v3.set(-1,0,0).applyQuaternion(bodyQ);
  const k=1-Math.exp(-dt*16);
  for(const c of C){const r0=c.b[0];r0.quaternion.copy(c.bind);r0.updateMatrixWorld(true);
   const p0=r0.getWorldPosition(new THREE.Vector3()),last=c.b[c.b.length-1],pl=last.getWorldPosition(new THREE.Vector3()),pp=c.b[c.b.length-2].getWorldPosition(new THREE.Vector3());
   const tip=pl.clone().add(pl.clone().sub(pp)),mid=c.b[Math.min(2,c.b.length-1)].getWorldPosition(new THREE.Vector3());
   const push=new THREE.Vector3();
   for(const [pt,wk] of [[tip,1],[mid,1.6]])for(const leg of L)for(let s=0;s<2;s++){const a=leg[s],b=leg[s+1],ab=b.clone().sub(a),t=clamp(pt.clone().sub(a).dot(ab)/ab.lengthSq(),0,1);
    const cp=a.clone().addScaledVector(ab,t),d=pt.clone().sub(cp);d.y=0;const dl=d.length(),R=this.coatR[s];
    if(dl<R){const dir=dl>1e-5?d.multiplyScalar(1/dl):pt.clone().sub(p0).setY(0).normalize();push.addScaledVector(dir,(R-dl)*wk);}}
   const v0=tip.clone().sub(p0),v1=v0.clone().add(push);
   const tgt=new THREE.Quaternion().setFromUnitVectors(v0.clone().normalize(),v1.normalize());
   // koşarken etek arkaya savrulur (arka zincirler daha çok), geri yürürken öne
   const fl=clamp(speed/3,0,1)*(c.front<0?.42:.18)*(back?-1:1);if(fl)tgt.premultiply(T.q.setFromAxisAngle(right,-fl));
   c.off.slerp(tgt,k);
   const wq=r0.getWorldQuaternion(new THREE.Quaternion()),pq=r0.parent.getWorldQuaternion(new THREE.Quaternion());
   r0.quaternion.copy(pq.invert().multiply(c.off.clone().multiply(wq)));r0.updateMatrixWorld(true);}
 }

 /* ---------- fener ve tutuş ---------- */
 _initGrip(){
  const B=this.B,hand=B.hand,m=this.m,S=this.spec.torch||{};if(!hand)return;
  this.mesh.skeleton.pose();this.o.updateMatrixWorld(true);
  const W=b=>b.getWorldPosition(new THREE.Vector3()),FB=n=>this.mesh.skeleton.bones.find(b=>b.name==='mixamorigRightHand'+n);
  const fingers=['Index','Middle','Ring','Pinky'].map(f=>[1,2,3].map(i=>FB(f+i)).filter(Boolean)),thumb=[1,2,3].map(i=>FB('Thumb'+i)).filter(Boolean);
  const hp=W(hand),hq=hand.getWorldQuaternion(new THREE.Quaternion()),hqi=hq.clone().invert();
  /* el çerçevesi (dünya). Bu iskelette parmakların 1. kemikleri bileğe çok yakın (avuç onlara bağlı), el kemiğinin kendi köşesi yok denecek kadar az.
     f: bilekten parmak uçlarının ortalamasına, s: serçe kökünden işaret köküne (f'ye dik), n: avuç normali. Avuç tarafı parmakların
     dinlenme pozundaki kıvrılma yönünden (ve başparmaktan) bulunur. */
  const avg=a=>a.reduce((p,q)=>p.add(q),new THREE.Vector3()).multiplyScalar(1/a.length);
  const tip=avg(fingers.map(c=>W(c[c.length-1]))),knuck=avg(fingers.map(c=>W(c[Math.min(1,c.length-1)])));
  const f=tip.clone().sub(hp).normalize(),s=W(fingers[0][0]).sub(W(fingers[3][0]));s.addScaledVector(f,-s.dot(f)).normalize();
  const n=new THREE.Vector3().crossVectors(s,f).normalize();let score=0;
  for(const c of fingers){if(c.length<3)continue;const a=W(c[1]).sub(W(c[0])).normalize(),b=W(c[2]).sub(W(c[1]));b.addScaledVector(a,-b.dot(a));score+=b.dot(n);}
  if(thumb.length)score+=W(thumb[thumb.length-1]).sub(hp).dot(n)*.5;
  if(score<0)n.negate();
  // yerel çerçeve: s, n ve sağ elli üçüncü eksen t = s×n (dönüş hesapları için); f: gerçek parmak yönü (feneri yerleştirmek için)
  this.hl={s:s.clone().applyQuaternion(hqi),n:n.clone().applyQuaternion(hqi),f:f.clone().applyQuaternion(hqi)};
  this.hl.t=new THREE.Vector3().crossVectors(this.hl.s,this.hl.n);
  this._initWrist();
  const mid=knuck;                                                                // avuç merkezi bilekle parmak kökleri arasında
  // fener: uzun ekseni X, lens −X ucunda (manifest lens:"+x" ile çevrilebilir). Uzunluk lengthM (0,2 m).
  this.grip={fingers,thumb,local:new Map(),gap:null,tips:{}};
  if(!this.ttpl)return;
  const T=this.ttpl,len=(S.lengthM||.2)*m,sc=len/T.size.x,lensSign=String(S.lens||'-x').trim().startsWith('+')?1:-1;
  const tw=new THREE.Group();tw.name='fener';const ti=Assets.instance(T);ti.position.set(0,-T.size.y/2,0);tw.add(ti);tw.scale.setScalar(sc);
  // yarıçap profili (yerel X boyunca 24 dilim) ve lens bölgesi
  let geo=null,mat=null;ti.traverse(c=>{if(c.isMesh&&!geo){geo=c.geometry;mat=c.material;c.castShadow=false;c.receiveShadow=true;}});
  const P=geo.attributes.position,X0=-T.size.x/2,NB=24,prof=new Array(NB).fill(0);
  // köşeler fener grubunun yerel uzayında (ölçeksiz, dosya birimi): x ∈ [−L/2, L/2], eksen orijinden geçer
  let meshNode=null;ti.traverse(c=>{if(c.isMesh&&!meshNode)meshNode=c;});tw.updateMatrixWorld(true);
  const toLocal=new THREE.Matrix4().copy(tw.matrixWorld).invert().multiply(meshNode.matrixWorld),pts=[];
  for(let i=0;i<P.count;i++)pts.push(new THREE.Vector3().fromBufferAttribute(P,i).applyMatrix4(toLocal));
  const xmin=Math.min(...pts.map(p=>p.x)),xmax=Math.max(...pts.map(p=>p.x));
  for(const p of pts){const b=clamp(Math.floor((p.x-xmin)/(xmax-xmin)*NB),0,NB-1);prof[b]=Math.max(prof[b],Math.hypot(p.y,p.z));}
  const lensX=lensSign<0?xmin:xmax,tailX=lensSign<0?xmax:xmin;
  const radAt=x=>prof[clamp(Math.floor((x-xmin)/(xmax-xmin)*NB),0,NB-1)]*sc;          // dünya birimi
  this.torch={g:tw,len,sc,lensSign,lensX,tailX,radAt,prof,xmin,xmax,mat,geo,meshNode};
  // lens yüzeyi: lens ucundaki reflektör çanağı ve ampul (eksene dönük normaller). Ayrı malzeme yok: aynı malzemeye bu bölgeyi
  // işaretleyen bir parlama haritası (emissiveMap) eklenir, model değişmez.
  this._lensMask(pts,lensX,xmax-xmin);
  const lens=new THREE.Object3D();lens.position.set(lensX,0,0);tw.add(lens);this.torch.lens=lens;
  // fener → el: dönüş (lens yönü s'ye, düğme başparmak tarafına), konum (avuç merkezi + n·(yarıçap+boşluk))
  const gripF=S.grip!=null?S.grip:.62,gx=lerp(lensX,tailX,gripF),rg=radAt(gx);
  const node=new THREE.Group();node.name='fener_tutus';hand.add(node);const ws=hand.getWorldScale(new THREE.Vector3()).x||1;node.scale.setScalar(1/ws);
  this.torch.node=node;this.torch.gx=gx;this.torch.rg=rg;
  // düğme yönü: fener gövdesinin ortasında en çok taşan yer (±Y/±Z)
  let sw=new THREE.Vector3(0,1,0),best=-1;for(const p of pts){if(Math.abs(p.x-(xmin+xmax)/2)>(xmax-xmin)*.18)continue;const r=Math.hypot(p.y,p.z);if(r>best){best=r;sw.set(0,p.y,p.z).normalize();}}
  const hl=this.hl,ax=new THREE.Vector3(lensSign,0,0),up=sw;                         // tw yerel: lens yönü, düğme yönü
  const third=new THREE.Vector3().crossVectors(ax,up),L1=new THREE.Matrix4().makeBasis(ax,up,third);
  this.torch.sw=sw.clone();this.torch.L1=L1.clone();
  {let bx=0,br=-1;for(const p of pts){if(Math.abs(p.x-(xmin+xmax)/2)>(xmax-xmin)*.18)continue;const r=Math.hypot(p.y,p.z);if(r>br){br=r;bx=p.x;}}this.torch.swX=bx;}
  /* fener avuçta çapraz durur (ileri tutulan küçük fenerin gerçek kavrayışı, kumanda tutar gibi): kuyruk avuç topuğunda (serçe tarafı,
     bileğe yakın), lens başparmakla işaret parmağı arasından çıkar (diagDeg 55°: avuç enine çizgisinden parmaklara doğru).
     Bilek doğal açıdayken fener ön kolla ~20° yapar. (18° iken fark ~41° idi; ileri tutulan fenerde ya dirsek elin üstüne çıkıyor
     ya da ön kol 180° burulmak zorunda kalıyordu: ölçüldü, 24 dönüş adayının hepsinde burulma 150–210°.) */
  const dg=(S.diagDeg!=null?S.diagDeg:55)*D2R,fP=hl.f.clone().addScaledVector(hl.s,-hl.f.dot(hl.s)).normalize();
  const wantAx=hl.s.clone().multiplyScalar(Math.cos(dg)).addScaledVector(fP,Math.sin(dg)).normalize(),wantUp=hl.f.clone().negate();wantUp.addScaledVector(wantAx,-wantUp.dot(wantAx)).normalize();const wt=new THREE.Vector3().crossVectors(wantAx,wantUp);
  const L2=new THREE.Matrix4().makeBasis(wantAx,wantUp,wt);
  const qt=new THREE.Quaternion().setFromRotationMatrix(L2.multiply(L1.clone().transpose()));
  if(S.rot){const e=S.rot.map(v=>v*D2R);qt.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(e[0],e[1],e[2])));}
  tw.quaternion.copy(qt);node.add(tw);
  // avuç merkezi (el yerel, dünya ölçekli): bilekten parmak köklerine %55
  const pc=hp.clone().lerp(mid,.55).sub(hp).applyQuaternion(hqi);
  this.torch.pc=pc.clone();
  const place=pad=>{const ctr=pc.clone().addScaledVector(hl.n,rg+pad);const gp=new THREE.Vector3(gx*sc,0,0).applyQuaternion(qt);tw.position.copy(ctr.sub(gp));
   if(S.pos)tw.position.add(new THREE.Vector3(...S.pos).multiplyScalar(m/100));this.o.updateMatrixWorld(true);};
  // boşluk ayarı: avuç köşelerinin fener eksenine en yakın uzaklığı = yarıçap + 2 mm
  let pad=.01*m;place(pad);
  for(let it=0;it<4;it++){const r=this._palmGap();if(!r)break;pad+=(.002*m-r.gap);place(pad);}
  this.torch.pad=pad;
  // parmak kıvırma: her parmak, uç köşeleri fener yüzeyine 1–3 mm kalana dek kıvrılır (içine girmez)
  this._fitFingers();
  const g=this._palmGap();this.grip.gap=g;
  // lens parlaması (hüzme kaynağının kendisi): küçük toplamalı sprite
  const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:this.eng.mats.flameTex||null,color:'#ffe9c4',blending:THREE.AdditiveBlending,depthWrite:false,transparent:true,fog:false}));
  glow.position.set(lensX-.02*lensSign*(xmax-xmin),0,0);glow.scale.setScalar(.055*(xmax-xmin));glow.renderOrder=3;tw.add(glow);this.torch.glow=glow;
 }
 // fener eksenine uzaklık (dünya): eksen tw yerel X; uzaklık o noktadaki yarıçapla karşılaştırılır
 _axisDist(p){const t=this.torch,q=this.tmp.v2.copy(p);t.g.worldToLocal(q);const r=Math.hypot(q.y,q.z)*t.sc,inside=q.x>=t.xmin&&q.x<=t.xmax;return {r,surf:r-t.radAt(q.x),inside,x:q.x};}
 _skinned(i,out){out.fromBufferAttribute(this.mesh.geometry.attributes.position,i);this.mesh.applyBoneTransform(i,out);return out.applyMatrix4(this.mesh.matrixWorld);}
 _vertsOf(bones,minW){const g=this.mesh.geometry,SI=g.attributes.skinIndex,SW=g.attributes.skinWeight,ids=new Set(bones.map(b=>this.mesh.skeleton.bones.indexOf(b))),out=[];
  for(let i=0;i<SI.count;i++){let w=0;for(let j=0;j<4;j++)if(ids.has(SI.getComponent(i,j)))w+=SW.getComponent(i,j);if(w>=minW)out.push(i);}return out;}
 // avuç köşeleri: el kemiği + parmakların 1. kemikleri (bu iskelette avucu onlar taşır)
 _palmGap(){if(!this.torch)return null;if(!this._palmV)this._palmV=this._vertsOf([this.B.hand,...this.grip.fingers.map(c=>c[0])],.5);this.o.updateMatrixWorld(true);
  let gap=1e9,v=new THREE.Vector3();for(const i of this._palmV){const d=this._axisDist(this._skinned(i,v));if(d.inside)gap=Math.min(gap,d.surf);}return gap<1e8?{gap}:null;}
 /* parmak kıvırma. Her parmak tek bir düzlemde kıvrılır: eksen, dinlenme pozundaki parmak yönü (boğumdan uca) × avuç normali,
    bir kez hesaplanır ve bütün boğumlarda aynıdır. (Eskiden eksen her kemikte bir önceki kemiğin kıvrılmış yönünden yeniden
    hesaplanıyordu; boğum 90°'yi geçince eksen ters dönüyor, son boğum geriye kırılıyordu: işaret −44°, orta −55°, yüzük −81°.)
    Pay: avuç kemiği %10, kök boğum %80 (en çok 76°), orta boğum %110 (en çok 105°). Uç yüzeye 2,5 mm kalınca ya da bir köşe
    1,5 mm'den derine girecekken durur. */
 _fitFingers(thumbTgt,wrap){
  const G=this.grip,hand=this.B.hand,v=new THREE.Vector3(),m=this.m;
  this.o.updateMatrixWorld(true);const nW=this.hl.n.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));
  const chainFit=(ch,isThumb)=>{if(!ch.length)return null;const tipV=this._vertsOf([ch[ch.length-1]],.5),allV=this._vertsOf(ch,.5),base=ch.map(b=>b.quaternion.clone());
   const tip0=new THREE.Vector3();for(const i of tipV)tip0.add(this._skinned(i,v));tip0.multiplyScalar(1/Math.max(1,tipV.length));
   const root=ch[Math.min(1,ch.length-1)].getWorldPosition(new THREE.Vector3()),ax=new THREE.Vector3().crossVectors(tip0.sub(root),nW).normalize();
   const W=[.1,.8,1.1],q=new THREE.Quaternion();
   const pose=k=>{ch.forEach((b,j)=>b.quaternion.copy(base[j]));this.o.updateMatrixWorld(true);ch.forEach((b,j)=>this._worldRot(b,q.setFromAxisAngle(ax,k*W[j])));};
   const meas=()=>{let tip=1e9,pen=1e9;for(const i of tipV){const d=this._axisDist(this._skinned(i,v));if(d.inside)tip=Math.min(tip,d.surf);}for(const i of allV){const d=this._axisDist(this._skinned(i,v));if(d.inside)pen=Math.min(pen,d.surf);}return {tip,pen};};
   let k=0,last=null;const target=.0025*m;
   for(let a=0;a<=95;a+=3){pose(a*D2R);const r=meas();if(r.pen<-.0015*m){if(last){k=last.k;break;}}last={k:a*D2R,r};k=a*D2R;if(r.tip<=target)break;}
   pose(k);const r=meas();ch.forEach(b=>G.local.set(b,b.quaternion.clone()));return {deg:Math.round(k/D2R),tipMm:+(r.tip/m*1000).toFixed(1),minMm:+(r.pen/m*1000).toFixed(1)};};
  /* boğum boğum sarma (birinci şahıs tutuşu): kök boğum kendi parçası gövdeye ~2 mm kalana dek bükülür, sonra orta, sonra uç boğum.
     Aynı düzlem ve eksen (geriye bükülme yok); hiçbir köşe 1,5 mm'den derine girmez. Sabit oranlı kıvırmada uç değince duruluyor,
     orta boğumlar gövdeden 12–19 mm uzakta köprü kuruyordu (birinci şahısta avuçla fener arasında görünen boşluk). */
  const wrapFit=ch=>{if(!ch.length)return null;const segV=ch.map(b=>this._vertsOf([b],.5)),allV=this._vertsOf(ch,.5),tipV=segV[segV.length-1],base=ch.map(b=>b.quaternion.clone());
   const tip0=new THREE.Vector3();for(const i of tipV)tip0.add(this._skinned(i,v));tip0.multiplyScalar(1/Math.max(1,tipV.length));
   const root=ch[Math.min(1,ch.length-1)].getWorldPosition(new THREE.Vector3()),ax=new THREE.Vector3().crossVectors(tip0.sub(root),nW).normalize(),q=new THREE.Quaternion();
   const minOf=ids=>{let s=1e9;for(const i of ids){const d=this._axisDist(this._skinned(i,v));if(d.inside)s=Math.min(s,d.surf);}return s;};
   const MX=[90,105,90],tgt=.002*m,pen=-.0015*m,degs=[];
   for(let j=0;j<ch.length;j++){const b=ch[j],bq=b.quaternion.clone(),rest=[].concat(...segV.slice(j));let ok=0;
    for(let a=0;a<=(MX[j]??90);a+=2){b.quaternion.copy(bq);this.o.updateMatrixWorld(true);this._worldRot(b,q.setFromAxisAngle(ax,a*D2R));
     if(minOf(rest)<pen)break;ok=a;if(minOf(segV[j])<=tgt)break;}
    b.quaternion.copy(bq);this.o.updateMatrixWorld(true);this._worldRot(b,q.setFromAxisAngle(ax,ok*D2R));degs.push(ok);}
   ch.forEach(b=>G.local.set(b,b.quaternion.clone()));
   return {deg:degs.reduce((a,b)=>a+b,0),bogum:degs,tipMm:+(minOf(tipV)/m*1000).toFixed(1),minMm:+(minOf(allV)/m*1000).toFixed(1),
    parcaMm:segV.map(s=>+(minOf(s)/m*1000).toFixed(1))};};
  const names=['isaret','orta','yuzuk','serce'];G.fingers.forEach((ch,i)=>{G.tips[names[i]]=wrap?wrapFit(ch):chainFit(ch,false);});G.tips.basparmak=this._fitThumb(thumbTgt);
 }
 /* birinci şahıs tutuşu (yalnız kol modeli; üçüncü şahıs tutuşu değişmez). Fener avuçta çekiç tutuşuna yakın, az çapraz
    (fpGrip.diagDeg 25°): kuyruk serçe tarafında, lens başparmak–işaret arasından çıkar; dört parmak gövdeyi sarar, başparmak
    düğmenin üstüne uzanır. Bu tutuşta doğal bilekle fener ön kolla ~50–60° yapar: ön kol ekranın sağ altından yanlamasına
    gelir. (Üçüncü şahıs tutuşunda bu açı 15–20°: birinci şahısta ön kol kameradan çıkıyor, manşet perspektifle büyüyordu.) */
 _initFPGrip(){
  const t=this.torch,G=this.grip,hl=this.hl,m=this.m,F=this.spec.fpGrip||{},w=this.wr;if(!t||!t.L1||!w)return;
  const save={pos:t.g.position.clone(),q:t.g.quaternion.clone(),local:G.local,tips:G.tips,gap:G.gap};
  this.mesh.skeleton.pose();this.o.updateMatrixWorld(true);G.local=new Map();
  const bind=new Map([...G.fingers.flat(),...G.thumb].map(b=>[b,b.quaternion.clone()]));
  const dg=(F.diagDeg!=null?F.diagDeg:195)*D2R,be=(F.switchDeg!=null?F.switchDeg:35)*D2R;
  const fP=hl.f.clone().addScaledVector(hl.s,-hl.f.dot(hl.s)).normalize();
  const ax=hl.s.clone().multiplyScalar(Math.cos(dg)).addScaledVector(fP,Math.sin(dg)).normalize();
  // düğme: avucun karşısı (n) ile bilek yönü (−f) arası; başparmak buraya uzanır
  const up=hl.n.clone().multiplyScalar(Math.cos(be)).addScaledVector(fP,-Math.sin(be));up.addScaledVector(ax,-up.dot(ax)).normalize();
  const qt=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax,up,new THREE.Vector3().crossVectors(ax,up)).multiply(t.L1.clone().transpose()));
  const gx=lerp(t.lensX,t.tailX,F.grip!=null?F.grip:.55),rg=t.radAt(gx);
  /* avuç topuğu: bu modelde avucun bilek tarafı ön kol kemiğine bağlı (el kemiğinin deriye etkisi en çok %30); fener parmak köklerine
     yakın oturunca topukla fener arasında boşluk kalıyordu. heelMm: fener bileğe doğru (−f) bu kadar kaydırılır. */
  const pc=t.pc.clone().addScaledVector(fP,-(F.heelMm!=null?F.heelMm:0)/1000*m);
  const place=pad=>{t.g.quaternion.copy(qt);t.g.position.copy(pc).addScaledVector(hl.n,rg+pad).sub(new THREE.Vector3(gx*t.sc,0,0).applyQuaternion(qt));this.o.updateMatrixWorld(true);};
  let pad=.01*m;place(pad);for(let it=0;it<4;it++){const r=this._palmGap();if(!r)break;pad+=(.002*m-r.gap);place(pad);}
  /* düğme başparmağın altına: önce parmaklar ve başparmak doğal yerine oturur (başparmak fener üstünde uzanır), sonra fener kendi
     ekseni etrafında döndürülür ve ekseni boyunca kaydırılır; düğme başparmak ucunun altına gelir. Işık yönü değişmez. */
  const pr=x=>t.prof[clamp(Math.floor((x-t.xmin)/(t.xmax-t.xmin)*t.prof.length),0,t.prof.length-1)];
  this._fitFingers(null);
  const tipV=this._vertsOf([G.thumb[G.thumb.length-1]],.5),tc=new THREE.Vector3(),v=new THREE.Vector3();for(const i of tipV)tc.add(this._skinned(i,v));tc.multiplyScalar(1/Math.max(1,tipV.length));
  const tl=t.g.worldToLocal(tc.clone()),phT=Math.atan2(tl.z,tl.y),phS=Math.atan2(t.sw.z,t.sw.y);
  const L=t.xmax-t.xmin,dx=clamp(tl.x-t.swX,-.15*L,.15*L);                       // en çok fener boyunun %15'i kaydırılır
  const qt2=qt.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),phT-phS));
  const gx2=gx-dx;                                                                    // fener −dx kayınca düğme başparmağa gelir
  const place2=pad=>{t.g.quaternion.copy(qt2);t.g.position.copy(pc).addScaledVector(hl.n,t.radAt(gx2)+pad).sub(new THREE.Vector3(gx2*t.sc,0,0).applyQuaternion(qt2));this.o.updateMatrixWorld(true);};
  for(const b of [...G.fingers.flat(),...G.thumb])b.quaternion.copy(bind.get(b));G.local=new Map();
  place2(pad);for(let it=0;it<4;it++){const r=this._palmGap();if(!r)break;pad+=(.002*m-r.gap);place2(pad);}
  const swW=t.g.localToWorld(new THREE.Vector3(t.swX,0,0).addScaledVector(t.sw,pr(t.swX)));
  this._fitFingers(swW,F.wrap!==false);const gp=this._palmGap();
  // doğal bilek (birinci şahıs): ulnar sapma ve geriye bükülme
  const dev=(F.wristDevDeg!=null?F.wristDevDeg:10)*D2R,ext=(F.wristExtDeg!=null?F.wristExtDeg:0)*D2R;
  const Rd=new THREE.Quaternion().setFromAxisAngle(hl.n,dev);if(hl.f.clone().applyQuaternion(Rd).dot(hl.s)>hl.f.dot(hl.s))Rd.setFromAxisAngle(hl.n,-dev);
  const Re=new THREE.Quaternion().setFromAxisAngle(hl.s,ext);if(hl.f.clone().applyQuaternion(Re).dot(hl.n)>hl.f.dot(hl.n))Re.setFromAxisAngle(hl.s,-ext);
  this.fpg={pos:t.g.position.clone(),q:qt2.clone(),fingers:new Map(G.local),tips:G.tips,avucMm:gp?+(gp.gap/m*1000).toFixed(1):null,kaydirmaMm:+(dx*t.sc/m*1000).toFixed(0),
   go:t.g.position.clone().add(new THREE.Vector3(gx2*t.sc,0,0).applyQuaternion(qt2)),tA:new THREE.Vector3(t.lensSign,0,0).applyQuaternion(qt2).normalize(),
   tU:t.sw.clone().applyQuaternion(qt2).normalize(),handNat:w.bq.hand.clone().multiply(Rd).multiply(Re)};
  // ana (üçüncü şahıs) tutuşu geri
  this.mesh.skeleton.pose();t.g.position.copy(save.pos);t.g.quaternion.copy(save.q);G.local=save.local;G.tips=save.tips;G.gap=save.gap;
  for(const [b,q] of G.local)b.quaternion.copy(q);this.o.updateMatrixWorld(true);
 }
 /* başparmak dinlenme pozunda fener ekseni boyunca uzanır (gövdenin içinden geçer). Kökü fener ekseni etrafında döndürülerek
    fenerin üstüne alınır, sonra kıvrılır; içine girmeyen ve yüzeye en yakın duran poz seçilir. */
 _fitThumb(tgt){
  const ch=this.grip.thumb;if(!ch.length||!this.torch)return null;const m=this.m,v=new THREE.Vector3(),G=this.grip;
  const allV=this._vertsOf(ch,.5),tipV=this._vertsOf([ch[ch.length-1]],.5),base=ch.map(b=>b.quaternion.clone());
  const axis=new THREE.Vector3(1,0,0).applyQuaternion(this.torch.g.getWorldQuaternion(new THREE.Quaternion())).normalize();
  const hand=this.B.hand;
  const pose=(yaw,k)=>{ch.forEach((b,j)=>b.quaternion.copy(base[j]));this.o.updateMatrixWorld(true);
   this._worldRot(ch[0],new THREE.Quaternion().setFromAxisAngle(axis,yaw));
   ch.forEach((b,j)=>{const kid=b.children.find(c=>c.isBone);const p=b.getWorldPosition(new THREE.Vector3()),dir=kid?kid.getWorldPosition(new THREE.Vector3()).sub(p).normalize():p.clone().sub(b.parent.getWorldPosition(new THREE.Vector3())).normalize();
    const n=this.hl.n.clone().applyQuaternion(hand.getWorldQuaternion(new THREE.Quaternion()));const ax=new THREE.Vector3().crossVectors(dir,n);if(ax.lengthSq()<1e-8)return;ax.normalize();
    this._worldRot(b,new THREE.Quaternion().setFromAxisAngle(ax,k*[.3,.7,.6][j]));});};
  const tc=new THREE.Vector3();
  const meas=()=>{let tip=1e9,pen=1e9;tc.set(0,0,0);for(const i of tipV){const p=this._skinned(i,v);tc.add(p);const d=this._axisDist(p);if(d.inside)tip=Math.min(tip,d.surf);}tc.multiplyScalar(1/Math.max(1,tipV.length));
   for(const i of allV){const d=this._axisDist(this._skinned(i,v));if(d.inside)pen=Math.min(pen,d.surf);}return {tip,pen,to:tgt?tc.distanceTo(tgt):0};};
  let best=null;
  // tgt verilirse (birinci şahıs: düğme) başparmak ucu ona yakın olmalı
  for(let y=-120;y<=120;y+=8)for(let k=0;k<=90;k+=6){pose(y*D2R,k*D2R);const r=meas();const ok=r.pen>=-.0015*m,score=(ok?0:1e3)+Math.abs(Math.min(r.tip,.05*m)-.003*m)/m*1000+Math.abs(y)*.01+(tgt?r.to/m*1000*.6:0);
   if(!best||score<best.score)best={y,k,score,r};}
  pose(best.y*D2R,best.k*D2R);ch.forEach(b=>G.local.set(b,b.quaternion.clone()));
  return {yaw:best.y,deg:best.k,tipMm:+(best.r.tip/m*1000).toFixed(1),minMm:+(best.r.pen/m*1000).toFixed(1),dugmeMm:tgt?+(best.r.to/m*1000).toFixed(1):undefined};
 }
 _lensMask(pts,lensX,L){
  const geo=this.torch.geo,P=geo.attributes.position,N=geo.attributes.normal,UV=geo.attributes.uv,idx=geo.index;if(!UV)return;
  const S=512,c=document.createElement('canvas');c.width=c.height=S;const x=c.getContext('2d');x.fillStyle='#000';x.fillRect(0,0,S,S);
  const sg=this.torch.lensSign,depth=L*.13,rmax=Math.max(...this.torch.prof.slice(0,3),...this.torch.prof.slice(-3))*.82;let n=0;
  const tri=(a,b,d)=>{const cx=(pts[a].x+pts[b].x+pts[d].x)/3,cy=(pts[a].y+pts[b].y+pts[d].y)/3,cz=(pts[a].z+pts[b].z+pts[d].z)/3;
   if((cx-lensX)*-sg>depth)return;const r=Math.hypot(cy,cz);if(r>rmax)return;
   // normal eksene ya da lens dışına bakıyor (çanağın içi): radyal bileşen ≤ 0 ya da eksen yönünde güçlü
   const nx=(N.getX(a)+N.getX(b)+N.getX(d))/3,ny=(N.getY(a)+N.getY(b)+N.getY(d))/3,nz=(N.getZ(a)+N.getZ(b)+N.getZ(d))/3,rad=r>1e-4?(ny*cy+nz*cz)/r:0;
   if(!(rad<.05||nx*sg>.8))return;n++;
   x.beginPath();for(const [k,i] of [[0,a],[1,b],[2,d]]){const u=UV.getX(i)*S,v=UV.getY(i)*S;if(k)x.lineTo(u,v);else x.moveTo(u,v);}x.closePath();x.fill();};
  x.fillStyle='#fff';x.strokeStyle='#fff';x.lineWidth=2;
  if(idx)for(let i=0;i<idx.count;i+=3)tri(idx.getX(i),idx.getX(i+1),idx.getX(i+2));else for(let i=0;i<P.count;i+=3)tri(i,i+1,i+2);
  this.torch.lensTris=n;if(!n)return;
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.flipY=false;this.lensTex=t;
  const m=this.torch.mat;m.emissive=new THREE.Color('#ffe2b8');m.emissiveMap=t;m.emissiveIntensity=0;m.needsUpdate=true;
 }

 /* ---------- her kare ---------- */
 /* ctx: {mode:'fp'|'tp'|'iso', blend, aim:Vector3 (ışık yönü, gecikmeli), cam, P, G, fi (fener gücü 0–1)} */
 update(dt,ctx){
  const {P,G,mode,aim,cam}=ctx,T=this.tmp,root=this.root;dt=Math.min(dt,.1);
  const vis=!G.hidden;root.visible=vis;
  const fpk=mode==='fp'?smooth(clamp((ctx.blend-.35)/.4,0,1)):0;
  // konum: birinci şahısta gövde 7 cm geride (kamera yüzün önünde kalsın)
  const a=P.a,fx=Math.cos(a),fz=Math.sin(a),back=.07*this.m*fpk;
  const jump=this._lp&&Math.hypot(P.x-this._lp[0],P.y-this._lp[1])>.6;this._lp=[P.x,P.y];
  root.position.set(P.x-fx*back,0,P.y-fz*back);
  // hız ve yön
  const caught=G.state==='caught',vx=caught?0:P.vx||0,vy=caught?0:P.vy||0,v=Math.hypot(vx,vy),mv=Math.atan2(vy,vx);
  const crouch=!!(G.holding||P.crouch),moving=v>.06;
  if(this.yaw==null||jump){this.yaw=a;this.phase=this.phaseB=this.phaseC=0;for(const c of this.coat||[])c.off.identity();}
  let tgtYaw=a,fam='idle';const rel=angDiff(a,mv);
  if(crouch){fam=moving?'crouchMove':'crouch';tgtYaw=a;}
  else if(moving){const backNow=this.family==='back'?Math.abs(rel)>1.66:Math.abs(rel)>1.83;fam=backNow?'back':'fwd';tgtYaw=backNow?mv+Math.PI:mv;}
  // gövde yönü: yürürken hızla (10 rad/sn) hareket yönüne; dururken bakışla arası 43°'yi aşınca yerinde dönüş klibiyle döner
  const d=angDiff(this.yaw,tgtYaw);let turnW=0,turnK=null,turnTs=1;
  if(fam==='fwd'||fam==='back'||fam==='crouchMove'){const st=Math.min(Math.abs(d),dt*10);this.yaw+=Math.sign(d)*st;this.turning=0;}
  else{if(Math.abs(d)>.75||this.turning&&Math.abs(d)>.05){this.turning=Math.sign(d);const om=Math.max(1.55,Math.abs(d)*2.4),st=Math.min(Math.abs(d),om*dt);this.yaw+=Math.sign(d)*st;
    turnK=d>0?'turnR':'turnL';const cw=Math.abs(this.turns[turnK]||1.6)/((this.clips[turnK]||{}).duration||1);turnTs=clamp(om/Math.max(.5,cw),.7,2.2);turnW=1;}
   else this.turning=0;}
  this.yaw=Math.atan2(Math.sin(this.yaw),Math.cos(this.yaw));
  const om=this.prevYaw==null?0:angDiff(this.prevYaw,this.yaw)/Math.max(dt,1e-3);this.prevYaw=this.yaw;
  this.body.rotation.y=Math.PI/2-this.yaw;
  // eğilme: dönüşte hızla orantılı yana yatma (en çok ~6°)
  this.lean+=(clamp(om*v*.012,-.1,.1)-this.lean)*Math.min(1,dt*8);this.body.rotation.z=0;this.body.rotation.x=0;
  this.family=fam==='back'?'back':fam==='fwd'?'fwd':this.family==='back'&&!moving?'back':fam;
  // ---- hedef ağırlıklar
  const W={};let loco=clamp((v-.05)/.35,0,1);
  if(fam==='fwd'){const s=this._fwdBlend(v);for(const k in s)W[k]=s[k]*loco;}
  else if(fam==='back'){const t=clamp((v-.8)/.4,0,1);W.back=(1-t)*loco;W.backRun=t*loco;if(!this.A.backRun){W.back=loco;}}
  else if(fam==='crouchMove'){const r=rel,ar=Math.abs(r);const k=ar<.79?'crouchF':ar>2.36?'crouchB':(r>0?'crouchR':'crouchL');W[this.A[k]?k:'crouchF']=loco;}
  else loco=0;
  const still=1-loco;
  if(crouch&&this.A.crouch)W.crouch=(W.crouch||0)+still;else if(turnW&&this.A[turnK])W[turnK]=still;else W.idle=(W.idle||0)+still;
  // eşya alma: çekmece arama (G.search) → eğilme parçası; sandık açma → çömelip alma parçası (hareket edince kesilir)
  this._pickups(dt,G,P,v,W);
  this._weights(W,dt);
  // ---- hareket klipleri: ortak faz (sol ayak temas anına göre)
  const ts={};for(const k of [...LOCO,...BACK,...CROUCH_MOVE]){const nfo=this.info[k];if(!nfo||!this.A[k])continue;ts[k]=nfo.speed>.02?clamp(v/nfo.speed,.3,2):1;}
  const adv=(keys,ph)=>{let sw=0,r=0;for(const k of keys){const w=this.w[k]||0;if(!w||!this.A[k])continue;sw+=w;r+=w*ts[k]/this.info[k].dur;}return sw?ph+dt*r/sw:ph;};
  this.phase=frac(adv(LOCO,this.phase));this.phaseB=frac(adv(BACK,this.phaseB));this.phaseC=frac(adv(CROUCH_MOVE,this.phaseC));
  const td=k=>{const n=this.info[k];return n&&n.td&&n.td.length?n.td[0]:0;};
  for(const k of LOCO)if(this.A[k]&&this.info[k])this.A[k].time=frac(this.phase+td(k))*this.info[k].dur;
  if(this.A.back&&this.info.back)this.A.back.time=frac(this.phaseB+td('back'))*this.info.back.dur;
  if(this.A.backRun&&this.info.backRun)this.A.backRun.time=frac(td('backRun')-this.phaseB)*this.info.backRun.dur;
  for(const k of CROUCH_MOVE)if(this.A[k]&&this.info[k])this.A[k].time=frac(this.phaseC+td(k))*this.info[k].dur;
  if(this.A.turnL)this.A.turnL.timeScale=turnK==='turnL'?turnTs:1;if(this.A.turnR)this.A.turnR.timeScale=turnK==='turnR'?turnTs:1;
  // ayak oturtma: kliplerin ölçülen zemin kayması
  let gy=0;for(const k in this.w)if(this.info[k]&&this.w[k])gy+=this.w[k]*this.info[k].ground;this.body.position.y=gy;
  /* three.js mikseri bir kemiğin değeri önceki kareyle aynıysa onu yeniden yazmaz. Elle (göreli) değiştirilen kemikler
     (omurga, kol, palto, parmaklar) bu yüzden önce geçen karenin saf animasyon değerine döndürülür; yoksa değişiklik birikir. */
  const pre=this._pre||(this._pre=this._touched().map(b=>[b,b.quaternion.clone()]));
  for(const [b,q] of pre)b.quaternion.copy(q);
  this.mixer.update(dt);
  for(const [b,q] of pre)q.copy(b.quaternion);
  root.updateMatrixWorld(true);
  this.body.rotateOnWorldAxis(T.v.set(fx,0,fz).normalize().set(Math.cos(this.yaw),0,Math.sin(this.yaw)),this.lean);root.updateMatrixWorld(true);
  // ---- üst gövde: omurga bakışa döner (gövdeyle bakış arası farkın %70'i, en çok 65°), hafif öne/arkaya eğilir
  const aimYaw=Math.atan2(aim.z,aim.x),tw=clamp(angDiff(this.yaw,aimYaw),-1.13,1.13)*.7*this.ikW,pitch=Math.asin(clamp(aim.y,-1,1));
  const R=T.v2.set(-Math.sin(aimYaw),0,Math.cos(aimYaw));       // bakışın sağı değil solu (+90°); eğilme ekseni
  for(const sb of this.B.spine){if(!sb)continue;this._worldRot(sb,T.q.setFromAxisAngle(T.v.set(0,1,0),-tw/3));this._worldRot(sb,T.q.setFromAxisAngle(R,clamp(pitch,-.6,.4)*.22/3*this.ikW));}
  // ---- palto
  // (geri yürürken etek savrulmaz: öne savrulunca bacaklara daha çok girdiği ölçüldü; yalnız bacaklardan itilir)
  // birinci şahıs: ana model gizli, yerine ayrı kol (viewmodel). Kol yüklenemediyse eski davranış (yalnız baş gizli).
  const fpv=!!this.vm&&fpk>=.5;this.body.visible=!fpv;if(this.vm)this.vm.root.visible=fpv&&vis;
  if(!fpv){
   if(this.coat&&this.coat.length)this._solveCoat(dt,fam==='fwd'?v:0,false);
   // ---- sağ kol (anatomik çözücü) + parmak tutuşu
   this._armIK(ctx,dt);
  }else this._updateView(ctx,dt);
  // ---- birinci şahıs kolu yoksa: baş (şapka dahil) ana çizimde gizli; yansıma kaydı sırasında motor oyuncuyu zaten gizler
  const hs=!this.vm&&fpk>.5&&vis?.001:1;if(this.B.head&&this.B.head.scale.x!==hs){this.B.head.scale.setScalar(hs);this.B.head.updateMatrixWorld(true);}
  // ---- fener: lens dünya konumu ve yönü (birinci şahısta kolun fenerinden), parlama
  if(this.torch){const t=this.torch,fi=ctx.fi||0,L=fpv&&this.vm.torch?this.vm.torch:t;L.lens.getWorldPosition(this.lensPos||(this.lensPos=new THREE.Vector3()));
   const q=L.g.getWorldQuaternion(T.q);(this.lensDir||(this.lensDir=new THREE.Vector3())).set(t.lensSign,0,0).applyQuaternion(q).normalize();
   if(fpv)this.lensDir.copy(this.vm.dir);                 // kol modelinde fener ekseni ışık yönüdür (sıkıştırma matrisi yönü bozmasın)
   if(t.mat){t.mat.emissiveIntensity=fi*1.6;}
   if(this.vm){if(this.vm.torch&&this.vm.torch.mat)this.vm.torch.mat.emissiveIntensity=fi*1.6;const ff=this.spec.fpFill||[.02,.07];this.vmFill.value=ff[0]+ff[1]*fi;}t.glow.visible=fi>0&&vis&&!fpv;t.glow.material.opacity=fi*.8;if(this.vm&&this.vm.torch)this.vm.torch.glow.visible=fi>0&&vis&&fpv;}
 }
 // kare içinde elle döndürülen kemikler
 _touched(){const B=this.B,s=new Set([...B.spine,B.arm,B.fore,B.hand,...(this.coat||[]).map(c=>c.b[0])]);
  for(const [b] of (this.grip&&this.grip.local)||[])s.add(b);s.delete(undefined);s.delete(null);return [...s];}
 // ileri hareket karışımı: Walking (≤0,9) → Running (1,5–3,3) → run_fast_2 (≥3,8); birim/sn
 _fwdBlend(v){const o={};const has=k=>!!(this.A[k]&&this.info[k]);
  if(!has('run')){o.walk=1;return o;}if(!has('walk'))return v>3.3&&has('sprint')?{run:1-clamp((v-3.3)/.5,0,1),sprint:clamp((v-3.3)/.5,0,1)}:{run:1};
  if(v<=.9)o.walk=1;else if(v<1.5){const t=(v-.9)/.6;o.walk=1-t;o.run=t;}
  else if(v<=3.3||!has('sprint'))o.run=1;else if(v<3.8){const t=(v-3.3)/.5;o.run=1-t;o.sprint=t;}else o.sprint=1;return o;}
 _weights(W,dt){const st=dt/this.fade;let sum=0;
  for(const k in this.A){const t=W[k]||0,c=this.w[k]||0,d=t-c;this.w[k]=c+Math.sign(d)*Math.min(Math.abs(d),st*(t>c?1:1.2));sum+=this.w[k];}
  for(const k in this.A){const w=sum>0?this.w[k]/sum:0;this.A[k].setEffectiveWeight(w<1e-3?0:w);}}
 /* eşya alma parçaları: çekmece (oyunun 0,7 sn'lik araması sürerken) Male_Bend_Over_Pick_Up 0,45→1,05 sn (masa yüksekliğine eğilme),
    sandık açılınca Collect_Object 0,5→3,9 sn (çömelip iki elle alma), 1,6× hızla. Sağ el feneri tutmaya devam eder (IK). */
 _pickups(dt,G,P,v,W){
  const s=this.seg,A=this.A;
  if(A.pickup){const on=!!G.search&&v<.4;s.search=clamp(s.search+(on?dt/.35:-dt/.3),0,1);if(s.search>0){A.pickup.time=lerp(.45,1.05,smooth(s.search));const w=smooth(s.search);for(const k in W)W[k]*=1-w;W.pickup=w;}}
  if(A.collect){for(const e of this.eng.V.ents||[]){if(e.kind!=='fake'||!e.opened||this._seenOpen.has(e))continue;this._seenOpen.add(e);if(Math.hypot(e.x-P.x,e.y-P.y)<1.6&&e.fk!=='vault')s.collect=0;}
   if(s.collect>=0){s.collect+=dt*1.6;const t0=.5,t1=3.9,t=t0+s.collect;if(t>=t1||v>.5){s.collect=-1;}else{const k=clamp(Math.min((t-t0)/.25,(t1-t)/.35),0,1);A.collect.time=t;for(const q in W)W[q]*=1-k;W.collect=k;}}}
 }
 // bir kemiği dünya uzayında döndür (çocukları birlikte)
 _worldRot(b,dq){const wq=b.getWorldQuaternion(this.tmp.q2),pq=b.parent.getWorldQuaternion(new THREE.Quaternion());b.quaternion.copy(pq.invert().multiply(dq.clone().multiply(wq)));b.updateMatrixWorld(true);}
 /* ---------- kol: anatomik çözücü ----------
    Eski IK eli bakış yönüne zorla çeviriyordu; bilek, ön kol nereye bakarsa baksın aradaki farkı tek başına alıyordu
    (ölçüm: bilek bağlama pozundan 109° dönük; resimde "kırık bilek"). Yeni çözümde bilek hep doğal açıdadır:
    bağlama pozu + 22° dirsek kemiği yönüne sapma (ulnar) + 8° geriye bükülme (manifest torch.wristDevDeg / wristExtDeg).
    Önce el yönü bulunur (fener ekseni = ışık yönü; ön kolun geldiği taraf = istenen dirsek tarafı), ön kol bu elden çıkar,
    dirsek ön kolun ucundadır. Üst kol dirseğe uzanır; menteşe ekseni dirsek düzlemine oturur (dirsek ters bükülemez).
    Ön kolun kendi ekseni etrafındaki dönüşü (pronasyon) ve dirsek açısı ölçülür, anatomik sınırda tutulur. */
 _initWrist(){
  const B=this.B,hl=this.hl,S=this.spec.torch||{};
  const bq={arm:B.arm.quaternion.clone(),fore:B.fore.quaternion.clone(),hand:B.hand.quaternion.clone()};   // bağlama pozu (skeleton.pose sonrası)
  const dev=(S.wristDevDeg!=null?S.wristDevDeg:15)*D2R,ext=(S.wristExtDeg!=null?S.wristExtDeg:8)*D2R;
  const Rd=new THREE.Quaternion().setFromAxisAngle(hl.n,dev);if(hl.f.clone().applyQuaternion(Rd).dot(hl.s)>hl.f.dot(hl.s))Rd.setFromAxisAngle(hl.n,-dev);
  const Re=new THREE.Quaternion().setFromAxisAngle(hl.s,ext);if(hl.f.clone().applyQuaternion(Re).dot(hl.n)>hl.f.dot(hl.n))Re.setFromAxisAngle(hl.s,-ext);
  const handNat=bq.hand.clone().multiply(Rd).multiply(Re);
  const yF=B.hand.position.clone().normalize(),yA=B.fore.position.clone().normalize();               // ön kol ekseni (ön kol yerel), üst kol ekseni (üst kol yerel)
  const fd=yF.clone().applyQuaternion(handNat.clone().invert());                                       // dirsekten bileğe yön, el yerelinde
  const h=new THREE.Vector3().crossVectors(yA,yF.clone().applyQuaternion(bq.fore)).normalize();        // dirsek menteşesi (üst kol yerel)
  h.addScaledVector(yA,-h.dot(yA)).normalize();
  const W=b=>b.getWorldPosition(new THREE.Vector3());this.o.updateMatrixWorld(true);
  /* ön kol burulmasının doğal aralığı. Bağlama pozunda (T-poz: avuç aşağı, dirsek iç yüzü öne) başparmak tarafı dirseğin büküldüğü
     yöne bakar: bu, ön kolun nötr burulmasıdır (çekiç tutuşu). Pronasyon ve supinasyon nötrden en çok 80°; tercih nötr.
     (tn: bilgi için, başparmağı dünya yukarısına getiren burulma.) */
  const fw=B.fore.getWorldQuaternion(new THREE.Quaternion()),ax=yF.clone().applyQuaternion(fw).normalize(),sw=hl.s.clone().applyQuaternion(B.hand.getWorldQuaternion(new THREE.Quaternion()));
  const p1=sw.addScaledVector(ax,-sw.dot(ax)).normalize(),p2=new THREE.Vector3(0,1,0).addScaledVector(ax,-ax.y).normalize();
  const tn=Math.atan2(new THREE.Vector3().crossVectors(p1,p2).dot(ax),p1.dot(p2)),sg=Math.sign(tn)||1;
  const tw={n:tn,pref:0,lo:-80*D2R,hi:80*D2R};
  this.wr={bq,handNat,fd,yA,yF,h,tw,a:W(B.arm).distanceTo(W(B.fore)),b:W(B.fore).distanceTo(W(B.hand)),Rdev:Rd.clone().multiply(Re)};
 }
 // ön kolun bağlama pozuna göre kendi ekseni etrafındaki dönüşü (rad); foreL: ön kolun yerel dönüşü
 _twistOf(foreL){const w=this.wr,rel=w.bq.fore.clone().invert().multiply(foreL),y=w.yF,d=rel.x*y.x+rel.y*y.y+rel.z*y.z;
  const a=2*Math.atan2(d,rel.w);return Math.atan2(Math.sin(a),Math.cos(a));}
 /* el yönünün ışık ekseni etrafındaki serbest dönüşü (dirseğin hangi yandan geldiği) her karede aranır: 24 aday; maliyet
    ön kol burulmasının tercih edilen değerden uzaklığı + istenen dirsek tarafından sapma; doğal aralığın dışı ve 150°'yi aşan
    dirsek elenir. Seçim yumuşak izlenir (ani dönmez). */
 _solveBest(C,A,Ei,S,free,out,dt){
  const w=this.wr,es=Ei.clone().sub(C);es.addScaledVector(A,-es.dot(A)).normalize();const q=new THREE.Quaternion(),tmp={};
  let best=null;const st=out._roll;
  const cost=r=>{const e=Ei.clone().sub(C).applyQuaternion(q.setFromAxisAngle(A,r)).add(C);this._solveArm(C,A,e,S,free,tmp);
   const t=this._twistOf(tmp.armW.clone().invert().multiply(tmp.foreW));const out_=t<w.tw.lo||t>w.tw.hi?6:0;
   return ((t-w.tw.pref)/(25*D2R))**2+(r/(50*D2R))**2+out_+(tmp.elbow>150?6:0);};
  for(let i=0;i<24;i++){const r=-Math.PI+i*Math.PI/12,c=cost(r);if(!best||c<best.c)best={r,c};}
  for(const d of [-.13,-.065,.065,.13]){const r=best.r+d,c=cost(r);if(c<best.c)best={r,c};}
  let r=best.r;if(st!=null){const k=Math.min(1,(dt||.016)*8),dd=angDiff(st,r);r=Math.abs(dd)>2.6?r:st+dd*k;}
  out._roll=r;const e=Ei.clone().sub(C).applyQuaternion(q.setFromAxisAngle(A,r)).add(C);
  return this._solveArm(C,A,e,S,free,out);
 }
 // tutuş noktası (fener ekseninde avucun ortası), el yerelinde, dünya ölçeğinde; fener yoksa avuç ortası
 _gripOff(){if(this._go)return this._go;const t=this.torch;
  if(t){this._go=t.g.position.clone().add(new THREE.Vector3(t.gx,0,0).multiplyScalar(t.sc).applyQuaternion(t.g.quaternion));this._tA=new THREE.Vector3(t.lensSign,0,0).applyQuaternion(t.g.quaternion).normalize();}
  else{this._go=this.hl.f.clone().multiplyScalar(.06*this.m);this._tA=this.hl.s.clone();}
  return this._go;}
 /* C: tutuş noktası hedefi, A: ışık yönü, Ei: dirseğin olması istenen nokta, S: omuz (sabit) ya da S0 (birinci şahıs kolunda
    omuz serbest: dirsekten S0'a doğru üst kol boyu kadar). Dönen: kemiklerin dünya yönleri ve eklem açıları. */
 _solveArm(C,A,Ei,S,free,out){
  const w=this.wr,go=this._gripOff(),tA=this._tA,V=THREE.Vector3,Q=THREE.Quaternion,M=THREE.Matrix4;
  // el yönü: tA → A (tam), ön kolun gelişi (−fd) → dirsek tarafı (en yakın)
  const es=Ei.clone().sub(C),bk=w.fd.clone().negate();
  const l2=bk.addScaledVector(tA,-bk.dot(tA)).normalize(),l3=new V().crossVectors(tA,l2);
  let e2=es.addScaledVector(A,-es.dot(A));if(e2.lengthSq()<1e-10)e2.set(0,-1,0).addScaledVector(A,A.y);e2.normalize();const e3=new V().crossVectors(A,e2);
  const Qh=new Q().setFromRotationMatrix(new M().makeBasis(A,e2,e3).multiply(new M().makeBasis(tA,l2,l3).transpose()));
  const Wr=C.clone().sub(go.clone().applyQuaternion(Qh)),F=w.fd.clone().applyQuaternion(Qh).normalize();
  let E=Wr.clone().addScaledVector(F,-w.b);
  if(free){S=E.clone().add(S.clone().sub(E).setLength(w.a));}
  else{const d=E.clone().sub(S);const sh=S.clone().addScaledVector(d,w.a/Math.max(d.length(),1e-6)).sub(E);E.add(sh);Wr.add(sh);}   // omuz sabit: el ve ön kol birlikte kayar
  const u=E.clone().sub(S).normalize();let H=new V().crossVectors(u,F);
  if(H.lengthSq()<1e-8)H.copy(this._lastH||new V(0,1,0));H.normalize();this._lastH=H.clone();
  const armW=new Q().setFromRotationMatrix(new M().makeBasis(u,H,new V().crossVectors(u,H)).multiply(new M().makeBasis(w.yA,w.h,new V().crossVectors(w.yA,w.h)).transpose()));
  const foreW=Qh.clone().multiply(w.handNat.clone().invert());
  Object.assign(out,{armW,foreW,Qh,S,E,Wr,u,F,elbow:Math.acos(clamp(u.dot(F),-1,1))/D2R});
  return out;
 }
 // çözümü bir iskelete uygula (ana model ya da birinci şahıs kolu): yerel dönüşler; parmaklar oturtulmuş tutuşta
 _applyArm(B,sol,fingers,handNat){
  const pq=B.arm.parent.getWorldQuaternion(new THREE.Quaternion());
  B.arm.quaternion.copy(pq.invert().multiply(sol.armW));
  B.fore.quaternion.copy(sol.armW.clone().invert().multiply(sol.foreW));
  // ön kol burulması (pronasyon/supinasyon) doğal aralığın dışına çıkarsa sınırda tutulur; kalan fark bileğe geçer (el yönü korunur)
  const w=this.wr,y=w.yF,ang=this._twistOf(B.fore.quaternion),cl=clamp(ang,w.tw.lo,w.tw.hi);sol.twist=ang/D2R;sol.twistClamped=cl!==ang;
  B.hand.quaternion.copy(handNat||w.handNat);
  if(sol.twistClamped){B.fore.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(y,cl-ang));B.hand.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(y,ang-cl));}
  for(const [b,q] of fingers)b.quaternion.copy(q);
  B.arm.updateMatrixWorld(true);
 }
 /* üçüncü şahıs (ve izometrik): fener bel hizasında tutulur (yürürken fener taşıyan elin olağan yeri): üst kol aşağı sarkar, dirsek
    ~90° bükülür, ön kol ileri bakar. Tutuş noktası omuzdan 30 cm ileri, 27 cm aşağı, 3 cm içeri; dirsek omzun 26 cm altında istenir.
    (Önceki hedef omuz hizasında 36 cm ilerideydi; omuz uzaklığı yüzünden kol dümdüz öne uzanıyordu.) */
 _armIK(ctx,dt){
  const B=this.B;if(!B.arm||!B.fore||!B.hand||!this.wr)return;const m=this.m;
  const S=B.arm.getWorldPosition(new THREE.Vector3()),A=ctx.aim.clone().normalize(),up=new THREE.Vector3(0,1,0);
  let R=new THREE.Vector3().crossVectors(A,up);if(R.lengthSq()<1e-4)R.set(Math.sin(this.yaw),0,-Math.cos(this.yaw));R.normalize();
  const Ah=new THREE.Vector3(A.x,0,A.z);if(Ah.lengthSq()<1e-6)Ah.set(Math.cos(this.yaw),0,Math.sin(this.yaw));Ah.normalize();
  const TP=this.spec.tpHand||[.3,-.27,-.03],C=S.clone().addScaledVector(Ah,TP[0]*m).addScaledVector(up,TP[1]*m).addScaledVector(R,TP[2]*m);
  const Ei=S.clone().addScaledVector(up,-.26*m).addScaledVector(R,.03*m).addScaledVector(Ah,.02*m);
  this.solTP=this._solveBest(C,A,Ei,S,false,this.solTP||{},dt);this._applyArm(B,this.solTP,this.grip.local);
 }

 /* ---------- birinci şahıs kolu (viewmodel) ----------
    Ana model birinci şahısta çizilmez (eski yedek figürde de böyleydi): kameraya yakın omuz, palto kolu ve gövde görüşü kapatmaz.
    Yerine aynı modelin ikinci kopyası çizilir; yalnız ön kol, el ve parmak üçgenleri (geometri verisi ortak, yalnız üçgen listesi
    ayrı; dokular ve malzeme aynı). Omuz serbesttir: el ekranın sağ altında, dirsek sağ alt köşenin dışına doğru kalır.
    Fener de ikinci kopya (geometri ve malzeme ortak); ışık birinci şahısta bu fenerin lensinden çıkar. */
 _initView(){
  const tpl=this.tpl;let vo;try{vo=Assets.instance(tpl);}catch(e){return;}
  let mesh=null;vo.traverse(n=>{if(n.isSkinnedMesh&&!mesh)mesh=n;});if(!mesh)return;
  vo.traverse(n=>{if(n.isMesh&&n!==mesh)n.visible=false;});
  const bones=mesh.skeleton.bones,byName=new Map(bones.map(b=>[b.name,b]));
  // geometri: ön kol + el + parmaklara ağırlığı ≥ %50 olan köşelerin üçgenleri (şablonda bir kez üretilir, yeniden başlatmada aynısı)
  if(!tpl._fpGeo||tpl._fpGeo.src!==this.mesh.geometry||tpl._fpGeo.v!==2){const g=this.mesh.geometry,SI=g.attributes.skinIndex,SW=g.attributes.skinWeight,sk=this.mesh.skeleton.bones;
   // üst kol yok: kameranın arkasında kalır, derinlik sıkıştırması onu görüşe çekerdi
   const keep=new Set([this.B.fore,this.B.hand,...this.grip.fingers.flat(),...this.grip.thumb].map(b=>sk.indexOf(b)));
   const ok=new Uint8Array(SI.count);for(let i=0;i<SI.count;i++){let w=0;for(let j=0;j<4;j++)if(keep.has(SI.getComponent(i,j)))w+=SW.getComponent(i,j);ok[i]=w>=.5?1:0;}
   const src=g.index?g.index.array:null,n=src?src.length:SI.count,idx=[];
   for(let i=0;i<n;i+=3){const a=src?src[i]:i,b=src?src[i+1]:i+1,c=src?src[i+2]:i+2;if(ok[a]&&ok[b]&&ok[c])idx.push(a,b,c);}
   const fg=new THREE.BufferGeometry();for(const k in g.attributes)fg.setAttribute(k,g.attributes[k]);fg.setIndex(idx);fg.groups=[];
   fg.boundingSphere=new THREE.Sphere(new THREE.Vector3(),1e3);tpl._fpGeo={src:g,geo:fg,tris:idx.length/3,v:2};}
  mesh.geometry=tpl._fpGeo.geo;mesh.frustumCulled=false;mesh.castShadow=false;mesh.receiveShadow=true;mesh.userData.shared=true;
  // kendi malzeme kopyası (dokular ortak): yansıma ışığı (fill). Silas bir kez yüklenir; kopya da bir kez üretilir.
  /* kolun kendi pozlama tavanı: ana modelinkinden yumuşak. Kol kameraya en yakın yüzey; avize ışığında ana tavan (0,45/0,9) elin
     bütün yüzeylerini aynı parlaklığa sıkıştırıyor, el düz ve dokusuz görünüyordu. manifest fpExposure: [k, M]. */
  const fe=this.spec.fpExposure||[.7,1.3];this.vmExpo={knee:{value:fe[0]},max:{value:fe[1]}};
  this.vmFill={value:0};const cm=m=>{const c=m.clone();c.userData={};this._tame(c,this.vmFill,this.vmExpo);return c;};
  mesh.material=Array.isArray(mesh.material)?mesh.material.map(cm):cm(mesh.material);
  // sq: derinlik sıkıştırma (elle kurulan matris), root: kol iskeleti
  const sq=new THREE.Group();sq.name='silas_fp_sikistirma';sq.matrixAutoUpdate=false;this.root.add(sq);
  const root=new THREE.Group();root.name='silas_fp_kol';root.add(vo);root.visible=false;sq.add(root);
  const BB=n=>byName.get(n.name);
  const B={arm:BB(this.B.arm),fore:BB(this.B.fore),hand:BB(this.B.hand)};
  mesh.skeleton.pose();
  const fp=this.fpg,fingers=new Map();for(const [b,q] of (fp?fp.fingers:this.grip.local)){const k=byName.get(b.name);if(k)fingers.set(k,q);}
  // fener kopyası: birinci şahıs tutuşundaki yerinde
  let torch=null;if(this.torch&&this.ttpl){const t=this.torch;const node=new THREE.Group();node.scale.copy(t.node.scale);B.hand.add(node);
   const tw=new THREE.Group();tw.position.copy(fp?fp.pos:t.g.position);tw.quaternion.copy(fp?fp.q:t.g.quaternion);tw.scale.copy(t.g.scale);node.add(tw);
   const ti=Assets.instance(this.ttpl);const src=t.g.children.find(c=>c!==t.lens&&c!==t.glow&&!c.isSprite);if(src){ti.position.copy(src.position);ti.quaternion.copy(src.quaternion);ti.scale.copy(src.scale);}
   let tmat=null;ti.traverse(c=>{if(c.isMesh){c.castShadow=false;c.receiveShadow=true;c.frustumCulled=false;c.material=tmat=cm(c.material);}});tw.add(ti);
   const lens=new THREE.Object3D();lens.position.copy(t.lens.position);tw.add(lens);
   const glow=new THREE.Sprite(t.glow.material);glow.position.copy(t.glow.position);glow.scale.copy(t.glow.scale);glow.renderOrder=3;tw.add(glow);
   torch={g:tw,lens,glow,mat:tmat};}
  this.vm={root,sq,o:vo,mesh,B,fingers,torch,sol:{},tris:tpl._fpGeo.tris,dir:new THREE.Vector3(1,0,0)};
 }
 /* birinci şahıs kolu: kameraya göre elle kurulmuş poz; animasyon klibi, mikser ve çözücü araması yok (gövde animasyonu kolu bozamaz).
    1) Fener ekranın sağ altında (görüş açısına göre: dikey ve yatay ekranda aynı oranda görünür), ışık yönüne bakar; düğme ve
       fener kendi ekseni etrafında, ön kolun burulması doğal kalacak şekilde döner (aşağıda: dönüş seçimi).
    2) El fenerden (sabit tutuş), ön kol elden (doğal bilek), dirsek ön kolun ucunda; üst kol kameranın sağ arka altına, ekran dışına.
    3) Derinlik sıkıştırma: kol, tutuş noktası çevresinde kamera ekseni boyunca fpPose.depthK oranında sıkışır. Kameraya yakın manşet
       ve ön kol perspektifle büyümez (oyunlarda kolu dar görüş açısıyla çizmenin karşılığı); ekrandaki boyutlar elinkine yaklaşır. */
 _updateView(ctx,dt){
  const vm=this.vm,fp=this.fpg,cam=ctx.cam,m=this.m,w=this.wr,V=THREE.Vector3,Q=THREE.Quaternion,M4=THREE.Matrix4,K=this.spec.fpPose||{};
  const cr=new V(1,0,0).applyQuaternion(cam.quaternion),cu=new V(0,1,0).applyQuaternion(cam.quaternion),cf=new V(0,0,-1).applyQuaternion(cam.quaternion);
  const sw=this._sway(dt,ctx.P);
  // derinlik: el uzaklaştıkça ekrandaki yeri aynı kalır, boyutu küçülür (yakında modelin az çokgenli parmakları belirginleşiyordu)
  const dM=K.depth!=null?K.depth:.55,d=dM*m,ty=Math.tan((cam.fov||60)*D2R/2),tx=ty*(cam.aspect||1);
  // dikey ekranda (dar yatay görüş) el kenardan kesilmesin: x oranı en-boy oranıyla .5 (0.7) → .6 (1.78)
  const xr=K.x!=null?K.x:.5+.1*Math.min(Math.max((ctx.cam.aspect-.7)/1.08,0),1);
  const gx=Math.min(d*tx*xr,(K.xMax!=null?K.xMax:.62*dM)*m),gy=Math.max(d*ty*(K.y!=null?K.y:-.62),-(K.yMax!=null?K.yMax:.36*dM)*m);
  const G=cam.position.clone().addScaledVector(cr,gx+sw.x*m).addScaledVector(cu,gy+sw.y*m).addScaledVector(cf,d);
  /* fener yönü: kameranın ileri yönü + salınımın küçük açıları. Kol kameraya kilitli çözülür (her kare aynı dönüş seçilir);
     eskiden gecikmeli bakışa (dönüşte kameradan 15–17° geride) göre her kare yeniden çözülüyor, kol kendi ekseninde 25° kayıyor ve
     gövdeden ayrı dönüyormuş gibi görünüyordu. Bakış gecikmesinin küçük bir kısmı aşağıda bütün kola, omuz çevresinde uygulanır. */
  const A=cf.clone().applyAxisAngle(cu,sw.yaw).applyAxisAngle(cr,sw.pitch).normalize();
  const SP=K.shoulder||[.2,-.32,-.06],S0=cam.position.clone().addScaledVector(cr,SP[0]*m).addScaledVector(cu,SP[1]*m).addScaledVector(cf,SP[2]*m);
  const B0=new M4().makeBasis(fp.tA,fp.tU,new V().crossVectors(fp.tA,fp.tU)).transpose(),AB=new M4().makeBasis(w.yA,w.h,new V().crossVectors(w.yA,w.h)).transpose(),nInv=fp.handNat.clone().invert();
  // fener ekseni etrafındaki dönüş r için kol: el (tutuştan), ön kol (doğal bilek), dirsek, üst kol (dirsekten omuza)
  const solve=r=>{const U=cu.clone().applyAxisAngle(cf,r);U.addScaledVector(A,-U.dot(A));if(U.lengthSq()<1e-8)U.copy(cr);U.normalize();
   const Qh=new Q().setFromRotationMatrix(new M4().makeBasis(A,U,new V().crossVectors(A,U)).multiply(B0));
   const Wr=G.clone().sub(fp.go.clone().applyQuaternion(Qh)),foreW=Qh.clone().multiply(nInv);
   const F=w.yF.clone().applyQuaternion(foreW).normalize(),E=Wr.clone().addScaledVector(F,-w.b);
   const u=E.clone().sub(S0).normalize(),S=E.clone().addScaledVector(u,-w.a);
   let H=new V().crossVectors(u,F);if(H.lengthSq()<1e-8)H.copy(cr);H.normalize();
   const armW=new Q().setFromRotationMatrix(new M4().makeBasis(u,H,new V().crossVectors(u,H)).multiply(AB));
   const elbow=Math.acos(clamp(u.dot(F),-1,1))/D2R,tw=this._twistOf(armW.clone().invert().multiply(foreW));
   return {armW,foreW,Qh,S,E,Wr,u,F,elbow,tw,r};};
  /* dönüş seçimi: ön kol burulması doğal (tercih 0) ve dirsek 35–130° arası; ekran dışı (sağ alt) dirsek tercih. Her kare 12 aday + çevresi,
     seçim yumuşak izlenir (fener dönerken kol sıçramaz). */
  const cost=s=>{const e=s.E.clone().sub(cam.position);return (s.tw/(25*D2R))**2+(s.elbow<35?(35-s.elbow)/10:0)+(s.elbow>130?(s.elbow-130)/10:0)+Math.max(0,e.dot(cu)/m+.12)*20;};
  let best=null;const st=vm._roll;
  for(let i=0;i<12;i++){const s=solve(-Math.PI+i*Math.PI/6),c=cost(s);if(!best||c<best.c)best={s,c};}
  for(const d of [-.26,-.13,.13,.26]){const s=solve(best.s.r+d),c=cost(s);if(c<best.c)best={s,c};}
  let ro=best.s.r;if(st!=null){const kk=Math.min(1,(dt||.016)*10),dd=angDiff(st,ro);ro=Math.abs(dd)>2?ro:st+dd*kk;}vm._roll=ro;
  const sol=Object.assign(vm.sol,solve(ro+sw.roll));const {S}=sol;
  // iskelet: kök kameranın yatay yönüne döner; kol uygulanır, kök omuz S'ye gelecek şekilde kaydırılır
  const sq=vm.sq,r=vm.root;sq.matrix.identity();r.rotation.set(0,Math.PI/2-Math.atan2(cf.z,cf.x),0);r.position.set(0,0,0);sq.updateMatrixWorld(true);
  this._applyArm(vm.B,sol,vm.fingers,fp.handNat);
  const a0=vm.B.arm.getWorldPosition(new V());r.position.copy(S).sub(a0);
  // derinlik sıkıştırma: p' = p + (k−1)·((p−G)·f)·f
  const k=this.noSquash?1:K.depthK!=null?K.depthK:.8,c=k-1,f=cf;
  const Mw=new M4().set(1+c*f.x*f.x,c*f.x*f.y,c*f.x*f.z,0, c*f.y*f.x,1+c*f.y*f.y,c*f.y*f.z,0, c*f.z*f.x,c*f.z*f.y,1+c*f.z*f.z,0, 0,0,0,1);
  const LG=G.clone().applyMatrix4(Mw);Mw.setPosition(G.x-LG.x,G.y-LG.y,G.z-LG.z);
  // bakış gecikmesi: bütün kol omuz çevresinde, gecikmenin %35'i kadar (en çok 6°) döner; kol ve fener birlikte, ışık fener ekseninden
  const aim=ctx.aim.clone().normalize(),lagQ=new Q().setFromUnitVectors(cf,aim),lagA=2*Math.acos(clamp(lagQ.w,-1,1)),lk=lagA>1e-4?Math.min(lagA*(K.lag!=null?K.lag:.35),(K.lagMaxDeg!=null?K.lagMaxDeg:6)*D2R)/lagA:0;
  lagQ.slerp(new Q(),1-lk);const Lm=new M4().makeRotationFromQuaternion(lagQ),Pv=S;
  Lm.setPosition(Pv.clone().sub(Pv.clone().applyQuaternion(lagQ)));Mw.premultiply(Lm);
  sq.matrix.copy(this.root.matrixWorld).invert().multiply(Mw).multiply(this.root.matrixWorld);sq.updateMatrixWorld(true);   // sq dünya = gecikme · Mw · kök
  vm.dir.copy(A).applyQuaternion(lagQ);vm.G=G.clone().applyMatrix4(Lm);
 }
 /* birinci şahıs kol salınımı: animasyon kliplerinden bağımsız, yalnız oyuncunun hızından. Dururken nefes; yürürken adım ritminde
    yanal (yarım frekans) ve dikey (adım frekansı) küçük salınım; koşarken daha hızlı ve geniş. */
 _sway(dt,P){const s=this._sw||(this._sw={t:0,ph:0,amp:0,run:0});s.t+=dt;
  if(this.noSway)return {x:0,y:0,yaw:0,pitch:0,roll:0};
  const spd=Math.hypot(P.vx||0,P.vy||0),mv=clamp(spd/2.7,0,1),run=clamp((spd-3)/1.2,0,1),k=Math.min(1,dt*5);
  s.amp+=(mv-s.amp)*k;s.run+=(run-s.run)*k;const A=s.amp,R=s.run;
  s.ph+=dt*Math.PI*lerp(1.8,2.6,R)*(spd>.05?1:A);
  const br=Math.sin(s.t*1.5),still=1-A;
  return {x:Math.sin(s.ph)*A*lerp(.005,.009,R),y:(Math.cos(2*s.ph)-1)*.5*A*lerp(.006,.012,R)+br*.0015*still,
   yaw:Math.sin(s.ph)*A*lerp(.01,.02,R),pitch:Math.cos(2*s.ph)*A*lerp(.006,.012,R)+br*.003*still,roll:Math.sin(s.ph)*A*lerp(.03,.06,R)};}
 /* aşırı pozlama: karakterin ve fenerin malzemesinde aydınlanma tavanı. Avize ışığı (havuz ışığı, tavandan 0,75 birim aşağıda) ele ve
    paltoya ~1,3 m'den düşüyor, odanın duvarlarına 3–4 m'den; ters kare yasasıyla karakter duvarlardan ~30 kat fazla ışık alıyor ve
    koyu deri palto bile beyaza patlıyordu (fener kapalıyken de: kaynak oda ışığı). Burada yüzeyin aldığı ışık (çıkan ışık ÷ yüzey rengi)
    k'yı aşınca üstel olarak M'ye yaklaşır: renk ve doku aynen kalır, yalnız aşırı ışık sıkışır. Lensin kendi parlaması (emissive) hariç. */
 /* fill (yalnız birinci şahıs kolunun kendi malzeme kopyasında): fenerin aydınlattığı odadan ele geri yansıyan ışık. Elin sırtı kameraya,
    fener ışığı ileriye bakar; yansıma olmadan el ortam ışığında lacivert bir gölge gibi görünüyordu. Yön: kameraya göre sol üst önden
    (görüş uzayında sabit): yüzeyler N·L ile gölgelenir, boğumlar ve parmak arası biçim kazanır (yönsüz dolgu eli düz gösteriyordu). */
 _tame(mat,fill,U=this.expo){if(!mat||mat.userData.silasTame)return;mat.userData.silasTame=true;
  mat.onBeforeCompile=sh=>{sh.uniforms.uKnee=U.knee;sh.uniforms.uMax=U.max;if(fill)sh.uniforms.uFill=fill;
   sh.fragmentShader=sh.fragmentShader.replace('void main() {','uniform float uKnee;uniform float uMax;'+(fill?'uniform float uFill;':'')+'\nvoid main() {').replace('#include <opaque_fragment>',
    (fill?'outgoingLight+=diffuseColor.rgb*uFill*(.3+1.1*max(dot(normal,normalize(vec3(-.35,.65,.65))),0.));\n':'')+
    '{vec3 lit=outgoingLight-totalEmissiveRadiance;float a=max(dot(diffuseColor.rgb,vec3(.2126,.7152,.0722)),.03);float l=dot(lit,vec3(.2126,.7152,.0722))/a;'+
    'if(l>uKnee){float r=uMax-uKnee;float l2=uKnee+r*(1.-exp(-(l-uKnee)/r));outgoingLight=lit*(l2/l)+totalEmissiveRadiance;}}\n#include <opaque_fragment>');};
  mat.customProgramCacheKey=()=>fill?'silasTame2fill':'silasTame2';mat.needsUpdate=true;}
 /* ölçüm (test ve rapor): bilek bükülmesi/sapması/burulması, dirsek açısı, ön kol burulması, parmak boğum açıları (geometrik, + avuca doğru) */
 anatomy(which){
  const vmOn=which==='fp'&&this.vm,B=vmOn?this.vm.B:this.B,sol=vmOn?this.vm.sol:this.solTP||{},hl=this.hl,w=this.wr,D=1/D2R,Wp=b=>b.getWorldPosition(new THREE.Vector3());
  const rel=w.bq.hand.clone().invert().multiply(B.hand.quaternion),f=hl.f.clone().applyQuaternion(rel);
  const out={bilekBukulme:+(Math.asin(clamp(f.dot(hl.n),-1,1))*D).toFixed(1),bilekSapma:+(Math.asin(clamp(f.dot(hl.s),-1,1))*D).toFixed(1),
   dirsek:+(180-Wp(B.arm).sub(Wp(B.fore)).angleTo(Wp(B.hand).sub(Wp(B.fore)))*D).toFixed(1),onKolBurulma:sol.twist!=null?+sol.twist.toFixed(1):null,burulmaSinirda:!!sol.twistClamped};
  const hq=B.hand.getWorldQuaternion(new THREE.Quaternion()),nW=hl.n.clone().applyQuaternion(hq),mesh=vmOn?this.vm.mesh:this.mesh,v=new THREE.Vector3();
  const sk=(i)=>{v.fromBufferAttribute(mesh.geometry.attributes.position,i);mesh.applyBoneTransform(i,v);return v.applyMatrix4(mesh.matrixWorld).clone();};
  const map=b=>vmOn?this.vm.mesh.skeleton.bones.find(x=>x.name===b.name):b;out.parmak={};
  ['isaret','orta','yuzuk','serce'].forEach((nm,i)=>{const ch=this.grip.fingers[i].map(map);const tv=this._vertsOf([this.grip.fingers[i][2]],.5);const tip=new THREE.Vector3();for(const k of tv)tip.add(sk(k));tip.multiplyScalar(1/tv.length);
   const P=[...ch.map(Wp),tip],seg=[];for(let j=1;j<P.length;j++)seg.push(P[j].clone().sub(P[j-1]));
   out.parmak[nm]=seg.slice(1).map((s,j)=>{const a=seg[j];const ref=new THREE.Vector3().crossVectors(seg[0],nW);return +((a.angleTo(s)*D)*Math.sign(new THREE.Vector3().crossVectors(a,s).dot(ref)||1)).toFixed(0);});});
  if(vmOn){const cam=this.eng.cam.position;out.kameraUzaklikCm={dirsek:+(Wp(B.fore).distanceTo(cam)/this.m*100).toFixed(0),bilek:+(Wp(B.hand).distanceTo(cam)/this.m*100).toFixed(0)};}
  return out;}
 // test ve rapor için: boyutlar, klipler, tutuş ölçümleri
 report(){const i=this.info,r={};for(const k in i)r[k]={klip:i[k].name,dogalHiz:+(i[k].speed).toFixed(3),sure:+i[k].dur.toFixed(3)};
  return {model:this.src,fener:this.torchSrc,boyBirim:+this.H.toFixed(3),boyM:+(this.H/this.m).toFixed(3),gozY:+this.eyeY.toFixed(3),
   klipler:Object.fromEntries(Object.entries(this.clips).map(([k,c])=>[k,c.name])),olcum:r,
   fener:this.torch?{uzunlukM:+(this.torch.len/this.m).toFixed(3),lens:this.torch.lensSign<0?'-x':'+x',lensUcgen:this.torch.lensTris,avucBoslukMm:this.grip.gap?+(this.grip.gap.gap/this.m*1000).toFixed(1):null,parmak:this.grip.tips}:null,
   palto:(this.coat||[]).length};}
}
