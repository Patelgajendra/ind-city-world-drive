'use strict';
(()=>{
const rig={list:[],index:0,sequence:null,page:1,hasMore:false,version:0,lastStep:0,viewYaw:0,photo:null,loading:false,map:null,line:null,marker:null,cache:new Map(),calls:[],url:null,renderer:null,images:new Map(),lastYaw:null,turning:false,turnCool:0,turnHeld:0,turnIntent:0,bufferEpoch:0,minPage:1,maxPage:1};
const API='https://api.kartaview.org/2.0/photo/';
const allowedPhoto=p=>p&&p.visibility==='public'&&p.status==='active'&&p.autoImgProcessingResult==='BLURRED'&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lng))&&p.imageProcUrl?.startsWith('https://cdn.kartaview.org/');
const rad=Math.PI/180;
function geoDist(a,b){let dlat=(+b.lat-+a.lat)*rad,dlng=(+b.lng-+a.lng)*rad,h=Math.sin(dlat/2)**2+Math.cos(+a.lat*rad)*Math.cos(+b.lat*rad)*Math.sin(dlng/2)**2;return 6371*2*Math.atan2(Math.sqrt(Math.min(1,h)),Math.sqrt(Math.max(0,1-h)))}
async function request(params){
 const url=API+'?'+new URLSearchParams(params);
 if(rig.cache.has(url))return rig.cache.get(url);
 rig.calls=rig.calls.filter(t=>Date.now()-t<3600000);
 if(rig.calls.length>=80)throw new Error('Hourly free API request limit reached. Try later.');
 rig.calls.push(Date.now());const r=await fetch(url,{signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw new Error('KartaView API returned '+r.status);
 const j=await r.json();if(!Array.isArray(j.result?.data))throw new Error('Street data unavailable.');
 const result={data:j.result.data.filter(allowedPhoto),more:j.result.hasMoreData};rig.cache.set(url,result);return result;
}
function score(p,lat,lng){const d=geoDist({lat,lng},p);const age=Math.max(0,2026-Number((p.shotDate||'2015').slice(0,4)));return d+(p.projection==='SPHERE'?0:.08)+age*.007;}
function ordered(list){return [...new Map(list.map(p=>[p.id,p])).values()].sort((a,b)=>+a.sequenceIndex-+b.sequenceIndex)}
function fetchImage(photo){
 return new Promise((resolve,reject)=>{const im=new Image();im.crossOrigin='anonymous';let timer=setTimeout(()=>reject(Error('Photo load timed out.')),18000);
   im.onload=()=>{clearTimeout(timer);resolve(im)};im.onerror=()=>{clearTimeout(timer);reject(Error('Street photo unavailable.'))};im.src=photo.imageProcUrl;
 });
}
function loadImage(photo){
 if(rig.images.has(photo.id))return rig.images.get(photo.id);
 const task=fetchImage(photo).catch(e=>{rig.images.delete(photo.id);throw e;});rig.images.set(photo.id,task);return task;
}
function bufferNext(){if(!rig.photo||rig.loading||state.mode!=='karta')return;
 const direction=state.gear==='R'?-1:1, ids=new Set([rig.photo.id]);for(let i=1;i<=2;i++){const p=rig.list[rig.index+i*direction];if(p){ids.add(p.id);loadImage(p).catch(()=>{});}}
 for(const id of rig.images.keys())if(!ids.has(id))rig.images.delete(id);
}
function initGL(){
 if(rig.renderer)return rig.renderer;const c=$('panoCanvas'),g=c.getContext('webgl',{alpha:false,antialias:false});if(!g)return null;
 try{
 const compile=(kind,src)=>{const shader=g.createShader(kind);g.shaderSource(shader,src);g.compileShader(shader);if(!g.getShaderParameter(shader,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(shader));return shader;};
 const pr=g.createProgram();g.attachShader(pr,compile(g.VERTEX_SHADER,'attribute vec2 position; varying vec2 uv; void main(){uv=position; gl_Position=vec4(position,0.,1.);}'));
 g.attachShader(pr,compile(g.FRAGMENT_SHADER,'precision mediump float; varying vec2 uv; uniform sampler2D photo; uniform float aspect, yaw; void main(){vec3 ray=normalize(vec3(uv.x*aspect*.64,uv.y*.64,1.)); float ang=atan(ray.x,ray.z)+yaw; float v=0.5-asin(ray.y)/3.14159265; gl_FragColor=texture2D(photo,vec2(fract(0.5+ang/6.2831853),v));}'));
 g.linkProgram(pr);if(!g.getProgramParameter(pr,g.LINK_STATUS))throw Error('Panorama render unavailable');g.useProgram(pr);
 const buf=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,buf);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),g.STATIC_DRAW);
 const pos=g.getAttribLocation(pr,'position');g.enableVertexAttribArray(pos);g.vertexAttribPointer(pos,2,g.FLOAT,false,0,0);const tex=g.createTexture();g.bindTexture(g.TEXTURE_2D,tex);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,g.LINEAR);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MAG_FILTER,g.LINEAR);
 rig.renderer={g,pr,tex,aspect:g.getUniformLocation(pr,'aspect'),yaw:g.getUniformLocation(pr,'yaw'),ready:false};return rig.renderer;
 }catch(e){console.warn('Panorama rendering unavailable',e.message);return null;}
}
function updateSphere(im){const r=initGL();if(!r)return false;try{const {g,tex}=r;const max=Math.min(4096,g.getParameter(g.MAX_TEXTURE_SIZE));const w=Math.min(max,im.naturalWidth),h=Math.round(w*im.naturalHeight/im.naturalWidth);const tmp=document.createElement('canvas');tmp.width=w;tmp.height=h;tmp.getContext('2d').drawImage(im,0,0,w,h);g.bindTexture(g.TEXTURE_2D,tex);g.texImage2D(g.TEXTURE_2D,0,g.RGBA,g.RGBA,g.UNSIGNED_BYTE,tmp);r.ready=true;return true;}catch(e){console.warn(e.message);return false;}}
function drawSphere(){const r=rig.renderer;if(!r?.ready||$('panoCanvas').hidden)return;const c=$('panoCanvas'),d=Math.min(devicePixelRatio||1,1.5);const w=Math.round(c.clientWidth*d),h=Math.round(c.clientHeight*d);if(!w||!h)return;const changed=c.width!==w||c.height!==h;if(changed){c.width=w;c.height=h}if(!changed&&rig.lastYaw===rig.viewYaw)return;rig.lastYaw=rig.viewYaw;const {g,pr}=r;g.viewport(0,0,w,h);g.useProgram(pr);g.uniform1f(r.aspect,w/h);g.uniform1f(r.yaw,rig.viewYaw*rad);g.drawArrays(g.TRIANGLES,0,6)}
function buildMap(){
 if(!window.L)return;
 if(!rig.map){rig.map=L.map('miniMap',{zoomControl:false,dragging:false,scrollWheelZoom:false,doubleClickZoom:false,touchZoom:false,boxZoom:false,keyboard:false,attributionControl:true}).setView([28.6129,77.2295],16);
 L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',updateWhenIdle:true,keepBuffer:0}).addTo(rig.map);
 rig.line=L.polyline([],{color:'#00a9c8',weight:4,opacity:.9}).addTo(rig.map);rig.marker=L.marker([28.6129,77.2295],{icon:L.divIcon({className:'drive-marker',html:'<span>▲</span>',iconSize:[22,22],iconAnchor:[11,11]})}).addTo(rig.map);
 }
 rig.map.invalidateSize(false);
}
function updateMap(photo,newRoute=false){
 if(!window.L)return;buildMap();let p=[+photo.lat,+photo.lng];if(newRoute){rig.line.setLatLngs(rig.list.map(x=>[+x.lat,+x.lng]));rig.map.setView(p,17,{animate:false});}else if(!rig.map.getBounds().pad(-.25).contains(p)){rig.map.panTo(p,{animate:false})}
 rig.marker.setLatLng(p);const el=rig.marker.getElement();if(el?.querySelector('span'))el.querySelector('span').style.transform='rotate('+(Number(photo.heading)||0)+'deg)';
}
function drawFallback(){const c=$('fallback360'),im=rig.sphereImage;if(!im||c.hidden)return;const w=c.clientWidth,h=c.clientHeight;if(!w||!h)return;const d=Math.min(devicePixelRatio||1,1.5);const changed=c.width!==Math.round(w*d)||c.height!==Math.round(h*d);if(changed){c.width=Math.round(w*d);c.height=Math.round(h*d)}if(!changed&&rig.lastYaw===rig.viewYaw)return;rig.lastYaw=rig.viewYaw;const iw=im.width,ih=im.height,ctx=c.getContext('2d');let fw=iw*.27,fh=Math.min(ih*.75,fw*h/w),sy=(ih-fh)*.5;let center=((.5+rig.viewYaw/360)%1+1)%1*iw, start=((center-fw/2)%iw+iw)%iw;let a=Math.min(fw,iw-start),dw=c.width*a/fw;ctx.drawImage(im,start,sy,a,fh,0,0,dw,c.height);if(a<fw)ctx.drawImage(im,0,sy,fw-a,fh,dw,0,c.width-dw,c.height);}
function showPhoto(im,photo,first=false){
 const spherical=photo.projection==='SPHERE'&&im.naturalWidth/im.naturalHeight>1.9&&im.naturalWidth/im.naturalHeight<2.1;
 im.id='roadPhoto';im.alt='Captured real street';im.className='cameraTransition';$('roadPhoto').replaceWith(im);im.hidden=false;$('panoCanvas').hidden=true;$('fallback360').hidden=true;rig.sphereImage=null;
 if(spherical){const scaled=document.createElement('canvas');scaled.width=Math.min(3072,im.naturalWidth);scaled.height=Math.round(scaled.width*im.naturalHeight/im.naturalWidth);scaled.getContext('2d').drawImage(im,0,0,scaled.width,scaled.height);rig.lastYaw=null;rig.sphereImage=scaled;$('roadPhoto').hidden=true;if(updateSphere(im)){$('panoCanvas').hidden=false;drawSphere()}else{$('fallback360').hidden=false;drawFallback()}}
 rig.photo=photo;rig.lastYaw=null;const cap=photo.shotDate?photo.shotDate.slice(0,10):'Capture date unavailable';$('shotDate').textContent=' · '+cap;
 state.heading=Number(photo.heading)||0;updateMap(photo,first);
 $('loadState').hidden=true;$('roadStatus').textContent=(spherical?'360° street photo':'Front-facing street photo')+' · '+(rig.index+1)+' / '+rig.list.length;
}
function toggleReal(on){if(!on){document.querySelector('.road').classList.remove('split');$('miniMapWrap').classList.remove('expanded');}$('realView').hidden=!on;$('photoCredit').hidden=!on;$('miniMapWrap').hidden=!on}
window.hideKarta=()=>{rig.version++;rig.loading=false;rig.turning=false;rig.images.clear();toggleReal(false);};
async function openRoute(lat,lng,label){
 let token=++rig.version;rig.images.clear();rig.turning=false;rig.loading=true;state.speed=0;state.dist=0;state.gear='D';state.busy=false;state.mode='karta';state.paused=true;rig.viewYaw=0;rig.photo=null;
 if(panorama)panorama.setVisible(false);$('street').hidden=true;$('practice').hidden=true;toggleReal(true);$('roadPhoto').hidden=true;$('panoCanvas').hidden=true;$('fallback360').hidden=true;
 $('loadState').hidden=false;$('loadState').textContent='Finding real street photos…';$('mode').textContent='REAL STREET PHOTOS';$('place').textContent=label;$('roadStatus').textContent='Checking coverage…';$('shotDate').textContent='';
 try{
 const nearby=await request({lat,lng,zoomLevel:15,radius:500,join:'sequence',orderBy:'id',orderDirection:'desc'});
 if(token!==rig.version)return;
 if(!nearby.data.length)throw Error('No public street photos found within the requested area. Choose another place.');
 const candidates=nearby.data.filter(p=>p.sequenceId&&Number.isFinite(+p.sequenceIndex)).sort((a,b)=>score(a,lat,lng)-score(b,lat,lng));
 if(!candidates.length)throw Error('No drivable captured route found.');
 let picked=candidates[0];let page=Math.floor(+picked.sequenceIndex/150)+1;let route=await request({sequenceId:picked.sequenceId,page,itemsPerPage:150});
 if(token!==rig.version)return;
 if(!route.data.length)throw Error('The captured sequence has no available photos.');
 rig.sequence=picked.sequenceId;rig.minPage=page;rig.maxPage=page;rig.page=page;rig.hasMore=route.more;rig.list=ordered(route.data);
 rig.index=rig.list.findIndex(p=>p.id===picked.id);if(rig.index<0)rig.index=rig.list.reduce((best,p,i)=>geoDist(picked,p)<geoDist(picked,rig.list[best])?i:best,0);
 let im;try{im=await loadImage(rig.list[rig.index]);}catch(e){const alternative=rig.list[rig.index+1]||rig.list[rig.index-1];if(!alternative)throw e;im=await loadImage(alternative);rig.index=rig.list.indexOf(alternative);}if(token!==rig.version)return;
 state.dist=0;rig.loading=false;rig.lastStep=performance.now();showPhoto(im,rig.list[rig.index],true);state.paused=false;bufferNext();
 if($('menu').open)$('menu').close();$('kartaError').textContent='';
 }catch(e){if(token!==rig.version)return;rig.loading=false;state.paused=true;state.speed=0;$('loadState').textContent=e.message;$('loadState').hidden=false;$('roadStatus').textContent='No route loaded';$('kartaError').textContent=e.message;if(!$('menu').open)$('menu').showModal();}
}
async function step(now){
 if(rig.loading||rig.turning||!rig.photo)return;let token=rig.version;rig.loading=true;state.busy=true;pendingSince=now;rig.lastStep=now;let step=state.gear==='R'?-1:1,n=rig.index+step;
 try{
 if(n<0||n>=rig.list.length){let nextPage=n<0?rig.minPage-1:rig.maxPage+1;if(nextPage<1||(n>=rig.list.length&&rig.hasMore===false))throw Error('End of captured road. Change location or reverse.');
 const extra=await request({sequenceId:rig.sequence,page:nextPage,itemsPerPage:150});if(token!==rig.version)return;if(!extra.data.length)throw Error('End of captured road.');
 const old=rig.photo.id;rig.list=ordered(rig.list.concat(extra.data));rig.index=rig.list.findIndex(p=>p.id===old);rig.page=nextPage;if(n<0)rig.minPage=nextPage;else{rig.maxPage=nextPage;rig.hasMore=extra.more;}n=rig.index+step;
 if(n<0||n>=rig.list.length)throw Error('End of captured road.');
 }
 const photo=rig.list[n];const im=await loadImage(photo);if(token!==rig.version)return;
 const distance=geoDist(rig.photo,photo);if(distance<2)state.dist+=distance;
 rig.index=n;showPhoto(im,photo,false);rig.lastStep=performance.now();
 }catch(e){if(token!==rig.version)return;state.speed=0;state.hold.delete('gas');$('roadStatus').textContent=e.message;}
 finally{if(token===rig.version){state.busy=false;rig.loading=false;bufferNext()}}
}
function bearing(a,b){const t1=+a.lat*rad,t2=+b.lat*rad,dx=(+b.lng-+a.lng)*rad;return (Math.atan2(Math.sin(dx)*Math.cos(t2),Math.cos(t1)*Math.sin(t2)-Math.sin(t1)*Math.cos(t2)*Math.cos(dx))/rad+360)%360;}
async function turnAtJunction(side){
 if(state.mode!=='karta'||!rig.photo||rig.turning||rig.loading)return;
 const now=performance.now();if(rig.turnCool&&now-rig.turnCool<9000){$('roadStatus').textContent='Wait a moment before checking another turn';return;}rig.turnCool=now;rig.turning=true;const token=rig.version,here=rig.photo;
 state.speed=0;state.hold.delete('gas');state.busy=true;pendingSince=now;$('junction').hidden=false;$('junction').textContent='Checking captured '+(side<0?'left':'right')+' roads…';
 try{
 const desired=((Number(here.heading)||state.heading)+side*90+360)%360;
 const bend=rig.list.slice(rig.index+1,rig.index+7).find((p,i)=>geoDist(here,p)<.08&&geoDist(here,p)>.005&&Math.abs(angleDelta(bearing(here,p),desired))<40);
 if(bend){rig.viewYaw=0;$('roadStatus').textContent='Captured road bends '+(side<0?'left':'right')+' ahead. Hold gas to follow.';return;}
 const found=await request({lat:here.lat,lng:here.lng,zoomLevel:17,radius:55,join:'sequence',orderBy:'id',orderDirection:'desc'});
 if(token!==rig.version)return;
 const candidates=found.data.filter(p=>p.sequenceId!==here.sequenceId&&geoDist(here,p)<.06&&Math.abs(angleDelta(Number(p.heading)||bearing(here,p),desired))<50).sort((a,b)=>geoDist(here,a)-geoDist(here,b));
 if(!candidates.length)throw Error('No captured connected turn here. Continue to the next junction.');
 const picked=candidates[0];const page=Math.floor(+picked.sequenceIndex/150)+1;const result=await request({sequenceId:picked.sequenceId,page,itemsPerPage:150});
 if(token!==rig.version)return;
 const route=ordered(result.data);let i=route.findIndex(p=>p.id===picked.id);if(i<0)i=route.reduce((b,p,j)=>geoDist(picked,p)<geoDist(picked,route[b])?j:b,0);
 if(!route[i]||geoDist(here,route[i])>.06)throw Error('No connected captured road here.');
 const next=route[i+1];if(!next||Math.abs(angleDelta(bearing(route[i],next),desired))>65)throw Error('The available recording does not lead into this turn.');
 const im=await loadImage(route[i]);if(token!==rig.version)return;
 rig.list=route;rig.index=i;rig.sequence=picked.sequenceId;rig.minPage=page;rig.maxPage=page;rig.hasMore=result.more;rig.viewYaw=0;state.dist+=geoDist(here,route[i]);showPhoto(im,route[i],true);$('roadStatus').textContent=(side<0?'Left':'Right')+' turn · captured route connected';rig.lastStep=performance.now();
 }catch(e){if(token===rig.version)$('roadStatus').textContent=e.message;}
 finally{if(token===rig.version){rig.turning=false;state.busy=false;$('junction').hidden=true;bufferNext()}}
}
window.kartaTurn=turnAtJunction;
window.kartaTick=(now,dt)=>{
 if(!rig.photo)return;
 if(Math.abs(state.steer)>.04){rig.viewYaw=clamp(rig.viewYaw+state.steer*dt*65,rig.sphereImage?-180:-22,rig.sphereImage?180:22)}else if(!rig.sphereImage){rig.viewYaw*=Math.max(0,1-dt*3)}
 if(!rig.sphereImage){$('roadPhoto').style.transform='scale(1.10) translateX('+(-rig.viewYaw*.22)+'%)';}else if(!$('panoCanvas').hidden)drawSphere();else drawFallback();
 if(state.hold.has('gas')&&Math.abs(state.steer)>.82){rig.turnHeld+=dt;if(rig.turnHeld>1.4&&now-rig.turnCool>12000){rig.turnHeld=0;turnAtJunction(state.steer<0?-1:1)}}else rig.turnHeld=0;
 const interval=Math.max(230,1800-state.speed*20);if(state.speed>1&&!rig.loading&&!rig.turning&&now-rig.lastStep>=interval){bufferNext();step(now);}
};
window.kartaGear=()=>{rig.lastStep=0;bufferNext()};
$('kartaCity').onchange=()=>$('kartaCoords').hidden=$('kartaCity').value!=='custom';
$('startKarta').onclick=()=>{const el=$('kartaCity');const coord=el.value==='custom'?[$('kartaLat').valueAsNumber,$('kartaLng').valueAsNumber]:el.value.split(',').map(Number);if(!coord.every(Number.isFinite)||Math.abs(coord[0])>90||Math.abs(coord[1])>180){$('kartaError').textContent='Enter valid coordinates.';return;}
 openRoute(coord[0],coord[1],el.value==='custom'?'Custom location':el.options[el.selectedIndex].text);
};
$('mapToggle').onclick=()=>{$('miniMapWrap').classList.toggle('expanded');document.querySelector('.road').classList.toggle('split',$('miniMapWrap').classList.contains('expanded'));setTimeout(()=>rig.map?.invalidateSize(false),240)};
$('menu').addEventListener('close',()=>{if(state.mode==='karta'&&!rig.photo)state.paused=true;});
openRoute(28.6129,77.2295,'India Gate area, New Delhi');
})();
