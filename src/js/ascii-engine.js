// Thème ASCII d'Opale : moteur de rendu (pochette en glyphes, fond vivant, prairie, éclairage, pulsation).
// Repris tel quel de la maquette « opale-ascii-maquette.html » ; seules changent les attaches au document
// (le thème vit dans un Shadow DOM) et la boucle, qu'on peut arrêter quand le thème n'est pas affiché.
//   .setCover(source, swap)  image / canvas / URL → pochette en glyphes (swap : appelé au moment de la bascule)
//   .setPlaying(bool)        anime ou calme la scène
//   .glitch() .pulse()       décroche RGB ponctuel / coup de tempo
//   .setTempo(bpm) .setBackground(on) .thumb(image, cols, rows)
//   .ambient(image | null)  prête au décor les couleurs d'une autre pochette (page album, playlist, artiste)
//   .cells(image, cols, rows) .atlas()  de quoi dessiner une autre scène avec les mêmes glyphes (voir ascii-scene.js)
//   .start() .stop()

/** opts = { canvas, slot, logo, tagBR, root (élément qui porte les variables --acc…), fontFamily } */
export function createOpaleAscii(opts) {
let running = false;
const RAMP = " .·:;-=+*x%#&$@";                 // densité croissante
const SCR  = "01$#@%&/\\?<>[]{}=+*WM8";          // glyphes de brouillage / pluie
const GLY  = RAMP + SCR;
const TW = 5, TH = 7;                            // cellule d'une miniature (px CSS)
let CW = 5, CH = 7;                              // cellule de la pochette : grandit avec elle (même nombre de glyphes en très grand)
let BW = 11, BH = 15;                            // cellule du fond
let bgMode = 1;                                  // 1 = fond vivant, 0 = noir pur
let GW = 6, GH = 9; const GSTRIP = 234;          // cellule et hauteur de la prairie
const GG = "|()/\\'`,\".:;%#*o";                  // brins : | ( ) / \  pointes : ' ` , "  sol : . : ; % #  fleurs : * o
let atlasG, grL, grX, tmpC, tmpX;
let bpm = 110, beatPh = 0, kick = 0, bar = 0; const rings = [];   // pulsation
let tiltX = 0, tiltY = 0, glyphN = 0, fpsA = 30, statT = 0;
const flies = [], flowers = [], front = [];
const FF = opts.fontFamily;
const logoEl = opts.logo;
let frameNo = 0, doBg = true, doGr = true, doCv = true, forceCv = true, nBg = 0, nGr = 0, nCv = 0, halo, haloX;   // calques recalculés à cadence réduite
const groundY = x => H - 72 - 22*Math.sin(x*.0042+1.3) - 10*Math.sin(x*.013+.4);
const cv = opts.canvas, ctx = cv.getContext('2d');
const slot = opts.slot;
let DPR = 1, W = 0, H = 0;
let atlas, layer, lctx, colC, colX, ghost, ghostX;
const GHOST = 4;                                    // vraie pochette derrière les glyphes : finesse (× la grille)
let mix = .5;                                       // réglage « pochette » : 0 = que des glyphes · 1 = presque l'image
const ghostA = () => mix*.92, glyphA = () => mix <= .6 ? 1 : 1 - (mix-.6)*1.2;
const softenHi = q => { for (let i=0;i<q.length;i+=4){ const m = Math.max(q[i],q[i+1],q[i+2]); if (m > 165){ const k = (165+(m-165)*.5)/m; q[i]*=k; q[i+1]*=k; q[i+2]*=k; } } };
/* son réel (voir audio.rs) : 16 bandes du grave à l'aigu, lissées ; sans son capté, on retombe sur le tempo fixe */
const ab = new Float32Array(16); let aud = null, audT = -1e9, audOn = true, live = false, bassAvg = .4, beatCool = 0, loud = 0, lastAudAt = 0;
const bandAt = d => { const f = Math.max(0, Math.min(14.999, d*15)), i = f|0, k = f-i; return ab[i]*(1-k) + ab[i+1]*k; };
let acc = [157,123,255], accH = 256;
let playing = true, energy = 1;
const mouse = {x:-9999, y:-9999};
const hash = (a,b) => { let h = (a*374761393 + b*668265263) >>> 0; h = (h ^ (h>>>13)) * 1274126177 >>> 0; return (h ^ (h>>>16)) >>> 0; };

/* ── atlas de glyphes (blanc sur transparent) ── */
function mkAtlas(cw, ch, px, wgt, chars = GLY){
  const w = Math.round(cw*DPR), h = Math.round(ch*DPR);
  const c = document.createElement('canvas'); c.width = w*chars.length; c.height = h;
  const a = c.getContext('2d');
  a.fillStyle = '#fff'; a.textAlign = 'center'; a.textBaseline = 'middle';
  a.font = `${wgt} ${Math.round(px*DPR)}px ${FF}`;
  for (let i=0;i<chars.length;i++) a.fillText(chars[i], i*w + w/2, h/2 + .5);
  c.cw = w; c.ch = h; return c;
}
let atlasC, atlasB, bgL, bgX, pal, palX, palT, palTX;
function buildAtlas(){ atlas = mkAtlas(TW, TH, 7.6, 700); CW = CH = 0; atlasB = mkAtlas(BW, BH, 13, 400); atlasG = mkAtlas(GW, GH, 10.5, 700, GG); }

/* ── grille de la pochette ── */
let grid = null;      // {cols,rows,lum,noise,rgb,x,y,w,h}
let src = null, pendingSrc = null;
let tr = {phase:null, p:0};
let rect = {x:0,y:0,w:0,h:0};

/* Tonalité d'une image réduite (1 pixel = 1 glyphe) : le contraste est recalé sur l'image elle-même
   (une pochette sombre ou délavée reste lisible) et les blancs sont retenus pour garder leur détail.
   Renvoie la densité de glyphe par cellule ; `p` reçoit la couleur plaquée sur les glyphes. */
function tone(p, n){
  const raw = new Float32Array(n), hist = new Uint32Array(64);
  for (let i=0;i<n;i++){ const l = (.299*p[i*4]+.587*p[i*4+1]+.114*p[i*4+2])/255; raw[i] = l; hist[Math.min(63,(l*64)|0)]++; }
  let lo = 0, hi = 63, c = 0;
  for (c = 0; lo < 63 && (c += hist[lo]) < n*.03; lo++);
  for (c = 0; hi > 0 && (c += hist[hi]) < n*.03; hi--);
  lo = Math.min(lo/64, .3)*.85; hi = Math.max((hi+1)/64, lo+.3); hi += (1-hi)*.2;   // recalage doux, jamais brutal
  const lum = new Float32Array(n);
  for (let i=0;i<n;i++){
    const r=p[i*4], g=p[i*4+1], b=p[i*4+2];
    let l = Math.min(1, Math.max(0, (raw[i]-lo)/(hi-lo)));
    l = Math.pow(l, .8);                          // remonte un peu les ombres
    if (l > .62) l = .62 + (l-.62)*.72;           // épaule : les hautes lumières ne saturent plus en bloc
    lum[i] = l;
    // couleur vive mais plafonnée : un blanc reste clair sans éblouir, la teinte d'origine est gardée
    const k = 1.16, f = 10, m = Math.max(r,g,b)*k+f, q = m > 226 ? 226/m : 1;
    p[i*4]=(r*k+f)*q; p[i*4+1]=(g*k+f)*q; p[i*4+2]=(b*k+f)*q;
  }
  return lum;
}

/* Couleur qui domine une image (les teintes vives comptent plus), ou null si elle est toute grise. */
function dominant(p, n){
  let hr=0,hg=0,hb=0,hw=0;
  for (let i=0;i<n;i++){
    const r=p[i*4], g=p[i*4+1], b=p[i*4+2], mx=Math.max(r,g,b), mn=Math.min(r,g,b);
    const sat = mx ? (mx-mn)/mx : 0, wgt = sat*sat*(mx/255);
    hr+=r*wgt; hg+=g*wgt; hb+=b*wgt; hw+=wgt;
  }
  return hw > n*.002 ? [hr/hw, hg/hw, hb/hw] : null;
}

function buildGrid(image){
  { // au-delà de ~500 px, ce sont les glyphes qui grandissent, pas leur nombre : une très grande pochette ne coûte pas plus cher
    const s = Math.max(1, rect.w/510), w = Math.round(TW*s*DPR)/DPR, h = Math.round(TH*s*DPR)/DPR;
    if (w !== CW || h !== CH){ CW = w; CH = h; atlasC = mkAtlas(CW, CH, 7.6*s, 700); }
  }
  const cols = Math.max(8, Math.floor(rect.w/CW)), rows = Math.max(8, Math.floor(rect.h/CH));
  if (!colC){ colC = document.createElement('canvas'); colX = colC.getContext('2d', {willReadFrequently:true}); }
  colC.width = cols; colC.height = rows;
  colX.fillStyle = '#000'; colX.fillRect(0,0,cols,rows);
  // recadrage carré centré
  const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, s = Math.min(iw,ih);
  colX.imageSmoothingQuality = 'high';
  colX.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, cols, rows);
  const d = colX.getImageData(0,0,cols,rows), p = d.data, n = cols*rows;
  const noise = new Float32Array(n);
  for (let i=0;i<n;i++) noise[i] = (hash(i,7)%1000)/1000;
  const dom = dominant(p, n);
  const lum = tone(p, n);
  colX.putImageData(d,0,0);
  // image fantôme : la vraie pochette, très atténuée, glissée derrière les glyphes (on la reconnaît mieux)
  if (!ghost){ ghost = document.createElement('canvas'); ghostX = ghost.getContext('2d', {willReadFrequently:true}); }
  ghost.width = cols*GHOST; ghost.height = rows*GHOST; ghostX.imageSmoothingQuality = 'high';
  ghostX.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, ghost.width, ghost.height);
  { // hautes lumières adoucies : un fond blanc reste clair sans éblouir sous les glyphes
    const gd = ghostX.getImageData(0,0,ghost.width,ghost.height); softenHi(gd.data); ghostX.putImageData(gd,0,0);
  }
  // palette 8×8 de la pochette → teinte du fond vivant (fondu progressif vers palT)
  if (!ambOn) paintPal(image);
  if (dom) setAccent(...dom);
  layer.width = cols*atlasC.cw; layer.height = rows*atlasC.ch;
  grid = {cols, rows, lum, noise, rgb:p}; forceCv = true;
}

/* palette 8×8 d'une image → teinte du décor (le fondu vers elle se fait dans la boucle) */
function paintPal(image){
  if (!pal){ pal = document.createElement('canvas'); pal.width = pal.height = 8; palX = pal.getContext('2d');
             palT = document.createElement('canvas'); palT.width = palT.height = 8; palTX = palT.getContext('2d'); }
  const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, s = Math.min(iw,ih);
  palTX.filter = 'saturate(1.7) brightness(1.25)'; palTX.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, 8, 8); palTX.filter = 'none';
}
let ambOn = false, sceneT = null, sceneA = null;    // décor prêté à une page : couleur visée, couleur affichée

function accentOf(r,g,b){
  // garde la teinte, impose saturation/clarté pour rester lisible sur noir
  const mx=Math.max(r,g,b), mn=Math.min(r,g,b); let h=0; const d=mx-mn||1;
  if (mx===r) h=((g-b)/d)%6; else if (mx===g) h=(b-r)/d+2; else h=(r-g)/d+4;
  h = (h*60+360)%360;
  const s=.92, l=.68, c=(1-Math.abs(2*l-1))*s, x=c*(1-Math.abs((h/60)%2-1)), m=l-c/2;
  const t = h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];
  return {rgb: t.map(v => Math.round((v+m)*255)), h};
}
function setAccent(r,g,b){
  const a = accentOf(r,g,b), h = a.h; acc = a.rgb; accH = Math.round(h);
  const st = opts.root.style;
  st.setProperty('--acc', `rgb(${acc})`); st.setProperty('--acc-rgb', acc.join(','));
  st.setProperty('--acc2', `hsl(${(h+55)%360} 95% 72%)`); st.setProperty('--acc3', `hsl(${(h+305)%360} 95% 70%)`);   // teintes voisines : reflets d'opale
}

/* ── particules (désagrégation de l'ancienne pochette) ── */
const parts = [];
function shed(){
  if (!grid || rect.w <= 20) return;
  const {cols,rows,lum,rgb} = grid;
  for (let k=0;k<340;k++){
    const i = hash(k, performance.now()|0) % (cols*rows);
    if (lum[i] < .18) continue;
    parts.push({x:rect.x+(i%cols)*CW, y:rect.y+((i/cols)|0)*CH, vx:(Math.random()-.5)*50, vy:-Math.random()*70,
      g:SCR[(Math.random()*SCR.length)|0], c:`${rgb[i*4]},${rgb[i*4+1]},${rgb[i*4+2]}`, life:1, rate:.35+Math.random()*.5});
  }
}

/* ── pluie de glyphes ── */
let drops = [];
function buildRain(){
  drops = [];
  for (let x=7; x<W; x+=14) if (Math.random()<.34)
    drops.push({x, y:Math.random()*H, v:40+Math.random()*130, len:4+(Math.random()*14|0), seed:(Math.random()*1e6)|0, hot:Math.random()<.09});
}

function resize(){
  DPR = Math.min(window.devicePixelRatio||1, 2);
  W = innerWidth; H = innerHeight;
  // cellules calées sur les pixels de l'écran : à 125 % ou 150 %, glyphes et couleurs restent bien l'un sur l'autre
  const snap = v => Math.round(v*DPR)/DPR; BW = snap(11); BH = snap(15); GW = snap(6); GH = snap(9);
  cv.width = Math.round(W*DPR); cv.height = Math.round(H*DPR);
  if (!layer){ layer = document.createElement('canvas'); lctx = layer.getContext('2d'); }
  if (!bgL){ bgL = document.createElement('canvas'); bgX = bgL.getContext('2d'); }
  bgL.width = Math.round(Math.ceil(W/BW)*BW*DPR); bgL.height = Math.round(Math.ceil(H/BH)*BH*DPR);
  if (!grL){ grL = document.createElement('canvas'); grX = grL.getContext('2d'); tmpC = document.createElement('canvas'); tmpX = tmpC.getContext('2d'); }
  grL.width = Math.round(Math.ceil(W/GW)*GW*DPR) + 40; grL.height = Math.round(Math.ceil(GSTRIP/GH)*GH*DPR);
  tmpC.width = cv.width; tmpC.height = cv.height;
  flies.length = 0;
  for (let i=0;i<Math.round(W/46);i++) flies.push({x:Math.random()*W, d:18+Math.random()*190, ph:Math.random()*9, sp:.5+Math.random()*.9});
  buildAtlas(); buildRain(); measure(true);
}

/* ── éclairage : révèle un calque de glyphes dans un halo (pochette, lanterne du curseur) ── */
function light(L, oy, lx, ly, R, alpha, warm){
  const x0 = Math.max(0, Math.floor(lx-R)), y0 = Math.max(oy, Math.floor(ly-R));
  const x1 = Math.min(W, Math.ceil(lx+R)), y1 = Math.min(oy + L.height/DPR, H, Math.ceil(ly+R));
  const w = x1-x0, h = y1-y0; if (w <= 0 || h <= 0) return;
  tmpX.setTransform(DPR,0,0,DPR,0,0); tmpX.globalAlpha = 1;
  tmpX.globalCompositeOperation = 'source-over'; tmpX.clearRect(x0,y0,w,h);
  tmpX.drawImage(L, x0*DPR, (y0-oy)*DPR, w*DPR, h*DPR, x0, y0, w, h);
  const g = tmpX.createRadialGradient(lx,ly,0,lx,ly,R); g.addColorStop(0,'rgba(0,0,0,1)'); g.addColorStop(.45,'rgba(0,0,0,.5)'); g.addColorStop(1,'rgba(0,0,0,0)');
  tmpX.globalCompositeOperation = 'destination-in'; tmpX.fillStyle = g; tmpX.fillRect(x0,y0,w,h);
  if (warm){ tmpX.globalCompositeOperation = 'source-atop'; tmpX.fillStyle = 'rgba(255,212,150,.62)'; tmpX.fillRect(x0,y0,w,h); }
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = alpha;
  ctx.drawImage(tmpC, x0*DPR, y0*DPR, w*DPR, h*DPR, x0, y0, w, h);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
}

/* ── prairie de glyphes : brins qui ploient au vent, aux rafales, au curseur et aux ondes du tempo ── */
function drawGrass(t, cxC, cyC, palRect){
  const cols = Math.ceil(W/GW), rows = Math.ceil(GSTRIP/GH), top = H - rows*GH, aw = atlasG.cw, ah = atlasG.ch;
  if (!doGr) return top;
  nGr = 0;
  grX.setTransform(1,0,0,1,0,0); grX.globalCompositeOperation = 'source-over'; grX.globalAlpha = 1; grX.clearRect(0,0,grL.width,grL.height);
  const e = .25 + .75*energy; flowers.length = 0;
  for (let c=0;c<cols;c++){
    const x = c*GW + GW/2, gy = groundY(x), rb = Math.floor((gy-top)/GH);
    const h1 = hash(c, 11), clump = .5 + .5*Math.sin(c*.07+2)*Math.sin(c*.023+1);
    const sp = live || loud > .02 ? bandAt(Math.abs(x-cxC)/(W*.55)) : 0;
    const hb = 2 + (((h1%100)/100) * (3 + 7*clump) + sp*(2.5 + ((h1>>5)%3)))|0;
    let w = (Math.sin(x*.012 - t*1.1)*.6 + Math.sin(x*.031 - t*2.3 + 1.7)*.35) * e;
    const gu = Math.max(0, Math.sin(x*.004 - t*.55)), gust = gu*gu*gu*gu*e; w += gust*1.4;       // rafale qui traverse
    let lit = gust*.45 + kick*.14 + sp*.3;
    const dxm = x - mouse.x;
    if (dxm > -90 && dxm < 90 && mouse.y > gy-180 && mouse.y < gy+70) w += (dxm<0?-1:1)*(1-Math.abs(dxm)/90)*2.4;   // l'herbe s'écarte du curseur
    const ddx = x-cxC, ddy = gy-cyC, dC = Math.sqrt(ddx*ddx+ddy*ddy);
    for (let q=0;q<rings.length;q++){ const b = 1-Math.abs(dC-rings[q].r)/70; if (b > 0){ w += (ddx<0?-1:1)*b*rings[q].a*1.7; lit += b*rings[q].a*.7; } }
    for (let k=0;k<=hb;k++){
      const row = rb-k; if (row < 0) break;
      const f = k/hb, Lk = w*(.3+.7*f);
      let gi = Lk<-1.1 ? 4 : Lk<-.4 ? 1 : Lk>1.1 ? 3 : Lk>.4 ? 2 : 0;
      if (k === hb) gi = (h1>>8)%5===0 ? 8 : Lk<-.5 ? 6 : Lk>.5 ? 5 : 7;
      grX.globalAlpha = Math.min(1, .36 + .5*f + lit);
      grX.drawImage(atlasG, gi*aw, 0, aw, ah, c*aw + Math.round(Lk*f*GW*.9*DPR), row*ah, aw, ah);
      nGr++;
    }
    if ((h1>>12)%19 === 0) flowers.push(c*GW + w*GW*.9, top + (rb-hb-1)*GH, (h1>>4)&1);
    grX.globalAlpha = .34;                                                                    // sol
    for (let row=rb+1; row<rows; row++){ const hs = hash(c,row); if (hs%100 < 74-(row-rb)*5){ grX.drawImage(atlasG, (9+hs%5)*aw, 0, aw, ah, c*aw, row*ah, aw, ah); nGr++; } }
  }
  grX.globalAlpha = 1; grX.globalCompositeOperation = 'source-in'; grX.imageSmoothingEnabled = true;
  grX.drawImage(pal, palRect[0]*DPR, (palRect[1]-top)*DPR, palRect[2]*DPR, palRect[3]*DPR);
  grX.globalCompositeOperation = 'source-atop'; grX.fillStyle = `rgba(${(sceneA || acc).map(v => v|0)},.42)`; grX.fillRect(0,0,grL.width,grL.height);   // garantit une herbe colorée même si la pochette est sombre
  return top;
}
function measure(force){
  const r = slot.getBoundingClientRect(), was = rect.w;
  const ch = Math.abs(r.width-rect.w)>1 || Math.abs(r.height-rect.h)>1;
  rect = {x:r.left, y:r.top, w:r.width, h:r.height};
  if ((ch||force) && src && rect.w>20) buildGrid(src);
  if (was <= 20 && rect.w > 20 && src && !tr.phase) tr = {phase:'in', p:.3};   // la pochette repousse quand on revient au lecteur
}

/* ── boucle ── */
let cost = 8, ease = 0, easeT = 0;       // temps passé par image (ms) → cadence des calques allégée sur un PC à la peine (0 à 2)
let last = 0, tick = 0, glitchT = 0, nextGlitch = 6;
function frame(now){
  if (!running) return;
  requestAnimationFrame(frame);
  if (document.hidden || now-last < 31) return;
  const c0 = performance.now();
  const dt = Math.min(.08, (now-last)/1000); last = now; const t = now/1000; tick = (t*7)|0;
  energy += ((live ? Math.min(1.25, .3 + loud*2.2) : playing ? 1 : .12)-energy)*Math.min(1,dt*2.5);
  measure(false);
  fpsA += (1/dt - fpsA)*.05; frameNo++;
  doBg = frameNo%(3+ease*2) === 0 || !nBg; doGr = frameNo%(2+ease) === 0 || !nGr;
  if (logoEl) logoEl.style.setProperty('--k', kick.toFixed(2));          // le logo bat sur le temps
  // son réel capté : les bandes suivent la musique, la pulsation vient des vraies basses (voir setAudio)
  live = audOn && !!aud && now - audT < 500 && aud.l > 3;
  if (live){ let m = 0; for (let i=0;i<16;i++){ const v = aud.b[i]/255; ab[i] += (v-ab[i])*(v > ab[i] ? .6 : .16); m += ab[i]; } loud += (m/16 - loud)*.2; }
  else { for (let i=0;i<16;i++) ab[i] *= .9; loud *= .9;
    // sinon, pulsation au tempo : coup à chaque temps, onde depuis la pochette à chaque mesure
    if (playing){ beatPh += dt*bpm/60; if (beatPh >= 1){ beatPh -= 1; kick = 1; if (++bar % 4 === 0) rings.push({r:40, a:1}); } } }
  kick *= Math.exp(-dt*6.5);
  for (let q=rings.length-1;q>=0;q--){ rings[q].r += 430*dt; rings[q].a -= dt*.5; if (rings[q].a <= 0) rings.splice(q,1); }
  const vis = rect.w > 20, cxC = vis ? rect.x+rect.w/2 : W/2, cyC = vis ? rect.y+rect.h/2 : H*.42;
  const lit = mouse.x > -999;
  ctx.setTransform(DPR,0,0,DPR,0,0);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.filter = 'none';
  ctx.fillStyle = '#050308'; ctx.fillRect(0,0,W,H);
  { const goal = sceneT || acc; if (!sceneA) sceneA = goal.slice(); for (let i=0;i<3;i++) sceneA[i] += (goal[i]-sceneA[i])*Math.min(1,dt*2.2); }
  const A = sceneA.map(v => v|0).join(',');

  /* fond vivant : nappe de couleur + champ de glyphes qui s'écoule, teintés par la pochette */
  if (pal){ palX.globalAlpha = .07; palX.drawImage(palT,0,0); }
  const zx = W*.2, zy = H*.2, dxp = Math.sin(t*.07)*zx*.8, dyp = Math.cos(t*.05)*zy*.8;
  if (bgMode && pal){
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.globalAlpha = .26; ctx.drawImage(pal, -zx+dxp, -zy+dyp, W+2*zx, H+2*zy); ctx.globalAlpha = 1;
    const bc = Math.ceil(W/BW), brw = Math.ceil(H/BH), aw = atlasB.cw, ah = atlasB.ch, RN = RAMP.length;
    if (doBg){ nBg = 0;
    bgX.globalCompositeOperation = 'source-over'; bgX.clearRect(0,0,bgL.width,bgL.height);
    const ts = t*(.35+.65*energy)*.6 + 40;
    const bmx = mouse.x/BW, bmy = mouse.y/BH;
    for (let y=0;y<brw;y++){
      const sy = Math.sin(y*.11 - ts*.31), cy2 = y*.085;
      for (let x=0;x<bc;x++){
        let v = Math.sin(x*.075 + ts*.42 + 1.9*sy) * Math.sin(cy2 + ts*.23 + 1.6*Math.sin(x*.052 - ts*.19)) ;
        v = .5 + .5*v; v = v*v*v;
        const ddx = x-bmx, ddy = (y-bmy)*1.36, dd = ddx*ddx+ddy*ddy;
        if (dd < 49) v += (1-Math.sqrt(dd)/7)*.5;
        if (rings.length){ const rx = x*BW-cxC, ry = y*BH-cyC, rd = Math.sqrt(rx*rx+ry*ry);
          for (let q=0;q<rings.length;q++){ const b = 1-Math.abs(rd-rings[q].r)/46; if (b > 0) v += b*rings[q].a*.75; } }
        let gi = (v*RN)|0; if (gi<=0) continue; if (gi>=RN) gi = RN-1; nBg++;
        if (hash(y*bc+x, tick)%100 < 2) gi = RN + hash(x,y+tick)%SCR.length;
        bgX.drawImage(atlasB, gi*aw, 0, aw, ah, x*aw, y*ah, aw, ah);
      }
    }
    bgX.globalCompositeOperation = 'source-in'; bgX.imageSmoothingEnabled = true;
    bgX.drawImage(pal, (-zx+dxp)*DPR, (-zy+dyp)*DPR, (W+2*zx)*DPR, (H+2*zy)*DPR);
    }
    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = .27;
    ctx.drawImage(bgL, 0, 0, bgL.width/DPR, bgL.height/DPR);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    // la pochette éclaire le champ autour d'elle (plus fort sur le temps) ; le curseur est une lanterne chaude
    if (vis) light(bgL, 0, cxC, cyC, rect.w*(1.15+.25*kick), .3+.45*kick, false);
    if (lit) light(bgL, 0, mouse.x, mouse.y, 190, .85, true);
    // zone calme derrière la pochette pour qu'elle reste nette
    if (rect.w > 20){
      const cxm = rect.x+rect.w/2, cym = rect.y+rect.h/2, rr = rect.w*.78;
      const gm = ctx.createRadialGradient(cxm,cym,rr*.35,cxm,cym,rr); gm.addColorStop(0,'rgba(5,3,8,.86)'); gm.addColorStop(1,'rgba(5,3,8,0)');
      ctx.fillStyle = gm; ctx.fillRect(cxm-rr,cym-rr,rr*2,rr*2);
    }
  }

  /* sol lumineux */
  const fy = H-4, g = ctx.createLinearGradient(0,H-150,0,H);
  g.addColorStop(0,`rgba(${A},0)`); g.addColorStop(.75,`rgba(${A},${.16+.1*energy})`); g.addColorStop(1,`rgba(${A},${.3+.14*energy})`);
  ctx.fillStyle = g; ctx.fillRect(0,H-150,W,150);

  /* pluie */
  ctx.font = `12px ${FF}`; ctx.textAlign='center'; ctx.textBaseline='top';
  for (const d of drops){
    d.y += d.v*dt*(.25+.75*energy);
    if (d.y - d.len*14 > H){ d.y = -20; d.v = 40+Math.random()*130; d.len = 4+(Math.random()*14|0); d.hot = Math.random()<.09; d.seed = (Math.random()*1e6)|0; }
    const row0 = Math.floor(d.y/14);
    for (let k=0;k<d.len;k++){
      const ry = (row0-k)*14; if (ry<46||ry>H) continue;
      const ch = SCR[hash(d.seed+row0-k, (t*1.5+d.seed)|0)%SCR.length];
      const a = (1-k/d.len);
      if (hash(d.seed, row0-k)%3) continue;          // colonnes clairsemées, comme des gouttes
      ctx.fillStyle = k===0 ? `rgba(255,255,255,${.75})` : d.hot ? `rgba(255,59,107,${a*.55})` : `rgba(${A},${a*.38})`;
      ctx.fillText(ch, d.x, ry);
    }
  }

  /* prairie + lucioles */
  if (pal){
    const gtop = drawGrass(t, cxC, cyC, [-zx+dxp, -zy+dyp, W+2*zx, H+2*zy]);
    ctx.beginPath(); ctx.moveTo(0,H); for (let x=0;x<=W+12;x+=12) ctx.lineTo(x, groundY(x)+4); ctx.lineTo(W,H); ctx.closePath();
    ctx.fillStyle = 'rgba(5,3,8,.78)'; ctx.fill();                                   // le sol masque le fond
    ctx.globalAlpha = .78; ctx.drawImage(grL, 0, gtop, grL.width/DPR, grL.height/DPR); ctx.globalAlpha = 1;
    if (vis) light(grL, gtop, cxC, Math.max(cyC, H-330), rect.w*(1.5+.3*kick), .5+.5*kick, false);
    else light(grL, gtop, W/2, H-200, W*.5, .25+.4*kick, false);
    if (lit){
      light(grL, gtop, mouse.x, mouse.y, 200, 1, true);
      const lg = ctx.createRadialGradient(mouse.x,mouse.y,0,mouse.x,mouse.y,170); lg.addColorStop(0,'rgba(255,212,150,.07)'); lg.addColorStop(1,'rgba(255,212,150,0)');
      ctx.fillStyle = lg; ctx.fillRect(mouse.x-170, mouse.y-170, 340, 340);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let k=0;k<flowers.length;k+=3){                                             // fleurs blanches
      ctx.globalAlpha = .55 + .35*kick;
      ctx.drawImage(atlasG, (14+flowers[k+2])*atlasG.cw, 0, atlasG.cw, atlasG.ch, flowers[k], flowers[k+1], GW, GH);
    }
    const e2 = .3 + .7*energy;
    for (const f of flies){                                                          // lucioles
      f.x += (Math.sin(t*f.sp + f.ph)*16 + 9*e2)*dt; if (f.x > W+20) f.x = -20;
      const fx = f.x, fyy = groundY(fx) - f.d + Math.sin(t*f.sp*.7 + f.ph*2)*20;
      const a = (.25 + .75*Math.max(0, Math.sin(t*f.sp*1.7 + f.ph))) * (.6+.4*e2) + kick*.2;
      ctx.globalAlpha = Math.min(1,a)*.1; ctx.fillStyle = `rgb(${A})`; ctx.beginPath(); ctx.arc(fx,fyy,9,0,7); ctx.fill();
      ctx.globalAlpha = Math.min(1,a)*.28; ctx.beginPath(); ctx.arc(fx,fyy,4,0,7); ctx.fill();
      ctx.globalAlpha = Math.min(1,a); ctx.fillStyle = '#fff'; ctx.fillRect(fx-1, fyy-1, 2, 2);
    }
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  }

  /* transitions */
  if (tr.phase){
    tr.p += dt / (tr.phase==='out' ? .42 : .95);
    if (tr.p >= 1){
      if (tr.phase==='out'){ src = pendingSrc; pendingSrc = null; onSwap && onSwap(); measure(true); buildGrid(src); tr = {phase:'in', p:0}; glitchT = .16; }
      else tr = {phase:null, p:0};
    }
  }
  nextGlitch -= dt; if (nextGlitch<0){ glitchT = .1+Math.random()*.1; nextGlitch = 5+Math.random()*9; }
  if (glitchT>0) glitchT -= dt;

  /* pochette en glyphes */
  if (grid && rect.w > 20){
    const {cols,rows,lum,noise} = grid, aw = atlasC.cw, ah = atlasC.ch, RN = RAMP.length;
    const mx = (mouse.x-rect.x)/CW, my = (mouse.y-rect.y)/CH, R = 8;
    // relief : les zones claires se décalent plus que les sombres selon le curseur (faux 3D)
    const tgx = (lit ? Math.max(-1, Math.min(1, (mouse.x-cxC)/(rect.w*.9))) : 0) + Math.sin(t*.45)*.25;
    const tgy = (lit ? Math.max(-1, Math.min(1, (mouse.y-cyC)/(rect.h*.9))) : 0) + Math.cos(t*.37)*.2;
    tiltX += (tgx-tiltX)*Math.min(1,dt*4); tiltY += (tgy-tiltY)*Math.min(1,dt*4);
    const p3x = -tiltX*8*DPR, p3y = -tiltY*6*DPR, beat = 1 + kick*.17;
    const ph = tr.phase, p = tr.p;
    doCv = frameNo%(2+ease) === 0 || forceCv || !!ph || glitchT > 0 || (Math.abs(mouse.x-cxC) < rect.w*.75 && Math.abs(mouse.y-cyC) < rect.h*.75);
    if (doCv){ forceCv = false; front.length = 0; nCv = 0;
    lctx.setTransform(1,0,0,1,0,0); lctx.globalCompositeOperation='source-over'; lctx.clearRect(0,0,layer.width,layer.height);
    for (let y=0;y<rows;y++){
      const ny = y/rows;
      for (let x=0;x<cols;x++){
        const i = y*cols+x; let l = lum[i];
        let r = 1;
        if (ph==='in'){ const dx=(x/cols-.5)*1.25, dy=1-ny; r = (p*1.75 - (Math.sqrt(dx*dx+dy*dy)*.8 + noise[i]*.3))*5; }
        else if (ph==='out'){ r = 1 - (p*1.5 - (ny*.7 + noise[i]*.3))*5; }
        if (r <= 0) continue;
        if (r < 1){ if (l>.05 || noise[i]>.8) front.push(x, y, RN + hash(i,tick)%SCR.length); continue; }
        // respiration + scintillement
        const l0 = l; l *= (.9 + .1*Math.sin(x*.22 + y*.17 - t*1.5)) * beat;
        let gi = (l*(RN-.01))|0;
        if (hash(i,tick)%100 < 5) gi++;
        // lentille autour du curseur
        const dx = x-mx, dy = (y-my)*(CH/CW), dd = dx*dx+dy*dy;
        if (dd < R*R){ const s = 1-Math.sqrt(dd)/R; gi += (s*5)|0; if (s>.35 && hash(i,tick*3)%100 < s*60) gi = RN + hash(i,tick*3)%SCR.length; else if (gi>=RN) gi = RN-1; }
        else if (gi >= RN) gi = RN-1;
        if (gi <= 0) continue; nCv++;
        lctx.drawImage(atlasC, gi*aw, 0, aw, ah, x*aw + (((l0-.4)*p3x)|0), y*ah + (((l0-.4)*p3y)|0), aw, ah);
      }
    }
    // teinte : la couleur de la pochette est plaquée sur les glyphes
    lctx.globalCompositeOperation = 'source-in'; lctx.imageSmoothingEnabled = false;
    lctx.drawImage(colC, 0, 0, layer.width, layer.height);
    }

    const dw = cols*CW, dh = rows*CH, ox = rect.x + (rect.w-dw)/2, oy = rect.y + (rect.h-dh)/2;
    // image fantôme (suit l'apparition / la désagrégation)
    if (ghost && mix > .01){
      const gv = ph === 'in' ? Math.max(0, p*1.6-.6) : ph === 'out' ? Math.max(0, 1-p*2.2) : 1;
      if (gv > 0){
        // l'image respire avec le tempo et glisse à contre-sens des glyphes (profondeur)
        const ga = ghostA()*gv*(1 + .07*Math.sin(t*1.1)) + .1*kick*gv*Math.min(1, mix*4), gx = tiltX*3.5, gy = tiltY*2.6;
        ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, dw, dh); ctx.clip();
        ctx.globalCompositeOperation = 'screen';      // le noir de la pochette reste transparent : pas de plaque sombre derrière les glyphes
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = Math.min(1, ga); ctx.drawImage(ghost, ox+gx-4, oy+gy-4, dw+8, dh+8);
        // balayage : une bande lumineuse descend lentement et révèle un peu plus l'image à son passage
        const sp = ((t*.11) % 1.5) - .25, gh = ghost.height, gw = ghost.width;
        for (let k=0;k<3;k++){
          const hb = (.16 - k*.05)*gh, y0 = sp*gh - hb/2, a0 = Math.max(0, y0), a1 = Math.min(gh, y0+hb);
          if (a1 <= a0) continue;
          ctx.globalAlpha = .1*gv*Math.min(1, mix*3);
          ctx.drawImage(ghost, 0, a0, gw, a1-a0, ox+gx-4, oy+gy-4 + a0/gh*(dh+8), dw+8, (a1-a0)/gh*(dh+8));
        }
        ctx.restore(); ctx.globalAlpha = 1;
      }
    }
    // halo
    ctx.globalCompositeOperation = 'lighter';
    if (!halo){ halo = document.createElement('canvas'); haloX = halo.getContext('2d'); }
    if (doCv){                                         // halo : copie réduite ×1/6 puis ré-agrandie (flou quasi gratuit)
      const hw = Math.round(dw/6) + 8, hh = Math.round(dh/6) + 8;      // marge de 4 px pour que la lueur déborde du cadre
      if (halo.width !== hw || halo.height !== hh){ halo.width = hw; halo.height = hh; } else haloX.clearRect(0,0,hw,hh);
      haloX.imageSmoothingEnabled = true; haloX.imageSmoothingQuality = 'high';
      haloX.filter = 'blur(1.4px)'; haloX.drawImage(layer, 4, 4, hw-8, hh-8); haloX.filter = 'none';   // flou sur une image minuscule : négligeable
    }
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    const gA = glyphA();
    ctx.globalAlpha = Math.min(1, .62 + .3*kick)*gA;
    { const sx = dw/(halo.width-8), sy = dh/(halo.height-8); ctx.drawImage(halo, ox-4*sx, oy-4*sy, halo.width*sx, halo.height*sy); }
    ctx.globalAlpha = 1;
    if (glitchT > 0){
      // décrochage : bandes décalées + images fantômes
      ctx.globalAlpha = .55*gA; ctx.drawImage(layer, ox-4, oy, dw, dh); ctx.drawImage(layer, ox+4, oy, dw, dh); ctx.globalAlpha = gA;
      for (let b=0;b<5;b++){
        const by = (hash(b,tick)%rows)*CH, bh = (1+hash(b,tick+1)%4)*CH, off = (hash(b,tick+2)%40)-20;
        ctx.drawImage(layer, 0, by*DPR, layer.width, bh*DPR, ox+off, oy+by, dw, bh);
      }
    } else { ctx.globalAlpha = gA; ctx.drawImage(layer, ox, oy, dw, dh); }
    ctx.globalAlpha = 1;
    // front d'apparition en blanc
    for (let k=0;k<front.length;k+=3) ctx.drawImage(atlasC, front[k+2]*aw, 0, aw, ah, ox+front[k]*CW, oy+front[k+1]*CH, CW, CH);
    ctx.globalCompositeOperation = 'source-over';
  }

  /* particules */
  if (parts.length){
    ctx.font = `700 9px ${FF}`;
    for (let k=parts.length-1;k>=0;k--){
      const q = parts[k]; q.vy += 520*dt; q.x += q.vx*dt; q.y += q.vy*dt;
      const gq = groundY(q.x)-8; if (q.y > gq){ q.y = gq; q.vy *= -.25; q.vx *= .6; q.rate = 1.6; }
      q.life -= q.rate*dt;
      if (q.life<=0){ parts.splice(k,1); continue; }
      ctx.fillStyle = `rgba(${q.c},${Math.min(1,q.life*1.4)})`; ctx.fillText(q.g, q.x, q.y);
    }
  }
  statT -= dt; if (statT < 0){ statT = .5; const tb = opts.tagBR; if (tb && grid) tb.textContent = `${grid.cols}×${grid.rows} · ${nBg+nGr+nCv} glyphes à l'écran · ${Math.round(fpsA)} ips${live ? ' · ♪ son réel' : ''}`; }
  if (opts.onFrame) opts.onFrame(now, kick);                               // les scènes des pages suivent la même cadence
  // trop lent depuis un moment : décor et prairie redessinés moins souvent ; on y revient quand ça va mieux
  cost += (performance.now()-c0 - cost)*.04; easeT += dt;
  if (easeT > 2.5){ easeT = 0; if (cost > 19 && ease < 2) ease++; else if (cost < 9 && ease > 0) ease--; }
}

let onSwap = null, coverSeq = 0;
function loadSource(s, cb){
  if (typeof s !== 'string') return cb(s);
  const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => cb(im); im.onerror = () => {}; im.src = s;
}
const api = {
  setCover(s, swap){ const sq = ++coverSeq; loadSource(s, im => {
    if (sq !== coverSeq) return;                          // une autre pochette a été demandée entre-temps
    pendingSrc = im; onSwap = swap || null;
    if (!src){ src = im; pendingSrc = null; onSwap && onSwap(); measure(true); buildGrid(src); tr = {phase:'in', p:0}; }
    else { shed(); tr = {phase:'out', p:0}; }
  }); },
  setPlaying(b){ playing = !!b; },
  glitch(){ glitchT = .18; },
  setTempo(b){ bpm = Math.max(50, Math.min(190, b || 110)); },   // cadence de la pulsation
  pulse(){ kick = 1; rings.push({r:40, a:1}); },
  thumb(image, cols, rows){                 // miniature statique en glyphes (listes, cartes, page album)
    const tc = document.createElement('canvas'), tx = tc.getContext('2d');
    const sc = document.createElement('canvas'); sc.width = cols; sc.height = rows; const sx = sc.getContext('2d');
    const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, s = Math.min(iw,ih);
    sx.fillStyle = '#000'; sx.fillRect(0,0,cols,rows); sx.imageSmoothingQuality = 'high';
    sx.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, cols, rows);
    const d = sx.getImageData(0,0,cols,rows), p = d.data, aw = atlas.cw, ah = atlas.ch, RN = RAMP.length;
    tc.width = cols*aw; tc.height = rows*ah;
    const lum = tone(p, cols*rows);
    for (let i=0;i<cols*rows;i++){
      const gi = (lum[i]*(RN-.01))|0;
      if (gi > 0) tx.drawImage(atlas, gi*aw, 0, aw, ah, (i%cols)*aw, ((i/cols)|0)*ah, aw, ah);
    }
    sx.putImageData(d,0,0);
    tx.globalCompositeOperation = 'source-in'; tx.imageSmoothingEnabled = false; tx.drawImage(sc, 0, 0, tc.width, tc.height);
    // la vraie image dessous : très présente sur une petite vignette (sinon illisible), discrète sur une grande
    tx.globalCompositeOperation = 'destination-over'; tx.imageSmoothingEnabled = true; tx.imageSmoothingQuality = 'high';
    tx.globalAlpha = Math.max(.08, Math.min(.96, Math.max(.34, Math.min(.78, .9 - cols*.014))*(.3 + 1.4*mix)));
    tx.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, tc.width, tc.height);
    tx.globalAlpha = 1; tx.globalCompositeOperation = 'source-over';
    return tc;
  },
  setBackground(m){ bgMode = m ? 1 : 0; },   // 1 = fond vivant · 0 = noir pur
  setCoverMix(v){ mix = Math.max(0, Math.min(1, +v || 0)); forceCv = true; },   // 0 = très ASCII · 1 = très image
  coverMix(){ return mix; },
  /* Son réel : une trame { b: 16 niveaux 0-255 du grave à l'aigu, l: niveau global } une trentaine de fois par seconde. */
  setAudio(f){
    if (!f || !f.b || f.b.length < 16) return;
    const now = performance.now(), dtA = Math.min(.2, (now-lastAudAt)/1000); lastAudAt = now;
    aud = f; audT = now;
    if (!audOn || f.l <= 3) return;
    // coup de grosse caisse : les basses dépassent nettement leur moyenne récente
    const bass = (f.b[0]*.8 + f.b[1] + f.b[2]*.7)/637;
    beatCool -= dtA;
    if (bass > bassAvg*1.22 + .07 && bass > .34 && beatCool <= 0){
      const st = Math.min(1, .5 + (bass-bassAvg)*1.7);
      kick = Math.max(kick, st); beatCool = .19;
      if (st > .8 && (++bar % 2 === 0)) rings.push({r:40, a:Math.min(1, st)});
    }
    bassAvg += (bass-bassAvg)*Math.min(1, dtA*3);
  },
  setAudioEnabled(b){ audOn = !!b; },
  audioLive(){ return live; },
  scene(){ return cv; },                      // la scène en cours (fond, pochette, prairie), pour une capture
  source(){ return src; },
  accent(){ return acc.slice(); },
  level(){ return live ? Math.min(1, loud) : -1; },   // niveau du son capté (0 à 1), -1 si rien n'est capté
  beat(){ return kick; },
  busy(){ return ease; },                     // 0 = tout va bien · 1, 2 = PC à la peine, décor allégé
  mouse(){ return mouse; },
  /* Couleurs d'une image, prêtes pour le CSS : { rgb, h } (même règle que l'accent du lecteur), ou null si elle est grise. */
  tint(image){
    const c = document.createElement('canvas'); c.width = c.height = 24; const x = c.getContext('2d', {willReadFrequently:true});
    const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, s = Math.min(iw,ih);
    x.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, 24, 24);
    const d = dominant(x.getImageData(0,0,24,24).data, 576);
    return d ? accentOf(...d) : null;
  },
  /* Le décor prend les couleurs d'une page ouverte ; null : il revient à celles du titre en cours. */
  ambient(image){
    ambOn = !!image;
    if (image){ paintPal(image); const a = this.tint(image); sceneT = a ? a.rgb : null; }
    else { sceneT = null; if (src) paintPal(src); }
  },
  /* Une image réduite à une cellule par glyphe : densité et couleur de chacune. */
  cells(image, cols, rows){
    const c = document.createElement('canvas'); c.width = cols; c.height = rows; const x = c.getContext('2d', {willReadFrequently:true});
    const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, s = Math.min(iw,ih);
    x.fillStyle = '#000'; x.fillRect(0,0,cols,rows); x.imageSmoothingQuality = 'high'; x.drawImage(image, (iw-s)/2, (ih-s)/2, s, s, 0, 0, cols, rows);
    const d = x.getImageData(0,0,cols,rows), lum = tone(d.data, cols*rows); x.putImageData(d,0,0);
    return {canvas: c, lum, rgb: d.data, cols, rows};
  },
  atlas(){ return {canvas: atlas, w: atlas.cw, h: atlas.ch, ramp: RAMP.length, scr: SCR.length, chars: GLY}; },
  /* Pochette en glyphes, en grand, pour l'export : image fixe (ni lentille ni pulsation), plus fine que l'écran. */
  still({cols = 110, px = 3, mix: m = mix} = {}){
    if (!src) return null;
    const rows = Math.max(8, Math.round(cols*TW/TH)), cw = TW*px, ch = TH*px, Wd = cols*cw, Hd = rows*ch;
    const iw = src.naturalWidth || src.width, ih = src.naturalHeight || src.height, sq = Math.min(iw,ih), sx0 = (iw-sq)/2, sy0 = (ih-sq)/2;
    const sc = document.createElement('canvas'); sc.width = cols; sc.height = rows; const sx = sc.getContext('2d', {willReadFrequently:true});
    sx.fillStyle = '#000'; sx.fillRect(0,0,cols,rows); sx.imageSmoothingQuality = 'high'; sx.drawImage(src, sx0, sy0, sq, sq, 0, 0, cols, rows);
    const d = sx.getImageData(0,0,cols,rows), p = d.data, lum = tone(p, cols*rows), RN = RAMP.length;
    // glyphes blancs, puis la couleur de chaque cellule plaquée dessus
    const gl = document.createElement('canvas'); gl.width = Wd; gl.height = Hd; const g = gl.getContext('2d');
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 ${Math.round(7.6*px)}px ${FF}`;
    let n = 0;
    for (let y=0;y<rows;y++)
      for (let x=0;x<cols;x++){ const gi = Math.min(RN-1, (lum[y*cols+x]*(RN-.01))|0); if (gi > 0){ g.fillText(RAMP[gi], x*cw + cw/2, y*ch + ch/2 + .5); n++; } }
    sx.putImageData(d,0,0);
    g.globalCompositeOperation = 'source-in'; g.imageSmoothingEnabled = false; g.drawImage(sc, 0, 0, Wd, Hd);
    const out = document.createElement('canvas'); out.width = Wd; out.height = Hd; const o = out.getContext('2d');
    o.fillStyle = '#050308'; o.fillRect(0,0,Wd,Hd);
    if (m > .01){                               // la vraie pochette dessous, hautes lumières adoucies
      const gh = document.createElement('canvas'); gh.width = Math.min(Wd, 1200); gh.height = Math.min(Hd, 1200); const gx = gh.getContext('2d', {willReadFrequently:true});
      gx.imageSmoothingQuality = 'high'; gx.drawImage(src, sx0, sy0, sq, sq, 0, 0, gh.width, gh.height);
      const gd = gx.getImageData(0,0,gh.width,gh.height); softenHi(gd.data); gx.putImageData(gd,0,0);
      o.globalCompositeOperation = 'screen'; o.globalAlpha = Math.min(1, m*.92); o.imageSmoothingQuality = 'high'; o.drawImage(gh, 0, 0, Wd, Hd);
    }
    const gA = m <= .6 ? 1 : 1 - (m-.6)*1.2;
    o.globalCompositeOperation = 'lighter';
    o.globalAlpha = .5*gA; o.filter = `blur(${Math.round(3*px)}px)`; o.drawImage(gl, 0, 0); o.filter = 'none';      // lueur
    o.globalAlpha = gA; o.drawImage(gl, 0, 0);
    o.globalAlpha = 1; o.globalCompositeOperation = 'source-over';
    return {canvas: out, cols, rows, glyphs: n};
  },
  /* La pochette en caractères, à coller n'importe où (un caractère fait environ deux fois sa largeur en hauteur). */
  text(cols = 72){
    if (!src) return '';
    const rows = Math.max(4, Math.round(cols*.5)), R = " .,:;-=+*x%#&$@";
    const iw = src.naturalWidth || src.width, ih = src.naturalHeight || src.height, sq = Math.min(iw,ih);
    const sc = document.createElement('canvas'); sc.width = cols; sc.height = rows; const sx = sc.getContext('2d', {willReadFrequently:true});
    sx.fillStyle = '#000'; sx.fillRect(0,0,cols,rows); sx.imageSmoothingQuality = 'high'; sx.drawImage(src, (iw-sq)/2, (ih-sq)/2, sq, sq, 0, 0, cols, rows);
    const p = sx.getImageData(0,0,cols,rows).data, lum = tone(p, cols*rows), out = [];
    for (let y=0;y<rows;y++){ let line = ''; for (let x=0;x<cols;x++) line += R[Math.min(R.length-1, (lum[y*cols+x]*(R.length-.01))|0)]; out.push(line.replace(/\s+$/, '')); }
    return out.join('\n');
  },
};

api.start = () => {
  if (running) return;
  running = true;
  resize();
  requestAnimationFrame(frame);
};
api.stop = () => { running = false; };
api.isRunning = () => running;
addEventListener('resize', () => { if (running) resize(); });
addEventListener('mousemove', e => { mouse.x = e.clientX; mouse.y = e.clientY; });
document.documentElement.addEventListener('mouseleave', () => { mouse.x = mouse.y = -9999; });
return api;
}
