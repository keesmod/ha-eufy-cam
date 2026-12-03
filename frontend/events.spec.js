import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
const source=await readFile(new URL('../custom_components/eufy_viewer/frontend/eufy-viewer-card.js',import.meta.url),'utf8');
const mp4=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15','-t','2','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
const jpeg=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=320x180','-frames:v','1','-f','image2pipe','pipe:1']);
// #353: 35 person, 15 pet (5 of them also person), 60 without a notification, one unknown type that the card drops.
const rows=Array.from({length:105},(_,i)=>({id:(i+1).toString(16).padStart(32,'0'),entity_id:i%2?'camera.garden':'camera.front',start:`2026-09-05T12:${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}`,end:'2026-09-05T12:03:00',thumbnail:true,detections:i===104?['alien']:[...(i%3===0?['person']:[]),...(i%7===1?['pet']:[])]}));
test.beforeEach(async({page})=>{
 await page.route('http://events-test.invalid/**',route=>{const url=new URL(route.request().url());if(url.pathname==='/api/eufy_viewer/events')return route.fulfill({json:url.searchParams.has('month')?{days:['2026-09-01','2026-09-05'],scope:'homebase'}:{recordings:rows,complete:true}});if(url.pathname.endsWith('/thumbnail'))return route.fulfill({contentType:'image/jpeg',body:jpeg});if(url.pathname.endsWith('/playback')){const id=url.pathname.split('/').at(-2);return route.fulfill({json:{path:'/api/eufy_viewer/playback/'+id,url:'/api/eufy_viewer/playback/'+id+'?authSig=test'}});}if(url.pathname.startsWith('/api/eufy_viewer/playback/'))return route.request().method()==='DELETE'?route.fulfill({status:204}):route.fulfill({contentType:'video/mp4',body:mp4});return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body style="margin:0;max-width:900px"></body></html>'});});
 await page.goto('http://events-test.invalid');await page.addScriptTag({content:source,type:'module'});
 await page.evaluate(async()=>{await customElements.whenDefined('eufy-events-card');window.urls=[];window.released=[];const create=URL.createObjectURL;URL.createObjectURL=blob=>{if(blob.type==='video/mp4')throw new Error('Video blobs unsupported');return create(blob);};window.card=document.createElement('eufy-events-card');card.setConfig({});document.body.append(card);card.hass={language:'en',connection:new EventTarget(),states:{'camera.front':{state:'idle',attributes:{viewer_card:true,friendly_name:'Front'}},'camera.garden':{state:'idle',attributes:{viewer_card:true,friendly_name:'Garden'}}},fetchWithAuth:(path,init)=>{urls.push(path);if(init?.method==='DELETE')released.push(path);return fetch(path,init);}};});
});
test('105 events, camera filter, bounded previews, marked calendar and adjacent real playback',async({page})=>{
 expect(await page.evaluate(()=>urls)).toEqual([]);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.event')).toHaveCount(12);await expect(page.locator('.preview img')).toHaveCount(12);expect(await page.locator('.preview').first().evaluate(e=>Math.abs(e.getBoundingClientRect().width/e.getBoundingClientRect().height-16/9))).toBeLessThan(.03);
 expect((await page.evaluate(()=>urls)).filter(u=>u.includes('thumbnail')).length).toBe(12);
 await page.locator('.camera').selectOption('camera.garden');await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.camera-name').first()).toHaveText('Garden');
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('2 / 5');
 await page.locator('summary').click();await page.locator('.month').fill('2026-09');await expect(page.locator('.marked')).toHaveCount(2);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 const title=await page.locator('.player-title').textContent();await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).not.toHaveText(title);await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.getByRole('button',{name:'Close',exact:true}).click();expect(await page.locator('video').getAttribute('src')).toBeNull();await expect.poll(()=>page.evaluate(()=>released.length)).toBe(2);expect((await page.evaluate(()=>urls)).some(u=>u.includes('/live')||u.includes('/snapshot'))).toBe(false);
});
test('leaving cancels a thumbnail and no hidden requests or media can resume',async({page})=>{
 await page.evaluate(()=>{window.aborts=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{window.pending=true;init.signal.addEventListener('abort',()=>{aborts++;reject(new DOMException('Aborted','AbortError'));});}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.pending)).toBe(true);await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await expect.poll(()=>page.evaluate(()=>aborts)).toBe(1);await expect(page.locator('dialog')).not.toBeVisible();
 const count=await page.evaluate(()=>urls.length);await page.waitForTimeout(900);expect(await page.evaluate(()=>urls.length)).toBe(count);
});
test('incomplete history is not displayed as a successful empty day',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({status:503,json:{error:'history_incomplete'}}));await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('complete day could not be confirmed');await expect(page.locator('.event')).toHaveCount(0);
});
test('mobile layout stays within the screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('events player recovers a late codec error once and reports a repeated failure',async({page})=>{
 await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await page.locator('.event').first().click();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 const fail=()=>page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;});
 await fail();
 await expect.poll(()=>page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(2);
 await expect(page.locator('.player-status')).toHaveText('');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await fail();
 await expect(page.locator('.player-status')).toContainText('unavailable');
 await expect.poll(()=>page.evaluate(()=>released.length)).toBe(2);
 expect(await page.locator('video').getAttribute('src')).toBeNull();
 expect(await page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(2);
});
// Plays the first recording natively, then a late codec error starts the H.264 recovery, whose prepare request waits until it is aborted.
const lateRecovery=async page=>{
 await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';window.held=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.includes('/playback?card_version')?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;});
 await expect.poll(()=>page.evaluate(()=>held)).toBe(1);await expect(page.locator('.player-status')).toHaveText('Preparing recording…');
 return page.locator('.status').textContent();
};
test('closing the player during a late codec recovery leaves no stopped status for a later leave',async({page})=>{
 const status=await lateRecovery(page);
 await page.getByRole('button',{name:'Close',exact:true}).click();
 expect(await page.evaluate(()=>card.active)).toBe(false);
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText(status);
});
test('leaving during a late codec recovery shows that it stopped',async({page})=>{
 await lateRecovery(page);
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 expect(await page.evaluate(()=>card.active)).toBe(false);
});

test('unavailable recording cameras cannot trigger history or calendar requests',async({page})=>{
 await page.evaluate(()=>{for(const state of Object.values(card.ha.states))state.attributes.capabilities={recordings:{available:false,status:'unsupported',reason:'standalone_transport_unverified'}};card.hass=card.ha;});
 await expect(page.getByRole('button',{name:'Show recordings',exact:true})).toBeDisabled();
 await expect(page.locator('.status')).toContainText('No camera with available recordings');
 await page.evaluate(()=>{card.load();card.loadCalendar();});
 expect(await page.evaluate(()=>urls)).toEqual([]);
});


test('playback mode persists and shows actual processing while retaining position', async ({page}, testInfo) => {
  await page.route('**/api/eufy_viewer/playback/*?authSig=*', route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2])+1,mp4.length) : mp4.length;
    return route.fulfill({status:range?206:200,contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end-1}/${mp4.length}`}:{})},body:mp4.subarray(start,end)});
  });
  await page.route('**/recordings/**/playback?**', route => {
    const native = new URL(route.request().url()).searchParams.get('format') === 'native';
    const media = native ? {source:'hevc',output:'hevc',processing:'remux',fallback:false} : {source:'hevc',output:'h264',processing:'nvidia',fallback:false};
    const path='/api/eufy_viewer/playback/'+'a'.repeat(32);
    return route.fulfill({json:{path,url:path+'?authSig=test',media}});
  });
  await page.getByRole('button',{name:'Show recordings',exact:true}).click(); await page.locator('.event').first().click();
  await expect(page.locator('.recording-media')).toHaveText('NVIDIA transcode');
  await page.screenshot({path:testInfo.outputPath('recording-player.png')});
  await page.locator('video').evaluate(v=>{v.pause();v.currentTime=0.5;});
  await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeCloseTo(0.5,1);
  await page.locator('.recording-mode').selectOption('native');
  await expect(page.locator('.recording-media')).toHaveText('Native remux');
  await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeCloseTo(0.5,1);
  expect(await page.locator('video').evaluate(v=>v.paused)).toBe(true);
  expect(await page.evaluate(()=>localStorage.getItem('eufy-viewer.recording-mode'))).toBe('native');
  await page.evaluate(()=>{const other=document.createElement('eufy-events-card');document.body.append(other);window.other=other;});
  await expect(page.locator('eufy-events-card').last().locator('.recording-mode')).toHaveValue('native');
  await page.evaluate(()=>other.remove());
  await page.reload();
  expect(await page.evaluate(()=>localStorage.getItem('eufy-viewer.recording-mode'))).toBe('native');
});

test('explicit Native never retries codec errors and offers H264', async ({page}) => {
  await page.evaluate(()=>localStorage.setItem('eufy-viewer.recording-mode','native'));
  await page.getByRole('button',{name:'Show recordings',exact:true}).click(); await page.locator('.event').first().click();
  await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  const before=await page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length);
  await page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;});
  await expect(page.locator('dialog')).toContainText('Select H.264');
  expect(await page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(before);
  await expect(page.locator('.recording-media')).toHaveText('');
  await page.locator('.recording-mode').selectOption('h264');
  await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await expect(page.locator('.recording-media')).toHaveText('Processing unknown');
});

test('switching during preparation discards late metadata and retains the latest mode', async ({page}) => {
  await page.evaluate(()=>{
    const ha=card.ha,original=ha.fetchWithAuth;let first=true;
    ha.fetchWithAuth=(path,init)=>{
      if(init?.method==='POST'&&first){first=false;return new Promise(resolve=>{window.finishOld=()=>{const p='/api/eufy_viewer/playback/'+'b'.repeat(32);resolve(new Response(JSON.stringify({path:p,url:p+'?authSig=test',media:{source:'hevc',output:'h264',processing:'nvidia',fallback:false}})));};});}
      return original(path,init);
    };
  });
  await page.getByRole('button',{name:'Show recordings',exact:true}).click(); await page.locator('.event').first().click();
  await expect.poll(()=>page.evaluate(()=>typeof window.finishOld)).toBe('function');
  await expect(page.locator('.recording-media')).toHaveText('');
  await page.locator('.recording-mode').selectOption('h264');
  // Complete the cancelled response so its signed session can be released.
  await page.evaluate(()=>finishOld());
  await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await expect(page.locator('.recording-mode')).toHaveValue('h264');
  await expect(page.locator('.recording-media')).toHaveText('Processing unknown');
  await expect.poll(()=>page.evaluate(()=>released.some(p=>p.endsWith('b'.repeat(32))))).toBe(true);
});

test('GPU fallback metadata is truthful and storage denial leaves playback usable', async ({page}) => {
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('Storage denied');};Storage.prototype.getItem=()=>{throw new Error('Storage denied');};});
  await page.route('**/recordings/**/playback**', route => {
    const path='/api/eufy_viewer/playback/'+'a'.repeat(32);
    return route.fulfill({json:{path,url:path+'?authSig=test',media:{source:'hevc',output:'h264',processing:'software',fallback:true}}});
  });
  await page.getByRole('button',{name:'Show recordings',exact:true}).click(); await page.locator('.event').first().click();
  await expect(page.locator('.recording-media')).toHaveText('Software transcode after NVIDIA failure');
  await page.locator('.recording-mode').selectOption('h264');
  await expect(page.locator('.recording-mode')).toHaveValue('h264');
  await expect(page.locator('.recording-media')).toHaveText('Software transcode after NVIDIA failure');
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await expect(page.locator('.recording-media')).toHaveText('');
});

// auto_load (#338): replaces the default card with one that loads without a tap.
const autoCard=(page,config={auto_load:true})=>page.evaluate(config=>{const ha=card.ha;card.remove();window.card=document.createElement('eufy-events-card');card.setConfig(config);card.hass=ha;document.body.append(card);},config);
const lists=page=>page.evaluate(()=>urls.filter(u=>u.includes('&date=')).map(u=>new URL(u,location.href).searchParams.get('date')));
const pageVisible=(page,visible)=>page.evaluate(visible=>{Object.defineProperty(document,'visibilityState',{value:visible?'visible':'hidden',configurable:true});document.dispatchEvent(new Event('visibilitychange'));},visible);

// #353: detection types from recorded Eufy notifications.
const typeOptions=page=>page.locator('.type option').evaluateAll(options=>options.map(o=>[o.value,o.textContent]));
test('detection types label the tiles and filter the list together with the camera',async({page})=>{
 await expect(page.locator('.type')).toHaveValue('');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['none','No type']]);
 await expect(page.locator('.event').nth(0).locator('.event-type')).toHaveText('Person');await expect(page.locator('.event').nth(1).locator('.event-type')).toHaveText('Pet');await expect(page.locator('.event').nth(2).locator('.event-type')).toHaveCount(0);
 await page.locator('.type').selectOption('person');await expect(page.locator('.status')).toContainText('35 recordings');await expect(page.locator('.event-type').first()).toHaveText('Person');
 await page.locator('.type').selectOption('pet');await expect(page.locator('.status')).toContainText('15 recordings');await expect(page.locator('.event-type').filter({hasText:'Person · Pet'})).toHaveCount(4);
 await page.locator('.type').selectOption('none');await expect(page.locator('.status')).toContainText('60 recordings');await expect(page.locator('.event-type')).toHaveCount(0);
 await page.locator('.type').selectOption('person');await page.locator('.camera').selectOption('camera.garden');await expect(page.locator('.status')).toContainText('17 recordings');
 await page.locator('.event').first().click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:03 · Person');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:09 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // A camera without recordings of the chosen type says so, and the choice stays for the next day.
 await page.locator('.camera').selectOption('camera.front');await page.locator('.type').selectOption('none');await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 expect(await typeOptions(page)).toEqual([['','Alle typen'],['person','Persoon'],['pet','Huisdier'],['none','Zonder type']]);await expect(page.locator('.type')).toHaveValue('none');
 await page.locator('.date').fill('2026-09-06');await page.locator('.date').dispatchEvent('change');await expect(page.locator('.status')).toContainText('30 opnames');await expect(page.locator('.type')).toHaveValue('none');
});
test('the detection option preselects a type, also one the day does not have, and is validated',async({page})=>{
 await autoCard(page,{detection:'person'});await expect(page.locator('.type')).toHaveValue('person');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('35 recordings');await expect(page.locator('.type')).toHaveValue('person');
 await autoCard(page,{detection:'vehicle',auto_load:true});await expect(page.locator('.status')).toHaveText('No recordings of this type for this camera and day.');
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['vehicle','Vehicle'],['none','No type']]);await expect(page.locator('.type')).toHaveValue('vehicle');
 await page.locator('.type').selectOption('');await expect(page.locator('.status')).toContainText('105 recordings');
 for(const detection of ['cat',1,'notification','Person'])expect(await page.evaluate(detection=>{try{document.createElement('eufy-events-card').setConfig({detection});}catch(error){return error.message;}},detection)).toBe('detection must be a detection type such as person, or none');
 expect(await page.evaluate(()=>{document.createElement('eufy-events-card').setConfig({detection:'none'});return 'accepted';})).toBe('accepted');
});

test('another detection option shows the loaded day with its type, and other edits keep the chosen type',async({page})=>{
 await autoCard(page,{detection:'person'});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('35 recordings');
 await page.evaluate(()=>card.setConfig({detection:'pet'}));await expect(page.locator('.status')).toContainText('15 recordings');await expect(page.locator('.type')).toHaveValue('pet');await expect(page.locator('.event-type').first()).toHaveText('Pet');
 await page.locator('.event').first().click();await expect(page.locator('dialog')).toBeVisible();await page.getByRole('button',{name:'Close',exact:true}).click();
 await page.locator('.type').selectOption('none');await expect(page.locator('.status')).toContainText('60 recordings');
 await page.evaluate(()=>card.setConfig({detection:'pet',title:'Front door'}));await expect(page.locator('h2')).toHaveText('Front door');await expect(page.locator('.type')).toHaveValue('none');
});
test('camera and type chosen while the day loads apply when it arrives',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',async route=>{await new Promise(resolve=>setTimeout(resolve,800));await route.fulfill({json:{recordings:rows,complete:true}});});
 await autoCard(page,{detection:'person'});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');
 await page.locator('.type').selectOption('');await page.locator('.camera').selectOption('camera.garden');
 await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.type')).toHaveValue('');await expect(page.locator('.camera')).toHaveValue('camera.garden');await expect(page.locator('.preview img')).toHaveCount(12);
});

test('without auto_load nothing loads when the view opens or the page returns',async({page})=>{
 await page.waitForTimeout(300);await pageVisible(page,false);await pageVisible(page,true);await page.waitForTimeout(300);
 expect(await page.evaluate(()=>urls)).toEqual([]);await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');
 expect(await page.evaluate(()=>{try{document.createElement('eufy-events-card').setConfig({auto_load:'yes'});}catch(error){return error.message;}})).toBe('auto_load must be true or false');
});

test('auto_load shows the day without a tap once cameras are available, once per trigger',async({page})=>{
 await page.evaluate(()=>{const ha=card.ha;card.remove();window.card=document.createElement('eufy-events-card');card.setConfig({auto_load:true});card.hass={...ha,states:{}};document.body.append(card);window.fullHass=ha;});
 await page.waitForTimeout(300);expect(await lists(page)).toEqual([]);await expect(page.locator('.status')).toContainText('No camera with available recordings');
 await page.evaluate(()=>{card.hass=fullHass;});
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.event')).toHaveCount(12);await expect(page.locator('.preview img')).toHaveCount(12);
 const today=await page.evaluate(()=>card.shadowRoot.querySelector('.date').value);expect(await lists(page)).toEqual([today]);
 await page.evaluate(()=>{card.hass={...card.ha};});await page.waitForTimeout(300);expect(await lists(page)).toEqual([today]);
});

test('auto_load waits until the card is in view and loads again only when the page returns',async({page})=>{
 await page.evaluate(()=>{const spacer=document.createElement('div');spacer.style.height='3000px';document.body.prepend(spacer);});
 await autoCard(page);await page.waitForTimeout(300);expect(await lists(page)).toEqual([]);
 await page.locator('eufy-events-card').scrollIntoViewIfNeeded();
 await expect(page.locator('.status')).toContainText('105 recordings');expect((await lists(page)).length).toBe(1);
 await page.evaluate(()=>window.scrollTo(0,0));await expect.poll(()=>page.evaluate(()=>card.inView)).toBe(false);await page.locator('eufy-events-card').scrollIntoViewIfNeeded();await expect.poll(()=>page.evaluate(()=>card.inView)).toBe(true);await page.waitForTimeout(300);
 expect((await lists(page)).length).toBe(1);
 await pageVisible(page,false);await pageVisible(page,true);
 await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');
});

test('auto_load loads again when the dashboard attaches the card again, not while it is detached',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');expect((await lists(page)).length).toBe(1);
 await page.evaluate(()=>{window.parked=card;card.remove();card.hass={...card.ha};});await pageVisible(page,false);await pageVisible(page,true);await page.waitForTimeout(300);
 expect((await lists(page)).length).toBe(1);
 await page.evaluate(()=>document.body.append(parked));
 await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');
});

test('cameras that disappear clear the results, and only auto_load loads again when they return, once per trigger',async({page})=>{
 const outage=()=>page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:Object.fromEntries(Object.entries(card.ha.states).map(([id,s])=>[id,{state:'unavailable',attributes:{friendly_name:s.attributes.friendly_name}}]))};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await outage();await expect(page.locator('.event')).toHaveCount(0);await expect(page.locator('.pagination')).toBeHidden();await expect(page.locator('.status')).toContainText('No camera with available recordings');
 await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');await page.waitForTimeout(300);
 await expect(page.locator('.event')).toHaveCount(0);expect((await lists(page)).length).toBe(1);
 await autoCard(page);await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');
 await outage();await expect(page.locator('.event')).toHaveCount(0);await page.waitForTimeout(300);expect((await lists(page)).length).toBe(2);
 await page.evaluate(()=>{card.hass=fullHass;});await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(3);await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.event')).toHaveCount(12);
 await outage();await page.evaluate(()=>{card.hass=fullHass;});await page.waitForTimeout(1200);expect((await lists(page)).length).toBe(3);
 await pageVisible(page,false);await pageVisible(page,true);await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(4);
 await outage();await page.evaluate(()=>{card.hass=fullHass;});await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(5);
});

test('an outage while auto_load still waits for the card to come into view keeps the reload for a later outage',async({page})=>{
 await page.evaluate(()=>{const spacer=document.createElement('div');spacer.style.height='3000px';document.body.prepend(spacer);});
 await autoCard(page);await page.waitForTimeout(300);
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:{}};});await page.evaluate(()=>{card.hass=fullHass;});await page.waitForTimeout(300);expect(await lists(page)).toEqual([]);
 await page.locator('eufy-events-card').scrollIntoViewIfNeeded();await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(1);await expect(page.locator('.status')).toContainText('105 recordings');
 await page.evaluate(()=>{card.hass={...card.ha,states:{}};});await page.evaluate(()=>{card.hass=fullHass;});
 await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');
});

test('auto_load follows today until a date is chosen',async({page})=>{
 await page.evaluate(()=>{const Real=Date;window.now=new Real(2026,8,5,23,59).valueOf();window.Date=class extends Real{constructor(...args){super(...(args.length?args:[window.now]));}static now(){return window.now;}};});
 await autoCard(page);await expect.poll(()=>lists(page)).toEqual(['2026-09-05']);await expect(page.locator('.status')).toContainText('105 recordings');
 await page.evaluate(()=>{window.now=new Date(2026,8,6,8,0).valueOf();});await pageVisible(page,false);await pageVisible(page,true);
 await expect.poll(()=>lists(page)).toEqual(['2026-09-05','2026-09-06']);await expect(page.locator('.date')).toHaveValue('2026-09-06');await expect(page.locator('.month')).toHaveValue('2026-09');
 await expect(page.locator('.status')).toContainText('105 recordings');
 await page.locator('.date').fill('2026-09-01');await expect.poll(()=>lists(page).then(dates=>dates.at(-1))).toBe('2026-09-01');await expect(page.locator('.status')).toContainText('105 recordings');
 await page.evaluate(()=>{window.now=new Date(2026,8,7,8,0).valueOf();});await pageVisible(page,false);await pageVisible(page,true);
 await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(4);expect((await lists(page)).at(-1)).toBe('2026-09-01');await expect(page.locator('.date')).toHaveValue('2026-09-01');
});

test('tiles follow a camera that becomes unavailable or returns without a request, and a tap plays the tapped recording',async({page})=>{
 const id=i=>(i+1).toString(16).padStart(32,'0'),played=()=>page.evaluate(()=>urls.filter(u=>u.endsWith('/playback')||u.includes('/playback?')).map(u=>u.split('/').slice(-3,-1).join('/')));
 const garden=available=>page.evaluate(available=>{window.fullHass??=card.ha;card.hass={...fullHass,states:{...fullHass.states,'camera.garden':available?fullHass.states['camera.garden']:{state:'unavailable',attributes:{friendly_name:'Garden'}}}};},available);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const before=await page.evaluate(()=>urls.length);
 await garden(false);
 await expect(page.locator('.status')).toContainText('53 recordings');await expect(page.locator('.camera-name')).toHaveText(Array(12).fill('Front'));await expect(page.locator('.preview img')).toHaveCount(6);
 expect(await page.evaluate(()=>urls.length)).toBe(before);
 await page.locator('.event').nth(1).click();await expect.poll(played).toEqual([`camera.front/${id(2)}`]);await expect(page.locator('dialog')).toBeVisible();
 await garden(true);
 await expect(page.locator('dialog')).not.toBeVisible();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.camera-name').nth(1)).toHaveText('Garden');
 expect(await page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length)).toBe(12);
 await page.locator('.event').nth(1).click();await expect.poll(played).toEqual([`camera.front/${id(2)}`,`camera.garden/${id(1)}`]);
});

test('a camera that leaves resets its camera filter, and a tap plays the tapped recording',async({page})=>{
 const id=i=>(i+1).toString(16).padStart(32,'0');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.locator('.camera').selectOption('camera.garden');await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.camera-name').first()).toHaveText('Garden');await expect(page.locator('.preview img')).toHaveCount(12);await expect.poll(()=>page.evaluate(()=>card.active)).toBe(false);
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.camera')).toHaveValue('');await expect(page.locator('.status')).toContainText('53 recordings');await expect(page.locator('.camera-name')).toHaveText(Array(12).fill('Front'));
 await page.locator('.event').nth(1).click();await expect.poll(()=>page.evaluate(()=>urls.filter(u=>u.endsWith('/playback')||u.includes('/playback?')).map(u=>u.split('/').slice(-3,-1).join('/')))).toEqual([`camera.front/${id(2)}`]);
});

test('a camera that returns keeps loading previews, and one that leaves stops them and shows the remaining tiles',async({page})=>{
 await page.evaluate(()=>{window.aborts=0;window.held=[];const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((resolve,reject)=>{let settled=false;held.push(()=>{settled=true;resolve(original(path,init));});init.signal.addEventListener('abort',()=>{if(settled)return;aborts++;reject(new DOMException('Aborted','AbortError'));});}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held.length)).toBe(1);
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.side':{state:'idle',attributes:{viewer_card:true,friendly_name:'Side'}}}};});
 for(let n=1;n<=12;n++){await expect.poll(()=>page.evaluate(()=>held.length)).toBe(n);await page.evaluate(n=>held[n-1](),n);}
 await expect(page.locator('.preview img')).toHaveCount(12);expect(await page.evaluate(()=>aborts)).toBe(0);
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held.length)).toBe(13);
 await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.garden'];card.hass={...card.ha,states};});
 await expect.poll(()=>page.evaluate(()=>aborts)).toBe(1);await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 await expect(page.locator('.camera-name')).toHaveText(Array(12).fill('Front'));await expect(page.locator('.page-info')).toHaveText('2 / 5');
});

test('a camera that returns while previews load joins the tiles when the previews end',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.status')).toContainText('53 recordings');
 await page.evaluate(()=>{window.held=[];const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((resolve,reject)=>{held.push(()=>resolve(original(path,init)));init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);fullHass.fetchWithAuth=card.ha.fetchWithAuth;});
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held.length)).toBe(1);
 await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.page-info')).toHaveText('2 / 5');
 for(let n=1;n<=12;n++){await expect.poll(()=>page.evaluate(()=>held.length)).toBeGreaterThanOrEqual(n);await page.evaluate(n=>held[n-1](),n);}
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.page-info')).toHaveText('2 / 9');await expect(page.locator('.camera-name').nth(1)).toHaveText('Garden');
 expect(await page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length)).toBe(24);
});

test('a camera that returns during a preview load that is then aborted joins the tiles, and the abort keeps its status',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await page.evaluate(()=>{window.held=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);fullHass.fetchWithAuth=card.ha.fetchWithAuth;});
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held)).toBe(1);
 await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.page-info')).toHaveText('2 / 5');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.page-info')).toHaveText('2 / 9');await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.camera-name').nth(1)).toHaveText('Garden');
 expect(await page.evaluate(()=>held)).toBe(1);
});

test('a returned camera keeps its count when the calendar aborts the preview load',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await page.evaluate(()=>{window.held=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);fullHass.fetchWithAuth=card.ha.fetchWithAuth;});
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held)).toBe(1);
 await page.evaluate(()=>{card.hass=fullHass;});await page.locator('summary').click();
 await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.page-info')).toHaveText('2 / 9');
});

test('a camera that leaves while the next page waits to load shows the stop',async({page})=>{
 await page.evaluate(()=>{window.held=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>held)).toBe(1);
 await page.evaluate(()=>{card.shadowRoot.querySelector('.page-next').click();card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.camera-name')).toHaveText(Array(12).fill('Front'));
 await page.waitForTimeout(900);expect(await page.evaluate(()=>held)).toBe(1);
});

test('a preview shows no text while it loads, and the no-preview text only without a usable preview',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings:[0,1,2].map(i=>({id:(i+1).toString(16).padStart(32,'0'),entity_id:'camera.front',start:`2026-09-05T12:00:0${i}`,end:'2026-09-05T12:01:00',thumbnail:i!==0}))}}));
 await page.evaluate(()=>{window.release=null;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?(path.includes('2/thumbnail')?new Promise(resolve=>{window.release=()=>resolve(new Response('x',{headers:{'content-type':'text/plain'}}));}):original(path,init)):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>!!window.release)).toBe(true);
 await expect(page.locator('.preview')).toHaveText(['No preview available','','']);await expect(page.locator('.preview img')).toHaveCount(0);
 await page.evaluate(()=>release());
 await expect(page.locator('.preview').nth(1)).toHaveText('No preview available');await expect(page.locator('.preview').nth(2).locator('img')).toHaveCount(1);
});

test('a camera that leaves after the player closed shows the count, not a stop',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.locator('.event').first().click();await expect(page.locator('dialog')).toBeVisible();await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog')).not.toBeVisible();
 // Stands in for a play job that has not settled after the player closed, so active is still set.
 await page.evaluate(()=>{card.active=true;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.status')).toContainText('53 recordings');
});
