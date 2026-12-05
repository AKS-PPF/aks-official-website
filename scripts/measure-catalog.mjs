// One cold-load sample; this is Chromium mobile emulation, not an iPhone hardware test.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [url, output, mode='measure'] = process.argv.slice(2);
if(!url||!output)throw Error('Usage: node scripts/measure-catalog.mjs URL REPORT [smoke]');
const origin=new URL(url).origin;
if(!new URL(url).hostname.endsWith('.pages.dev')&&!['127.0.0.1','localhost'].includes(new URL(url).hostname))throw Error('Only isolated pages.dev or local staging builds are allowed');
const profile=await mkdtemp(join(tmpdir(),'aks-catalog-browser-'));
const browser=spawn(process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-sync','--disable-background-networking','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
let cdp,socket;
const requests=new Map(), errors=[];
try {
 let port;for(let i=0;i<200;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{}await new Promise(r=>setTimeout(r,50));}
 if(!port)throw Error('Chrome did not start');
 const tabs=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 let id=0;const pending=new Map();
 socket.addEventListener('message',event=>{
  const m=JSON.parse(event.data),p=pending.get(m.id);
  if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);return;}
  const a=m.params||{};
  if(m.method==='Network.requestWillBeSent')requests.set(a.requestId,{url:a.request.url,type:a.type,method:a.request.method,bytes:0,status:null});
  if(m.method==='Network.responseReceived'&&requests.has(a.requestId))Object.assign(requests.get(a.requestId),{status:a.response.status,mime:a.response.mimeType,fromCache:a.response.fromDiskCache||false});
  if(m.method==='Network.loadingFinished'&&requests.has(a.requestId))requests.get(a.requestId).bytes=a.encodedDataLength;
  if(m.method==='Network.loadingFailed'&&requests.has(a.requestId))requests.get(a.requestId).error=a.errorText;
  if(m.method==='Runtime.exceptionThrown')errors.push(a.exceptionDetails.text+': '+(a.exceptionDetails.exception?.description||''));
 });
 cdp=(method,params={})=>new Promise((resolve,reject)=>{const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error(method+' timed out'));},30000);pending.set(key,{resolve,reject,timer});socket.send(JSON.stringify({id:key,method,params}));});
 const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'Evaluation failed');return r.result.value;};
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 await cdp('Network.enable');await cdp('Runtime.enable');await cdp('Page.enable');
 await cdp('Network.clearBrowserCache');await cdp('Network.setCacheDisabled',{cacheDisabled:true});await cdp('Network.setBypassServiceWorker',{bypass:true});
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:3,mobile:true});await cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
 const start=Date.now();await cdp('Page.navigate',{url});await sleep(Math.max(0,15000-(Date.now()-start)));
 const all=[...requests.values()], images=all.filter(r=>r.type==='Image'), cars=images.filter(r=>/color-ppf-car-images|\/car-thumbnails\//.test(r.url));
 const report={url,viewport:{width:390,height:844,dpr:3},browser:'Headless Chromium mobile emulation',cacheDisabled:true,observationMs:15000,imageRequests:images.length,imageTransferBytes:images.reduce((n,r)=>n+r.bytes,0),carRequests:cars.length,colorRequests:images.filter(r=>/aks_colorppf_|\/color-thumbnails\//.test(r.url)).length,failedImages:images.filter(r=>r.error||r.status>=400),images,scriptErrors:errors,allRequestCount:all.length};
 if(mode==='smoke') {
  if(cars.length)throw Error('Car requested before interaction');
  report.visibleCards=await evaluate(`document.querySelectorAll('.color-item[style*="flex"]').length`);
  report.searchFont=await evaluate(`getComputedStyle(document.getElementById('filter-search')).fontSize`);
  report.carFirst=await evaluate(`(()=>{const all=[...document.querySelectorAll('.color-item')];const firstWithout=all.findIndex(c=>!c.querySelector('.aks-card-next'));return {count:all.filter(c=>c.querySelector('.aks-card-next')).length,grouped:firstWithout<0||all.slice(firstWithout).every(c=>!c.querySelector('.aks-card-next'))}})()`);
  // Scroll alone must reveal the next batch without starting any car-photo request.
  await evaluate(`window.scrollTo(0,document.body.scrollHeight)`);await sleep(800);
  report.afterMore=await evaluate(`document.querySelectorAll('.color-item[style*="flex"]').length`);
  report.beforeInteractionCars=[...requests.values()].filter(r=>/color-ppf-car-images|\/car-thumbnails\//.test(r.url)).length;
  await evaluate(`(()=>{let s=document.getElementById('filter-search');s.value='GTPU-0001';s.dispatchEvent(new Event('input',{bubbles:true}));})()`);await sleep(300);
  report.searchCount=await evaluate(`document.getElementById('count-number').textContent`);
  await evaluate(`document.querySelector('.color-item[style*="flex"] .aks-card-gallery').scrollIntoView({block:'center'})`);await sleep(500);
  const rect=await evaluate(`(()=>{const r=document.querySelector('.color-item[style*="flex"] .aks-card-gallery').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
  const x=rect.x+rect.width*.85,y=rect.y+rect.height/2;
  await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  for(let step=1;step<=8;step++){await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x-rect.width*.75*step/8,y}]});await sleep(35);}
  await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await sleep(1500);
  report.afterSwipe=await evaluate(`(()=>{const g=document.querySelector('.color-item[style*="flex"] .aks-card-gallery');return {scrollLeft:g.scrollLeft,width:g.clientWidth,carSrc:g.children[1].currentSrc,carLoaded:g.children[1].complete&&g.children[1].naturalWidth>0}})()`);
  report.afterSwipeCars=[...requests.values()].filter(r=>/color-ppf-car-images|\/car-thumbnails\//.test(r.url)).length;
  // Same-host route flow, and original full-size image retained on detail.
  await cdp('Page.navigate',{url:origin+'/'});await sleep(1800);
  report.home=await evaluate(`({url:location.href,title:document.title,noindex:document.querySelector('meta[name=robots]')?.content})`);
  await evaluate(`document.querySelector('a[href="/pages/color-chart/"]').click()`);await sleep(1800);
  report.catalogNav=await evaluate('location.href');
  await evaluate(`document.querySelector('.color-item').click()`);await sleep(2000);
  report.detail=await evaluate(`({url:location.href,originalImage:[...document.images].some(i=>i.currentSrc.includes('aks_colorppf_GTPU-0001.jpg'))})`);
  report.productionTraffic=[...requests.values()].filter(r=>/https?:\/\/(www\.)?aks-ppf\.com|google-analytics|googletagmanager|googleadservices|doubleclick/.test(r.url));
  if(report.visibleCards!==16||report.afterMore!==32||report.searchFont!=='16px'||!report.carFirst.grouped||report.carFirst.count!==15||report.searchCount!=='1'||report.beforeInteractionCars!==0||!report.afterSwipe.carLoaded||report.afterSwipeCars!==1||!report.detail.originalImage||report.productionTraffic.length||!report.catalogNav.startsWith(origin))throw Error('Smoke checks failed: '+JSON.stringify(report));
 }
 await writeFile(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({imageRequests:report.imageRequests,imageTransferBytes:report.imageTransferBytes,carRequests:report.carRequests,colorRequests:report.colorRequests,scriptErrors:report.scriptErrors,smoke:mode==='smoke'?{visible:report.visibleCards,afterMore:report.afterMore,search:report.searchCount,beforeInteractionCars:report.beforeInteractionCars,afterSwipe:report.afterSwipe,flow:[report.home.url,report.catalogNav,report.detail.url]}:undefined}));
} finally {await cdp?.('Browser.close').catch(()=>{});socket?.close();if(browser.exitCode===null)browser.kill();await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
