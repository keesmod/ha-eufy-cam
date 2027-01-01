import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
const source=await readFile(new URL('../custom_components/eufy_viewer/frontend/eufy-viewer-card.js',import.meta.url),'utf8');
// The card sends its own version, so the expected requests follow the manifest.
const cardVersion=JSON.parse(await readFile(new URL('../custom_components/eufy_viewer/manifest.json',import.meta.url),'utf8')).version;
const mp4=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15','-t','2','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
const jpeg=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=320x180','-frames:v','1','-f','image2pipe','pipe:1']);
// #353: 35 person, 15 pet (5 of them also person), 60 without a notification, one unknown type that the card drops. Those 60 are unclassified (#578).
const rows=Array.from({length:105},(_,i)=>({id:(i+1).toString(16).padStart(32,'0'),entity_id:i%2?'camera.garden':'camera.front',start:`2026-09-05T12:${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}`,end:'2026-09-05T12:03:00',thumbnail:true,detections:i===104?['alien']:[...(i%3===0?['person']:[]),...(i%7===1?['pet']:[])]}));
// #463: ticks exactly these cameras in the camera list, none for All cameras, and closes the list with Escape.
const chooseCameras=async(page,...cameras)=>{await page.locator('.camera').click();await page.locator('.cameras input[value=""]').check();for(const camera of cameras)await page.locator(`.cameras input[value="${camera}"]`).check();await page.keyboard.press('Escape');await expect(page.locator('.cameras')).toBeHidden();};
const chooseMonth = async (page, value) => {
 const year = page.locator('.year');
 if (await year.inputValue() !== value.slice(0, 4)) await year.selectOption(value.slice(0, 4));
 await page.locator('.month').selectOption(value);
};
// #387: Playwright routes do not serve a download from a link, so it ends cancelled. Its download event still names the URL. The integration names the file, see tests/test_playback.py.
let saved;
test.beforeEach(async({page})=>{
 saved=[];page.on('download',file=>saved.push(file.url()));
 await page.route('http://events-test.invalid/**',route=>{const url=new URL(route.request().url());if(url.pathname==='/api/eufy_viewer/events')return route.fulfill({json:url.searchParams.has('month')?{days:['2026-09-01','2026-09-05'],scope:'homebase'}:{recordings:rows,complete:true}});if(url.pathname.endsWith('/thumbnail'))return route.fulfill({contentType:'image/jpeg',body:jpeg});if(url.pathname.endsWith('/playback')){const id=url.pathname.split('/').at(-2);return route.fulfill({json:{path:'/api/eufy_viewer/playback/'+id,url:'/api/eufy_viewer/playback/'+id+'?authSig=test',download_url:'/api/eufy_viewer/playback/'+id+'/download?authSig=save',expires_in:300}});}if(url.pathname.startsWith('/api/eufy_viewer/playback/'))return route.request().method()==='DELETE'?route.fulfill({status:204}):route.fulfill({contentType:'video/mp4',headers:url.pathname.endsWith('/download')?{'Content-Disposition':'attachment'}:{},body:mp4});return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body style="margin:0;max-width:900px"></body></html>'});});
 await page.goto('http://events-test.invalid');await page.addScriptTag({content:source,type:'module'});
 await page.evaluate(async()=>{await customElements.whenDefined('eufy-events-card');window.urls=[];window.released=[];const create=URL.createObjectURL;URL.createObjectURL=blob=>{if(blob.type==='video/mp4')throw new Error('Video blobs unsupported');return create(blob);};window.card=document.createElement('eufy-events-card');card.setConfig({});document.body.append(card);card.hass={language:'en',connection:new EventTarget(),states:{'camera.front':{state:'idle',attributes:{viewer_card:true,friendly_name:'Front'}},'camera.garden':{state:'idle',attributes:{viewer_card:true,friendly_name:'Garden'}}},fetchWithAuth:(path,init)=>{urls.push(path);if(init?.method==='DELETE')released.push(path);return fetch(path,init);}};});
});
test('105 events, camera filter, bounded previews, marked calendar and adjacent real playback',async({page})=>{
 expect(await page.evaluate(()=>urls)).toEqual([]);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.event')).toHaveCount(12);await expect(page.locator('.preview img')).toHaveCount(12);expect(await page.locator('.preview').first().evaluate(e=>Math.abs(e.getBoundingClientRect().width/e.getBoundingClientRect().height-16/9))).toBeLessThan(.03);
 expect((await page.evaluate(()=>urls)).filter(u=>u.includes('thumbnail')).length).toBe(12);
 await chooseCameras(page,'camera.garden');await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.camera-name').first()).toHaveText('Garden');
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('2 / 5');
 await page.locator('summary').click();await chooseMonth(page,'2026-09');await expect(page.locator('.marked')).toHaveCount(2);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 const title=await page.locator('.player-title').textContent();await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).not.toHaveText(title);await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.getByRole('button',{name:'Close',exact:true}).click();expect(await page.locator('video').getAttribute('src')).toBeNull();await expect.poll(()=>page.evaluate(()=>released.length)).toBe(2);expect((await page.evaluate(()=>urls)).some(u=>u.includes('/live')||u.includes('/snapshot'))).toBe(false);
});
test('leaving cancels a thumbnail and no hidden requests or media can resume',async({page})=>{
 await page.evaluate(()=>{window.aborts=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{window.pending=true;init.signal.addEventListener('abort',()=>{aborts++;reject(new DOMException('Aborted','AbortError'));});}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.pending)).toBe(true);await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await expect.poll(()=>page.evaluate(()=>aborts)).toBe(1);await expect(page.locator('dialog:not(.confirm)')).not.toBeVisible();
 const count=await page.evaluate(()=>urls.length);await page.waitForTimeout(900);expect(await page.evaluate(()=>urls.length)).toBe(count);
});
test('incomplete history is not displayed as a successful empty day',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({status:503,json:{error:'history_incomplete'}}));await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('complete day could not be confirmed');await expect(page.locator('.event')).toHaveCount(0);
});
test('mobile layout stays within the screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 // #463: the camera button fills its column, as the camera select did.
 expect(await page.locator('.camera').evaluate(b=>Math.abs(b.getBoundingClientRect().width-b.parentElement.getBoundingClientRect().width))).toBeLessThan(1);
 // #358: the day arrows sit on one row with the date input, within the screen. #359: also with auto_load, which hides Show recordings.
 for(const config of [{},{auto_load:true}]){
  if(config.auto_load){await autoCard(page,config);await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.show')).toBeHidden();}
  const [prev,date,next]=await Promise.all(['.day-prev','.date','.day-next'].map(selector=>page.locator(selector).boundingBox()));
  expect(prev.x+prev.width).toBeLessThanOrEqual(date.x);expect(date.x+date.width).toBeLessThanOrEqual(next.x);expect(next.x+next.width).toBeLessThanOrEqual(390);
  expect(Math.abs(prev.y+prev.height-date.y-date.height)).toBeLessThan(2);expect(Math.abs(next.y-prev.y)).toBeLessThan(2);expect(prev.width).toBeGreaterThanOrEqual(42);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 }
});
test('the camera, type and date fields share one height',async({page})=>{
 // #370: WebKit ignores the height and padding of a native select, so a select without appearance:none is shorter than the date there. CI runs Chromium, so the rule itself is checked as well.
 const fields=()=>Promise.all(['.camera','.type','.date'].map(selector=>page.locator(selector).evaluate(e=>{const s=getComputedStyle(e);return {height:e.getBoundingClientRect().height,appearance:s.appearance,arrow:s.backgroundImage};})));
 for(const width of [1280,390]){
  await page.setViewportSize({width,height:844});
  const [camera,type,date]=await fields();
  for(const select of [camera,type]){expect(select.height).toBe(date.height);expect(select.appearance).toBe('none');expect(select.arrow).toContain('gradient');}
 }
 // Right to left, the arrow and its room move to the left.
 await page.evaluate(()=>{card.dir='rtl';});
 for(const select of await page.locator('.camera, .type').evaluateAll(list=>list.map(e=>{const s=getComputedStyle(e);return [s.paddingLeft,s.paddingRight,s.backgroundPositionX];})))expect(select).toEqual(['30px','8px','12px, 17px']);
 await page.evaluate(()=>{card.dir='';});
 // Forced colors keep the same padding on both sides in both directions. WebKit reports 0px there.
 await page.emulateMedia({forcedColors:'active'});
 // #463: forced colors drop the drawn arrow of the camera and type buttons, so they show a text arrow.
 for(const select of (await fields()).slice(0,2))expect(select.arrow).toBe('none');
 for(const arrow of await page.locator('.camera, .type').evaluateAll(list=>list.map(e=>getComputedStyle(e,'::after').content)))expect(arrow).toBe('"▾"');
 for(const dir of ['','rtl']){await page.evaluate(dir=>{card.dir=dir;},dir);for(const [left,right] of await page.locator('.camera, .type').evaluateAll(list=>list.map(e=>[getComputedStyle(e).paddingLeft,getComputedStyle(e).paddingRight])))expect(left).toBe(right);}
 // An engine without :dir(), such as Safari before 16.4, drops those rules. Right to left it keeps the arrow and its room together on the right.
 await page.emulateMedia({forcedColors:'none'});
 await page.evaluate(()=>{card.dir='rtl';const strip=list=>{for(let i=list.cssRules.length-1;i>=0;i--){const rule=list.cssRules[i];if(rule.selectorText?.includes(':dir('))list.deleteRule(i);else if(rule.cssRules)strip(rule);}};strip(card.shadowRoot.querySelector('style').sheet);});
 for(const select of await page.locator('.camera, .type').evaluateAll(list=>list.map(e=>{const s=getComputedStyle(e);return [s.paddingLeft,s.paddingRight,s.backgroundPositionX];})))expect(select).toEqual(['8px','30px','calc(100% - 17px), calc(100% - 12px)']);
});
test('Download diagnostics under the list takes no room until a day fails, follows the camera filter and goes with the cameras',async({page})=>{
 const download=page.locator('.list-diagnostics .diagnostic-download');
 const gap=()=>page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s);return q('.tiles').getBoundingClientRect().top-q('.status').getBoundingClientRect().bottom;});
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true},callWS:async message=>{window.asked=message.entity_id;throw new Error('denied');}};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 // Without the button, the status keeps its usual distance to the tiles.
 await expect(download).toBeHidden();expect(await gap()).toBeCloseTo(16,0);
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({status:503,json:{error:'history_incomplete'}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('could not be confirmed');
 await expect(download).toBeVisible();
 // It reports the entry of the first camera, or of the camera in the filter.
 await download.click();await expect.poll(()=>page.evaluate(()=>window.asked)).toBe('camera.front');
 await chooseCameras(page,'camera.garden');await download.click();await expect.poll(()=>page.evaluate(()=>window.asked)).toBe('camera.garden');
 await outage(page);await expect(download).toBeHidden();
});
test('a download that fails after the list loads again leaves no message',async({page})=>{
 const download=page.locator('.list-diagnostics .diagnostic-download'),message=page.locator('.list-diagnostics .diagnostic-status');
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true},callWS:()=>new Promise((_resolve,reject)=>{window.fail=()=>reject(new Error('denied'));})};});
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({status:503,json:{error:'history_incomplete'}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(download).toBeVisible();
 await download.click();await expect.poll(()=>page.evaluate(()=>typeof window.fail)).toBe('function');
 await page.unroute('**/api/eufy_viewer/events?**');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.evaluate(()=>fail());await page.waitForTimeout(200);
 await expect(message).toHaveText('');await expect(download).toBeHidden();
 // Without a reload in between, the failure still explains itself.
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({status:503,json:{error:'history_incomplete'}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(download).toBeVisible();
 await download.click();await page.evaluate(()=>fail());await expect(message).toContainText('Download failed.');
 // A reload that fails again shows the button again, so a download that fails after it still explains itself.
 await page.evaluate(()=>{window.fail=undefined;});await download.click();await expect.poll(()=>page.evaluate(()=>typeof window.fail)).toBe('function');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('could not be confirmed');await expect(download).toBeVisible();
 await page.evaluate(()=>fail());await expect(message).toContainText('Download failed.');
});
test('the player offers Download diagnostics after a failure and clears it for the next recording',async({page})=>{
 const download=page.locator('dialog .diagnostic-download'),message=page.locator('dialog .diagnostic-status');
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true},callWS:async()=>{throw new Error('denied');}};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.route('**/api/eufy_viewer/playback/*?authSig=*',route=>route.fulfill({status:404}));
 await page.locator('.event').first().click();await expect(page.locator('.player-status')).toContainText('Load the date again');
 await expect(download).toBeVisible();await download.click();await expect(message).toContainText('Download failed.');
 await page.unroute('**/api/eufy_viewer/playback/*?authSig=*');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await expect(download).toBeHidden();await expect(message).toHaveText('');
});
// #387: Download saves the file the player prepared, under the camera and the HomeBase time.
test('Download saves the playing recording without a new preparation, and the preparation sends the HomeBase time for its name',async({page})=>{
 const download=page.getByRole('button',{name:'Download',exact:true});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await expect(download).toBeHidden();
 await page.locator('.event').first().click();await expect(download).toBeVisible();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await expect(download).toBeEnabled();await expect(download).toHaveAttribute('title','Save this recording as an MP4 file');
 const record=await page.evaluate(()=>card.filtered()[card.selected]);
 const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
 expect(await page.evaluate(()=>urls.filter(path=>path.includes('/playback?')))).toEqual([`/api/eufy_viewer/recordings/${record.entity_id}/${record.id}/playback?format=auto&hevc_supported=false&card_version=${cardVersion}&start=${encodeURIComponent(record.start)}`]);
 expect(new URL(file.url()).pathname).toBe(`/api/eufy_viewer/playback/${record.id}/download`);
 expect(saved).toEqual([file.url()]);
 // The player stays open and playing, and nothing was prepared again.
 expect(page.url()).toBe('http://events-test.invalid/');await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 expect(await page.locator('video').evaluate(v=>v.paused)).toBe(false);await expect(page.locator('.player-status')).toHaveText('');
 expect(await page.evaluate(()=>urls.filter(path=>path.includes('/playback?')).length)).toBe(1);
 expect(await page.evaluate(()=>released.length)).toBe(0);
});
test('Download waits for a prepared recording, ends with a failure and refuses an expired link without a request',async({page})=>{
 const download=page.getByRole('button',{name:'Download',exact:true}),status=page.locator('.player-status');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 let prepare;await page.route('**/playback?*',route=>{prepare=route;});
 await page.locator('.event').first().click();await expect(status).toHaveText('Preparing recording…');await expect(download).toBeDisabled();
 await expect.poll(()=>Boolean(prepare)).toBe(true);await expect(download).toBeDisabled();await prepare.fallback();await page.unroute('**/playback?*');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);await expect(download).toBeEnabled();
 // Five seconds before the integration releases the file, the link counts as expired.
 await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+295001;});
 await download.click();await expect(status).toHaveText('The download link expired. Open the recording again to download it.');
 await page.waitForTimeout(200);expect(saved).toEqual([]);
 // The next recording brings its own link.
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(status).toHaveText('Preparing recording…');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);await expect(status).toHaveText('');
 const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
 expect(new URL(file.url()).pathname).toBe(`/api/eufy_viewer/playback/${await page.evaluate(()=>card.filtered()[card.selected].id)}/download`);expect(saved).toHaveLength(1);
 await page.route('**/api/eufy_viewer/playback/*?authSig=*',route=>route.fulfill({status:404}));
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(status).toContainText('Load the date again');
 await expect(download).toBeDisabled();
});
for(const [name,value] of [['without a link',{}],['with a link to another file',{download_url:'/api/eufy_viewer/playback/'+'b'.repeat(32)+'/download?authSig=save',expires_in:300}],['with another query',{download_url:'PATH/download?authSig=save&x=1',expires_in:300}],['without a lifetime',{download_url:'PATH/download?authSig=save'}]]) test(`a prepared recording ${name} plays without Download`,async({page})=>{
 await page.route('**/playback?*',route=>{const id=new URL(route.request().url()).pathname.split('/').at(-2),path='/api/eufy_viewer/playback/'+id;return route.fulfill({json:{path,url:path+'?authSig=test',...Object.fromEntries(Object.entries(value).map(([k,v])=>[k,typeof v==='string'?v.replace('PATH',path):v]))}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await expect(page.locator('.player-status')).toHaveText('');await expect(page.getByRole('button',{name:'Download',exact:true})).toBeDisabled();
});
test('a late codec recovery turns Download off until the H.264 recording plays, and a focused Download hands the focus to the player status',async({page})=>{
 const download=page.getByRole('button',{name:'Download',exact:true});
 await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 let prepare;await page.route('**/playback?*',route=>{prepare=route;});
 await download.focus();
 await page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;});
 await expect(page.locator('.player-status')).toHaveText('Preparing recording…');await expect(download).toBeDisabled();
 expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('player-status');
 await expect.poll(()=>Boolean(prepare)).toBe(true);await prepare.fallback();await page.unroute('**/playback?*');
 await expect(page.locator('.player-status')).toHaveText('');await expect(download).toBeEnabled();
 const record=await page.evaluate(()=>card.filtered()[card.selected]);
 expect(await page.evaluate(()=>urls.filter(path=>path.includes('/playback?')))).toEqual([
  `/api/eufy_viewer/recordings/${record.entity_id}/${record.id}/playback?format=auto&hevc_supported=true&card_version=${cardVersion}&start=${encodeURIComponent(record.start)}`,
  `/api/eufy_viewer/recordings/${record.entity_id}/${record.id}/playback?card_version=${cardVersion}&start=${encodeURIComponent(record.start)}`]);
});
test('a late playback failure writes its message before a focused Download hands the focus to the player status',async({page})=>{
 const download=page.getByRole('button',{name:'Download',exact:true});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await page.evaluate(()=>{const status=card.shadowRoot.querySelector('.player-status');status.addEventListener('focus',()=>{window.handoff=status.textContent;});});
 await download.focus();
 await page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:2}});v.dispatchEvent(new Event('error'));delete v.error;});
 await expect(download).toBeDisabled();await expect(page.locator('.player-status')).toContainText('Load the date again');
 expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('player-status');
 expect(await page.evaluate(()=>window.handoff)).toContain('Load the date again');
});
test('Next or Previous that turns off at the end of the list hands the focus to the player status, and another Enter does nothing',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 const focused=()=>page.evaluate(()=>card.shadowRoot.activeElement?.className);
 await page.evaluate(()=>card.play(card.filtered().length-2));await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 await page.evaluate(()=>{const status=card.shadowRoot.querySelector('.player-status');status.textContent='old error';status.addEventListener('focus',()=>{window.handoff=status.textContent;});});
 await page.getByRole('button',{name:'Next recording',exact:true}).focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Next recording',exact:true})).toBeDisabled();expect(await focused()).toBe('player-status');
 // The status has the new state when the focus lands on it.
 expect(await page.evaluate(()=>window.handoff)).toBe('Preparing recording…');
 await page.keyboard.press('Enter');expect(await page.evaluate(()=>card.selected)).toBe(await page.evaluate(()=>card.filtered().length-1));
 await page.evaluate(()=>card.play(1));
 await page.getByRole('button',{name:'Previous recording',exact:true}).focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Previous recording',exact:true})).toBeDisabled();expect(await focused()).toBe('player-status');
 await page.keyboard.press('Enter');expect(await page.evaluate(()=>card.selected)).toBe(0);
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
});
test('Download has a Dutch name and title',async({page})=>{
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await page.getByRole('button',{name:'Opnames tonen',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.locator('.event').first().click();const download=page.getByRole('button',{name:'Downloaden',exact:true});
 await expect(download).toBeEnabled();await expect(download).toHaveAttribute('title','Deze opname als MP4-bestand opslaan');
 await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+300000;});
 await download.click();await expect(page.locator('.player-status')).toHaveText('De downloadlink is verlopen. Open de opname opnieuw om hem te downloaden.');
});
test('the player keeps playing while the page scrolls the card out of view, and a hidden card stops it',async({page})=>{
 await page.evaluate(()=>{const spacer=document.createElement('div');spacer.style.height='4000px';document.body.append(spacer);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await page.evaluate(()=>{card.style.display='block';card.style.marginTop='3000px';});
 await expect.poll(()=>page.evaluate(()=>card.inView)).toBe(false);await page.waitForTimeout(300);
 await expect(page.locator('dialog:not(.confirm)')).toBeVisible();expect(await page.locator('video').evaluate(v=>v.paused)).toBe(false);
 expect(await page.evaluate(()=>released.length)).toBe(0);
 await page.evaluate(()=>{card.style.display='none';});
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
 expect(await page.locator('video').getAttribute('src')).toBeNull();
});
test('a long camera name shortens the camera filter within the card instead of covering the type filter',async({page})=>{
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.front':{state:'idle',attributes:{viewer_card:true,friendly_name:'Front door camera above the garage entrance'}}}};});
 const fullDate=await page.locator('.date').boundingBox();
 for(const [width,cardWidth] of [[390,0],[390,180],[1280,240]]){
  await page.setViewportSize({width,height:844});await page.evaluate(cardWidth=>{card.style.width=cardWidth?cardWidth+'px':'';},cardWidth);
  // #463: the camera filter names a ticked camera, and a long name ends in an ellipsis.
  await chooseCameras(page,'camera.front');await expect(page.locator('.camera')).toHaveText('Front door camera above the garage entrance');
  const layout=await page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s),c=q('ha-card'),r=c.getBoundingClientRect(),s=getComputedStyle(c),camera=q('.camera').getBoundingClientRect(),type=q('.type').getBoundingClientRect();return {overflow:c.scrollWidth>c.clientWidth,right:r.right-parseFloat(s.paddingRight),camera:camera.right,overlap:camera.left<type.right&&type.left<camera.right&&camera.top<type.bottom&&type.top<camera.bottom};});
  expect(layout.overflow).toBe(false);expect(layout.overlap).toBe(false);expect(layout.camera).toBeLessThanOrEqual(layout.right+.5);
  expect(Math.abs((await page.locator('.date').boundingBox()).width-fullDate.width)).toBeLessThan(1);
  expect(await page.locator('.camera .choice-value').evaluate(e=>e.scrollWidth>e.clientWidth)).toBe(true);
  await chooseCameras(page);
 }
});
test('a card at its six-column minimum wraps the day arrows within the card',async({page})=>{
 // #358: a sections view can make the card six columns wide, about 180 px on a 390 px phone and 200 to 240 px on a desktop. The arrows wrap instead of leaving the card.
 const fullDate=await page.locator('.date').boundingBox();
 const before=(a,b)=>a.y+a.height<=b.y+1||(Math.abs(a.y+a.height-b.y-b.height)<2&&a.x+a.width<=b.x);
 for(const [width,cardWidth] of [[390,180],[1280,200],[1280,240]]){
  await page.setViewportSize({width,height:844});await page.evaluate(cardWidth=>{card.style.width=cardWidth+'px';},cardWidth);
  const content=await page.locator('ha-card').evaluate(c=>{const r=c.getBoundingClientRect(),s=getComputedStyle(c);return {left:r.left+parseFloat(s.paddingLeft),right:r.right-parseFloat(s.paddingRight),overflow:c.scrollWidth>c.clientWidth};});
  expect(content.overflow).toBe(false);
  for(const selector of ['.camera','.type','.day-prev','.date','.day-next','.day-today','.show']){const box=await page.locator(selector).boundingBox();expect(box.x).toBeGreaterThanOrEqual(content.left-.5);expect(box.x+box.width).toBeLessThanOrEqual(content.right+.5);}
  // The date keeps its full width and the arrows keep their size and the reading order.
  const [prev,date,next]=await Promise.all(['.day-prev','.date','.day-next'].map(selector=>page.locator(selector).boundingBox()));
  expect(Math.abs(date.width-fullDate.width)).toBeLessThan(1);expect(prev.width).toBeGreaterThanOrEqual(42);expect(next.width).toBeGreaterThanOrEqual(42);
  expect(before(prev,date)).toBe(true);expect(before(date,next)).toBe(true);
  await prevDay(page).click({trial:true});await page.locator('.date').click({trial:true});await show(page).click({trial:true});
 }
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
 await expect(page.getByRole('button',{name:'Previous day',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Next day',exact:true})).toBeDisabled();
 await expect(page.locator('.status')).toContainText('No camera with available recordings');
 await page.evaluate(()=>{card.load();card.loadCalendar();card.step(-1);});await page.waitForTimeout(900);
 expect(await page.evaluate(()=>urls)).toEqual([]);
});


async function rangedPlayback(page) {
  await page.route('**/api/eufy_viewer/playback/*?authSig=*', route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2])+1,mp4.length) : mp4.length;
    return route.fulfill({status:range?206:200,contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end-1}/${mp4.length}`}:{})},body:mp4.subarray(start,end)});
  });
}

test('playback mode persists and shows actual processing while retaining position', async ({page}, testInfo) => {
  await rangedPlayback(page);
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
  await expect(page.locator('dialog:not(.confirm)')).toContainText('Select H.264');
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
// Every camera becomes unavailable, as while the bridge restarts. fullHass brings them back.
const outage=page=>page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:Object.fromEntries(Object.entries(card.ha.states).map(([id,s])=>[id,{state:'unavailable',attributes:{friendly_name:s.attributes.friendly_name}}]))};});

// #353: detection types from recorded Eufy notifications.
const typeOptions=page=>page.locator('.types label').evaluateAll(labels=>labels.map(l=>[l.querySelector('input').value,l.textContent]));
// #463: ticks exactly these types in the type list, none for All types, and closes the list with Escape.
const chooseTypes=async(page,...types)=>{await page.locator('.type').click();await page.locator('.types input[value=""]').check();for(const type of types)await page.locator(`.types input[value="${type}"]`).check();await page.keyboard.press('Escape');await expect(page.locator('.types')).toBeHidden();};
test('detection types label the tiles and filter the list together with the camera',async({page})=>{
 await expect(page.locator('.type')).toHaveText('All types');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['unclassified','Unclassified']]);
 await expect(page.locator('.event').nth(0).locator('.event-type')).toHaveText('Person');await expect(page.locator('.event').nth(1).locator('.event-type')).toHaveText('Pet');await expect(page.locator('.event').nth(2).locator('.event-type')).toHaveText('Unclassified');
 await chooseTypes(page,'person');await expect(page.locator('.status')).toContainText('35 recordings');await expect(page.locator('.event-type').first()).toHaveText('Person');
 await chooseTypes(page,'pet');await expect(page.locator('.status')).toContainText('15 recordings');await expect(page.locator('.event-type').filter({hasText:'Person · Pet'})).toHaveCount(4);
 await chooseTypes(page,'unclassified');await expect(page.locator('.status')).toContainText('60 recordings');await expect(page.locator('.event-type')).toHaveText(Array(12).fill('Unclassified'));
 await chooseTypes(page,'person');await chooseCameras(page,'camera.garden');await expect(page.locator('.status')).toContainText('17 recordings');
 await page.locator('.event').first().click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:03 · Person');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:09 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // A camera without recordings of the chosen type says so, and the choice stays for the next day.
 await chooseCameras(page,'camera.front');await chooseTypes(page,'unclassified');await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 expect(await typeOptions(page)).toEqual([['','Alle typen'],['person','Persoon'],['pet','Huisdier'],['unclassified','Type onbekend']]);await expect(page.locator('.type')).toHaveText('Type onbekend');
 await page.locator('.date').fill('2026-09-06');await page.locator('.date').dispatchEvent('change');await expect(page.locator('.status')).toContainText('30 opnames');await expect(page.locator('.type')).toHaveText('Type onbekend');
});
test('Linked event is a recording type with or without a matching notification (#583)',async({page})=>{
 await haIcon(page);
 const recordings=[
  {...rows[0],detections:[],track_next_id:rows[1].id},
  {...rows[1],detections:['person']},
  {...rows[2],detections:['linked']},
  {...rows[3],detections:['person','linked']},
 ];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings,complete:true}}));
 await autoCard(page,{auto_load:true,detection:'linked'});
 await expect(page.locator('.type')).toHaveAccessibleName('Type Linked event');
 await expect(page.locator('.event-type')).toHaveText(['Linked event','Person · Linked event']);
 await expect(page.locator('.event').first()).toHaveAccessibleName(/Linked event$/);
 expect((await kindIcons(page))[0]).toEqual([['mdi:link-variant','rgb(110, 65, 171)','true']]);
 await chooseTypes(page,'person');
 await expect(page.locator('.event-type')).toHaveText(['Person','Person · Linked event']);
 // A cross-camera tracking reference alone says nothing about an automation.
 await chooseTypes(page,'unclassified');
 await expect(page.locator('.event-type')).toHaveText(['Unclassified']);
 await page.setViewportSize({width:320,height:800});
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await chooseTypes(page,'linked');
 await expect(page.locator('.type')).toHaveAccessibleName('Type Gekoppelde gebeurtenis');
 await expect(page.locator('.event-type')).toHaveText(['Gekoppelde gebeurtenis','Persoon · Gekoppelde gebeurtenis']);
 expect(await page.locator('.event-type').evaluateAll(lines=>lines.every(line=>line.scrollWidth<=line.clientWidth+1))).toBe(true);
 await page.locator('.event').last().click();
 await expect(page.locator('.player-title')).toHaveText(/Persoon · Gekoppelde gebeurtenis$/);
});
// #372: the names of people Eufy recognized, from the same notifications.
test('a recognized person shows the names on the tile and in the player title',async({page})=>{
 const named=[
  {...rows[0],detections:['person','pet'],persons:['Peter','Anna']},
  {...rows[1],detections:['person'],persons:['Zoë']},
  // Names only label a person type. Invalid names and a value that is not a list are left out. The length counts characters, as the integration does.
  {...rows[2],detections:['pet'],persons:['Peter']},
  {...rows[3],detections:['person'],persons:['','x'.repeat(129),'Bo\nb','Bo\u007fb',7,null,'😀'.repeat(128)]},
  {...rows[4],detections:['person'],persons:'Peter'},
  {...rows[5],detections:['stranger'],persons:['Peter']},
  {...rows[6],detections:['person']},
 ];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:named,complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('7 recordings');
 expect(await page.evaluate(()=>card.records.map(r=>r.persons))).toEqual([['Peter','Anna'],['Zoë'],[],['😀'.repeat(128)],[],[],[]]);
 const tiles=page.locator('.event-type');
 await expect(tiles).toHaveText(['Person: Peter, Anna · Pet','Person: Zoë','Pet','Person: '+'😀'.repeat(128),'Person','Unknown person','Person']);
 await page.locator('.event').first().click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:00 · Person: Peter, Anna · Pet');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // The type filter offers types, not names. Dutch names the type before the name.
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['stranger','Unknown person'],['pet','Pet']]);
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});await chooseTypes(page,'person');
 await expect(tiles).toHaveText(['Persoon: Peter, Anna · Huisdier','Persoon: Zoë','Persoon: '+'😀'.repeat(128),'Persoon','Persoon']);
});
// #400: a doorbell press shows a bell on its preview, also once the preview image has loaded.
test('a doorbell press shows a bell on its preview and filters as Doorbell pressed',async({page})=>{
 const rung=[{...rows[0],detections:['person','ring']},{...rows[1],detections:['ring']},{...rows[2],detections:['person']},{...rows[3],detections:[],thumbnail:false},{...rows[4],detections:['ring'],thumbnail:false}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:rung,complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('5 recordings');
 await expect(page.locator('.preview img')).toHaveCount(3);
 const tiles=page.locator('.event');
 expect(await tiles.evaluateAll(list=>list.map(tile=>tile.querySelector('.ring-badge')!==null))).toEqual([true,true,false,false,true]);
 await expect(tiles.nth(0).locator('.event-type')).toHaveText('Person · Doorbell pressed');await expect(tiles.nth(1).locator('.event-type')).toHaveText('Doorbell pressed');
 const badge=tiles.nth(1).locator('.ring-badge');await expect(badge).toHaveAttribute('aria-hidden','true');await expect(badge).toBeVisible();
 // The bell lies on the preview, in its top start corner, and leaves the tile's name to its text.
 const [box,preview]=await Promise.all([badge.boundingBox(),tiles.nth(1).locator('.preview').boundingBox()]);
 expect(box.x-preview.x).toBeCloseTo(8,0);expect(box.y-preview.y).toBeCloseTo(8,0);expect(box.y+box.height).toBeLessThan(preview.y+preview.height);
 await expect(tiles.nth(1)).toHaveAccessibleName(/Doorbell pressed$/);
 // Nothing covers the bell, also not the loaded image. Hit testing skips it, so it takes part for this check only.
 expect(await badge.evaluate(b=>{b.style.pointerEvents='auto';const r=b.getBoundingClientRect(),hit=b.getRootNode().elementFromPoint(r.x+r.width/2,r.y+r.height/2);b.style.pointerEvents='';return hit?.closest('.ring-badge')===b;})).toBe(true);
 // On a narrow phone the text of a missing preview keeps clear of the bell, and a right-to-left page puts the bell in the top right corner.
 const clear=()=>tiles.nth(4).evaluate(t=>{const preview=t.querySelector('.preview'),b=t.querySelector('.ring-badge').getBoundingClientRect(),p=preview.getBoundingClientRect(),style=getComputedStyle(preview),start=p.left+parseFloat(style.paddingLeft)-.5,end=p.right-parseFloat(style.paddingRight)+.5,range=document.createRange();range.selectNodeContents(preview);return [...range.getClientRects()].every(r=>(r.left>=b.right||r.right<=b.left||r.top>=b.bottom||r.bottom<=b.top)&&r.left>=start&&r.right<=end);});
 await page.setViewportSize({width:320,height:800});await page.evaluate(()=>card.style.width='260px');expect(await clear()).toBe(true);
 await page.evaluate(()=>card.setAttribute('dir','rtl'));expect(await clear()).toBe(true);
 // The longer Dutch text breaks within the room beside the bell instead of being cut off.
 await page.evaluate(()=>{card.removeAttribute('dir');card.ha.language='nl';card.hass={...card.ha};});await page.getByRole('button',{name:'Opnames tonen',exact:true}).click();await expect(tiles.nth(4).locator('.preview')).toHaveText('Geen voorbeeldbeeld');expect(await clear()).toBe(true);
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};card.setAttribute('dir','rtl');});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(tiles.nth(4).locator('.preview')).toHaveText('No preview available');
 const [rtlBox,rtlPreview]=await Promise.all([badge.boundingBox(),tiles.nth(1).locator('.preview').boundingBox()]);expect(rtlPreview.x+rtlPreview.width-rtlBox.x-rtlBox.width).toBeCloseTo(6,0);
 await page.evaluate(()=>{card.removeAttribute('dir');card.style.width='';});await page.setViewportSize({width:1280,height:720});
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['ring','Doorbell pressed'],['unclassified','Unclassified']]);
 await chooseTypes(page,'ring');await expect(page.locator('.status')).toContainText('3 recordings');await expect(page.locator('.ring-badge')).toHaveCount(3);
 await chooseTypes(page,'person');await expect(page.locator('.ring-badge')).toHaveCount(1);
});
// #502: a stand-in for Home Assistant's ha-icon, whose ha-svg-icon fills the icon with --icon-primary-color or the text colour.
const haIcon=page=>page.evaluate(()=>{if(!customElements.get('ha-icon'))customElements.define('ha-icon',class extends HTMLElement{connectedCallback(){if(!this.shadowRoot)this.attachShadow({mode:'open'}).innerHTML='<style>:host{fill:currentcolor}svg{display:block;width:var(--mdc-icon-size,24px);height:var(--mdc-icon-size,24px);fill:var(--icon-primary-color,currentcolor)}</style><svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>';}});});
// #502: per tile, each detection type's icon name, the fill of its SVG and aria-hidden, or null for a type without an icon.
const kindIcons=page=>page.locator('.event').evaluateAll(list=>list.map(tile=>[...tile.querySelectorAll('.kind')].map(kind=>{const icon=kind.querySelector('ha-icon');return icon?[icon.getAttribute('icon'),getComputedStyle(icon.shadowRoot.querySelector('svg')).fill,icon.getAttribute('aria-hidden')]:null;})));
// #502: per tile, the lines of its type line as they show on the page, with each icon as ▣. A line ends where the next one starts below it.
const typeLines=page=>page.locator('.event-type').evaluateAll(list=>list.map(line=>{
 const rows=[],add=(rect,text)=>{const middle=rect.top+rect.height/2,row=rows.find(r=>Math.abs(r.middle-middle)<5);if(row)row.text+=text;else rows.push({middle,text});};
 const walk=node=>{for(const child of node.childNodes){if(child.nodeType===Node.TEXT_NODE){for(let i=0;i<child.length;i++){const range=document.createRange();range.setStart(child,i);range.setEnd(child,i+1);const rect=range.getClientRects()[0];if(rect)add(rect,child.data[i]);}}else if(child.localName==='ha-icon')add(child.getBoundingClientRect(),'▣');else walk(child);}};
 walk(line);return rows.sort((a,b)=>a.middle-b.middle).map(r=>r.text.replace(/\s+/g,' ').trim());}));
test('each detection type starts with its icon in its colour, and the text stays the same (#502)',async({page})=>{
 await haIcon(page);
 const kinds=[{...rows[0],detections:['person','pet'],persons:['Peter']},{...rows[1],detections:['ring']},{...rows[2],detections:['motion']},{...rows[3],detections:['vehicle','package_delivered']}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:kinds,complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('4 recordings');
 await expect(page.locator('.event-type')).toHaveText(['Person: Peter · Pet','Doorbell pressed','Motion','Vehicle · Package delivered']);
 // Peter is a person Eufy recognized, so his type takes the icon and colour of known_person.
 expect(await kindIcons(page)).toEqual([[['mdi:account-check','rgb(76, 175, 80)','true'],['mdi:paw','rgb(255, 152, 0)','true']],[['mdi:bell-ring','rgb(0, 188, 212)','true']],[['mdi:motion-sensor','rgb(96, 125, 139)','true']],[['mdi:car','rgb(33, 150, 243)','true'],['mdi:package-down','rgb(76, 175, 80)','true']]]);
 // Each icon comes before its text and leaves the tile's name to the text. The bell of a doorbell press stays on its preview.
 expect((await typeLines(page)).map(lines=>lines.join(' '))).toEqual(['▣Person: Peter · ▣Pet','▣Doorbell pressed','▣Motion','▣Vehicle · ▣Package delivered']);
 // A no-break space keeps the separator with the type before it. Screen readers read it as a space.
 await expect(page.locator('.event').nth(0)).toHaveAccessibleName(/Person: Peter\s· Pet$/);
 await expect(page.locator('.event').nth(1).locator('.ring-badge')).toHaveCount(1);
 // A theme's own colour of that name wins over the default value. A theme that colours every icon does not change these.
 await page.evaluate(()=>{card.style.setProperty('--green-color','rgb(1, 2, 3)');card.style.setProperty('--icon-primary-color','rgb(9, 9, 9)');});
 expect((await kindIcons(page))[0]).toEqual([['mdi:account-check','rgb(1, 2, 3)','true'],['mdi:paw','rgb(255, 152, 0)','true']]);
 // In forced colours, such as Windows High Contrast, each icon takes the colour of its text.
 await page.emulateMedia({forcedColors:'active'});
 expect(await page.locator('.kind').evaluateAll(list=>list.map(kind=>getComputedStyle(kind.querySelector('ha-icon').shadowRoot.querySelector('svg')).fill===getComputedStyle(kind).color))).toEqual(Array(6).fill(true));
 await page.emulateMedia({forcedColors:'none'});
 // The player title keeps the plain text.
 await page.locator('.event').first().click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:00 · Person: Peter · Pet');
});
test('detection_styles changes the icon and colour of a type, also on the shown tiles without a request, and is validated (#502)',async({page})=>{
 await haIcon(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const defaults=[[['mdi:walk','rgb(244, 67, 54)','true']],[['mdi:paw','rgb(255, 152, 0)','true']],[['mdi:help-circle-outline','rgb(96, 125, 139)','true']]];
 expect((await kindIcons(page)).slice(0,3)).toEqual(defaults);
 // The previews of the page have loaded, so any later request would come from the option.
 await expect(page.locator('.preview img')).toHaveCount(12);const requests=await page.evaluate(()=>urls.length);
 // A CSS colour, none, which shows the text without an icon, and a CSS colour name.
 await page.evaluate(()=>card.setConfig({detection_styles:{person:{icon:'mdi:account',color:'#00ff00'},pet:{icon:'none'},unclassified:{color:'rebeccapurple'}}}));
 expect((await kindIcons(page)).slice(0,3)).toEqual([[['mdi:account','rgb(0, 255, 0)','true']],[null],[['mdi:help-circle-outline','rgb(102, 51, 153)','true']]]);
 await expect(page.locator('.event-type').nth(1)).toHaveText('Pet');
 // A type keeps the default of what its style leaves out, and the other types go back to theirs.
 await page.evaluate(()=>card.setConfig({detection_styles:{person:{color:'teal'},pet:{icon:'mdi:cat'}}}));
 expect((await kindIcons(page)).slice(0,3)).toEqual([[['mdi:walk','rgb(0, 150, 136)','true']],[['mdi:cat','rgb(255, 152, 0)','true']],defaults[2]]);
 // An empty option or style keeps every default.
 for(const detection_styles of [{},{person:{}}]){await page.evaluate(detection_styles=>card.setConfig({detection_styles}),detection_styles);expect((await kindIcons(page)).slice(0,3)).toEqual(defaults);}
 // An older tablet that does not know light-dark(), relative colours or if() shows the default colour instead of an error, also for such a function within another one. A misspelled colour is still an error there.
 await page.evaluate(()=>{const supports=CSS.supports.bind(CSS);window.restoreSupports=()=>{CSS.supports=supports;};CSS.supports=(...args)=>args.length===2&&!/var\(/i.test(args[1])&&/light-dark\(|\(\s*from\s|(^|[^a-z-])if\(|random\(|^--/i.test(args[1])?false:supports(...args);});
 for(const color of ['light-dark(#c62828, #ef9a9a)','rgb(from red r g b / 50%)','alpha(from red / 50%)','hsl(random(0, 360) 80% 50%)','--type_hue()','rgb(from currentColor r g b / 50%)','color-mix(in srgb, light-dark(#c62828, #ef9a9a) 80%, white)','rgb(from light-dark(#c62828, #ef9a9a) r g b / 50%)','if(media(width > 1px): pink; else: blue)']){await page.evaluate(color=>card.setConfig({detection_styles:{person:{color}}}),color);expect((await kindIcons(page)).slice(0,3)).toEqual(defaults);}
 for(const color of ['rbg(from red r g b)','light-drak(#c62828, #ef9a9a)'])expect(await page.evaluate(color=>{try{card.setConfig({detection_styles:{person:{color}}});}catch(error){return error.message;}},color)).toBe('detection_styles: the color of person must be a color such as red or "#ff9800"');
 await page.evaluate(()=>restoreSupports());
 // Safari 15 knows lab(), lch(), oklab() and oklch() with a lightness in percent only. It keeps such a colour, also with var(), and shows the default for a lightness without percent.
 await page.evaluate(()=>{const supports=CSS.supports.bind(CSS);window.restoreSupports=()=>{CSS.supports=supports;};CSS.supports=(...args)=>args.length===2&&!/var\(/i.test(args[1])&&/^(ok)?l(ab|ch)\(\s*[\d.]+[\s)\/]/i.test(args[1])?false:supports(...args);});
 for(const [color,shown=color] of [['oklch(70% 0.1 200)'],['lab(54% 81 70)'],['oklch(70% 0.1 var(--hue, 200))'],['oklch(0.637 0.237 25.331)','var(--red-color, #f44336)']]){await page.evaluate(color=>card.setConfig({detection_styles:{person:{color}}}),color);expect(await page.locator('.kind').first().evaluate(kind=>kind.style.getPropertyValue('--kind-color'))).toBe(shown);}
 await page.evaluate(()=>restoreSupports());
 // This browser cannot tell a mistake within a colour function from newer syntax, so such a colour keeps the default too.
 for(const color of ['rgb(nonsense)','hwb(0, 0%, 0%)','oklch(0.7 0.1 30deg 0.5)','light-dark(red;x)']){await page.evaluate(color=>card.setConfig({detection_styles:{person:{color}}}),color);expect((await kindIcons(page)).slice(0,3)).toEqual(defaults);}
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
 // An invalid option leaves the card as it was, also a playing recording.
 await page.evaluate(()=>card.setConfig({detection_styles:{person:{color:'teal'}}}));
 await page.locator('.event').first().click();await expect(page.locator('video')).toBeVisible();const src=await page.locator('video').evaluate(video=>video.src);
 expect(await page.evaluate(()=>{try{card.setConfig({detection_styles:{pet:{color:'nocolor'}}});}catch(error){return error.message;}})).toBe('detection_styles: the color of pet must be a color such as red or "#ff9800"');
 await expect(page.locator('dialog:not(.confirm)')).toBeVisible();expect(await page.locator('video').evaluate(video=>video.src)).toBe(src);
 expect((await kindIcons(page)).slice(0,3)).toEqual([[['mdi:walk','rgb(0, 150, 136)','true']],defaults[1],defaults[2]]);
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // A new load and the next page use the option too.
 await page.evaluate(()=>card.setConfig({detection_styles:{pet:{icon:'mdi:cat',color:'var(--accent-color)'}}}));await page.evaluate(()=>card.style.setProperty('--accent-color','rgb(4, 5, 6)'));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 expect((await kindIcons(page))[1]).toEqual([['mdi:cat','rgb(4, 5, 6)','true']]);
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('2 / 9');
 expect((await kindIcons(page)).flat().filter(icon=>icon?.[0]==='mdi:paw')).toEqual([]);
 // Icons of installed icon sets, also in a folder or with a space, theme colours by name and newer colour functions are accepted.
 for(const detection_styles of [{},{person:{}},{person:{icon:'none'}},{ring:{icon:'hass:bell',color:'hsl(10 50% 50%)'}},{ring:{icon:'local:cameras/doorbell'}},{ring:{icon:'local:Front door'}},{motion:{color:'secondary-text'}},{person:{color:'light-dark(#c62828, #ef9a9a)'}},{person:{color:'rgb(from var(--red-color) r g b / 50%)'}},{person:{color:'light-dark(color-mix(in srgb, var(--red-color) 80%, black), color-mix(in srgb, var(--red-color) 60%, white))'}},{person:{color:'var(--x, red)'}},{person:{color:'if(media(width > 1px): red; else: blue)'}}])expect(await page.evaluate(detection_styles=>{try{document.createElement('eufy-events-card').setConfig({detection_styles});return 'ok';}catch(error){return error.message;}},detection_styles)).toBe('ok');
 const list='detection_styles must list detection types such as person, each with an icon, a color or both',icon='detection_styles: the icon of person must be an icon such as mdi:walk, or none',color='detection_styles: the color of pet must be a color such as red or "#ff9800"';
 for(const [detection_styles,message] of [
  ['red',list],[['person'],list],[null,list],
  [{cat:{color:'red'}},'detection_styles: cat is not a detection type such as person or motion, or known_person'],[{none:{color:'red'}},'detection_styles: none is not a detection type such as person or motion, or known_person'],[{Person:{color:'red'}},'detection_styles: Person is not a detection type such as person or motion, or known_person'],
  [{person:'red'},'detection_styles: give person an icon, a color or both'],[{person:null},'detection_styles: give person an icon, a color or both'],
  [{person:{colour:'red'}},'detection_styles: person takes only icon and color, not colour'],[{person:{icon:'mdi:account',colour:'red'}},'detection_styles: person takes only icon and color, not colour'],
  [{person:{icon:'walk'}},icon],[{person:{icon:':walk'}},icon],[{person:{icon:'mdi:'}},icon],[{person:{icon:'mdi: walk'}},icon],[{person:{icon:'my icons:walk'}},icon],[{person:{icon:'mdi:walk"><img src=x>'}},icon],[{person:{icon:'mdi:walk\n'}},icon],[{person:{icon:1}},icon],[{person:{icon:''}},icon],
  [{pet:{color:null}},'detection_styles: the color of pet is empty. Put a color that starts with # in quotes, such as "#ff9800"'],
  [{pet:{color:'nocolor'}},color],[{pet:{color:'red;background:url(x)'}},color],[{pet:{color:'url(x)'}},color],[{pet:{color:'var(--x, url(https://example.com/a.svg#g))'}},color],[{pet:{color:'var(--x, \\75 rl(https://example.com/a.svg#g))'}},color],[{pet:{color:'redd'}},color],[{pet:{color:'#ff980'}},color],[{pet:{color:'(red)'}},color],[{pet:{color:'rgb(1 2 3))'}},color],[{pet:{color:')rgb(1 2 3)('}},color],[{pet:{color:'rgb(255 152 0);'}},color],[{pet:{color:'1rgb(255 152 0)'}},color],[{pet:{color:'rbg(255 0 0)'}},color],[{pet:{color:'future-color(1 2 3)'}},color],[{pet:{color:'color-mix(in srgb, light-drak(red, blue) 80%, white)'}},color],[{pet:{color:'var(--accent-color) !important'}},color],[{pet:{color:5}},color],[{pet:{color:''}},color],
  [{pet:{color:'x'.repeat(201)}},'detection_styles: the color of pet is longer than 200 characters'],
 ])expect(await page.evaluate(detection_styles=>{try{document.createElement('eufy-events-card').setConfig({detection_styles});}catch(error){return error.message;}},detection_styles)).toBe(message);
});
test('a person Eufy recognized, with or without a name, takes the icon and colour of known_person, which detection_styles changes on its own (#502)',async({page})=>{
 await haIcon(page);
 const people=[
  {...rows[0],detections:['person'],persons:['Peter']},
  // Eufy recognized a person without giving a name.
  {...rows[1],detections:['person'],known:true},
  {...rows[2],detections:['person']},
  // Only a person type is recognized: not an unknown person, a pet, a recording without a type or a flag that is not true.
  {...rows[3],detections:['stranger'],known:true},
  {...rows[4],detections:['person','stranger'],persons:['Anna']},
  {...rows[5],detections:['pet'],known:true},
  {...rows[6],detections:['person'],known:'true'},
  {...rows[7],detections:['motion'],known:true},
  // The integration lists a stranger as a person and a stranger. Person shows next to Unknown person only for a recognized person.
  {...rows[8],detections:['person','stranger']},
  {...rows[9],detections:['person','stranger'],known:true},
 ];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:people,complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('10 recordings');
 expect(await page.evaluate(()=>card.records.map(r=>r.known))).toEqual([true,true,false,false,true,false,false,false,false,true]);
 // Without a name the text says Known person, so the text tells what the icon shows.
 await expect(page.locator('.event-type')).toHaveText(['Person: Peter','Known person','Person','Unknown person','Person: Anna · Unknown person','Pet','Person','Motion','Unknown person','Known person · Unknown person']);
 const known=['mdi:account-check','rgb(76, 175, 80)','true'],person=['mdi:walk','rgb(244, 67, 54)','true'],stranger=['mdi:account-question','rgb(255, 111, 34)','true'],pet=['mdi:paw','rgb(255, 152, 0)','true'],motion=['mdi:motion-sensor','rgb(96, 125, 139)','true'];
 expect(await kindIcons(page)).toEqual([[known],[known],[person],[stranger],[known,stranger],[pet],[person],[motion],[stranger],[known,stranger]]);
 expect(await page.locator('.kind').evaluateAll(list=>list.map(kind=>kind.dataset.type))).toEqual(['person','person','person','stranger','person','stranger','pet','person','motion','stranger','person','stranger']);
 await page.locator('.event').nth(1).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:01 · Known person');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:02 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();await page.locator('.event').nth(8).click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:08 · Unknown person');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // The type filter offers types: a recognized person filters as Person, and a stranger as Person and Unknown person.
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['stranger','Unknown person'],['pet','Pet'],['motion','Motion']]);
 await chooseTypes(page,'person');await expect(page.locator('.event-type')).toHaveText(['Person: Peter','Known person','Person','Person: Anna · Unknown person','Person','Unknown person','Known person · Unknown person']);
 await chooseTypes(page,'stranger');await expect(page.locator('.event-type')).toHaveText(['Unknown person','Person: Anna · Unknown person','Unknown person','Known person · Unknown person']);
 await chooseTypes(page);
 // Dutch, also after a language change without a request. The previews have loaded, so any later request would come from the change.
 await expect(page.locator('.preview img')).toHaveCount(10);const requests=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(page.locator('.event-type')).toHaveText(['Persoon: Peter','Bekende persoon','Persoon','Onbekende persoon','Persoon: Anna · Onbekende persoon','Huisdier','Persoon','Beweging','Onbekende persoon','Bekende persoon · Onbekende persoon']);
 expect(await kindIcons(page)).toEqual([[known],[known],[person],[stranger],[known,stranger],[pet],[person],[motion],[stranger],[known,stranger]]);
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});
 // known_person has its own style. A style of person leaves it, and a style of known_person leaves person.
 await page.evaluate(()=>card.setConfig({detection_styles:{person:{icon:'mdi:account',color:'teal'}}}));
 const teal=['mdi:account','rgb(0, 150, 136)','true'];
 expect(await kindIcons(page)).toEqual([[known],[known],[teal],[stranger],[known,stranger],[pet],[teal],[motion],[stranger],[known,stranger]]);
 await page.evaluate(()=>card.setConfig({detection_styles:{known_person:{icon:'mdi:human-greeting',color:'#00ff00'}}}));
 const own=['mdi:human-greeting','rgb(0, 255, 0)','true'];
 expect(await kindIcons(page)).toEqual([[own],[own],[person],[stranger],[own,stranger],[pet],[person],[motion],[stranger],[own,stranger]]);
 // A style that gives only a colour keeps the icon of known_person. none shows the text without an icon.
 await page.evaluate(()=>card.setConfig({detection_styles:{known_person:{color:'purple'}}}));
 expect((await kindIcons(page))[0]).toEqual([['mdi:account-check','rgb(146, 107, 199)','true']]);
 await page.evaluate(()=>card.setConfig({detection_styles:{known_person:{icon:'none'},person:{color:'blue'}}}));
 expect((await kindIcons(page)).slice(0,3)).toEqual([[null],[null],[['mdi:walk','rgb(33, 150, 243)','true']]]);
 await expect(page.locator('.event-type').nth(1)).toHaveText('Known person');
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
 // known_person is validated like a type, and is a style only: the detection option does not take it.
 for(const [config,message] of [
  [{detection_styles:{known_person:{icon:'walk'}}},'detection_styles: the icon of known_person must be an icon such as mdi:walk, or none'],
  [{detection_styles:{known_person:{color:'redd'}}},'detection_styles: the color of known_person must be a color such as red or "#ff9800"'],
  [{detection_styles:{known_person:{size:2}}},'detection_styles: known_person takes only icon and color, not size'],
  [{detection_styles:{known_person:'green'}},'detection_styles: give known_person an icon, a color or both'],
  [{detection_styles:{known:{color:'green'}}},'detection_styles: known is not a detection type such as person or motion, or known_person'],
  [{detection:'known_person'},'detection must be a detection type such as person or motion, or a list of them'],
  [{detection:['person','known_person']},'detection must be a detection type such as person or motion, or a list of them'],
 ])expect(await page.evaluate(config=>{try{document.createElement('eufy-events-card').setConfig(config);}catch(error){return error.message;}},config)).toBe(message);
});
test('an icon stays with the first letter of its type, a separator never starts a line, and the text stays within the tile (#502)',async({page})=>{
 await haIcon(page);
 const long=[{...rows[0],detections:['person','pet'],persons:['Alexandra van den Berg-Smit']},{...rows[1],detections:['person','stranger','pet','vehicle','package_delivered','loitering'],persons:['Peter']},{...rows[2],detections:['package_stranded']}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:long,complete:true}}));
 const texts=['Person: Alexandra van den Berg-Smit · Pet','Person: Peter · Unknown person · Pet · Vehicle · Package delivered · Loitering','Package left behind'];
 const check=async(expected=texts)=>{
  const lines=await typeLines(page);
  // Each icon sits at the start side of its type's text on its line, left to right and right to left, where the English text stays a left-to-right run.
  expect(await page.locator('.kind').evaluateAll(list=>list.every(kind=>{const element=kind.querySelector('ha-icon'),icon=element.getBoundingClientRect(),middle=(icon.top+icon.bottom)/2,range=document.createRange();range.selectNodeContents(kind);range.setStartAfter(element);const line=[...range.getClientRects()].filter(r=>r.width&&Math.abs((r.top+r.bottom)/2-middle)<5);if(!line.length)return false;const gap=getComputedStyle(kind).direction==='rtl'?icon.left-Math.max(...line.map(r=>r.right)):Math.min(...line.map(r=>r.left))-icon.right;return gap>=-.5&&gap<8;}))).toBe(true);
  // The lines hold the whole text in order, no line starts with a separator, and no icon ends a line apart from its word. A narrow tile may break a word anywhere, so spaces do not count.
  expect(lines.map(tile=>tile.join('').replace(/▣|\s/g,''))).toEqual(expected.map(text=>text.replace(/\s/g,'')));
  for(const line of lines.flat()){expect(line.startsWith('·')).toBe(false);expect(line.endsWith('▣')).toBe(false);}
  expect(await page.locator('.event').evaluateAll(list=>list.every(tile=>{const t=tile.getBoundingClientRect(),within=r=>r.left>=t.left-.5&&r.right<=t.right+.5,range=document.createRange();range.selectNodeContents(tile.querySelector('.event-type'));return [...range.getClientRects(),...[...tile.querySelectorAll('ha-icon')].map(icon=>icon.getBoundingClientRect())].every(within);}))).toBe(true);
  return lines;
 };
 await page.evaluate(()=>card.style.width='900px');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('3 recordings');
 // In a narrow tile the long name and the six types wrap over several lines.
 const narrow=await check();expect(narrow[0].length).toBeGreaterThan(1);expect(narrow[1].length).toBeGreaterThan(2);
 await page.evaluate(()=>card.setAttribute('dir','rtl'));await check();
 await page.evaluate(()=>card.removeAttribute('dir'));
 // At these widths a plain space would start a line with a separator.
 for(const width of ['180px','230px']){await page.evaluate(width=>card.style.width=width,width);await check();}
 // A long first word, such as the Dutch Radarbeweging in a narrow card, breaks within the tile, with the icon at its first letter. Where the tile breaks a word anywhere, the separator still stays at the end of a line.
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:[{...rows[0],detections:['radar_motion']},{...rows[1],detections:['radar_motion','motion']}],complete:true}}));
 await page.evaluate(()=>{card.style.width='150px';card.ha.language='nl';card.hass={...card.ha};});await page.getByRole('button',{name:'Opnames tonen',exact:true}).click();await expect(page.locator('.status')).toContainText('2 opnames');
 for(const dir of ['ltr','rtl'])for(const width of ['150px','172px']){await page.evaluate(([dir,width])=>{card.setAttribute('dir',dir);card.style.width=width;},[dir,width]);expect(await page.locator('.event-type').evaluateAll(list=>list.every(line=>line.scrollWidth<=line.clientWidth))).toBe(true);await check(['Radarbeweging','Radarbeweging · Beweging']);}
 await page.evaluate(()=>card.removeAttribute('dir'));
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:long,complete:true}}));await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('3 recordings');
 // On a phone, with two tiles per row and smaller text, the icons shrink with it.
 await page.setViewportSize({width:320,height:800});await page.evaluate(()=>card.style.width='260px');await check();
 expect(await page.locator('.kind ha-icon').evaluateAll(list=>list.map(icon=>Math.round(icon.getBoundingClientRect().width)))).toEqual(Array(9).fill(14));
 // A half-width card on a larger phone, where the tile breaks words anywhere.
 await page.setViewportSize({width:390,height:800});await page.evaluate(()=>card.style.width='187px');await check();
 await page.evaluate(()=>card.style.width='');await page.setViewportSize({width:1280,height:720});
 expect(await page.locator('.kind ha-icon').evaluateAll(list=>list.map(icon=>Math.round(icon.getBoundingClientRect().width)))).toEqual(Array(9).fill(16));
});
test('a language change relabels the shown tiles, their count and the player title without a request (#502)',async({page})=>{
 await haIcon(page);
 const kinds=[{...rows[0],detections:['person','pet'],persons:['Peter']},{...rows[1],detections:['ring'],thumbnail:false},{...rows[2],detections:['motion'],thumbnail:false}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:kinds,complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toHaveText(/^3 recordings · \d{4}-\d\d-\d\d · HomeBase time$/);
 await expect(page.locator('.preview img')).toHaveCount(1);await expect(page.locator('.preview').nth(1)).toHaveText('No preview available');
 await page.locator('.event').first().click();await expect(page.locator('video')).toBeVisible();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:00 · Person: Peter · Pet');
 const requests=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(page.locator('.event-type')).toHaveText(['Persoon: Peter · Huisdier','Aangebeld','Beweging']);await expect(page.locator('.preview').nth(1)).toHaveText('Geen voorbeeldbeeld');
 await expect(page.locator('.status')).toHaveText(/^3 opnames · \d{4}-\d\d-\d\d · HomeBase-tijd$/);await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:00 · Persoon: Peter · Huisdier');
 expect(await kindIcons(page)).toEqual([[['mdi:account-check','rgb(76, 175, 80)','true'],['mdi:paw','rgb(255, 152, 0)','true']],[['mdi:bell-ring','rgb(0, 188, 212)','true']],[['mdi:motion-sensor','rgb(96, 125, 139)','true']]]);
 await expect(page.locator('.preview img')).toHaveCount(1);await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
 // A type without recordings and the other statuses of the card take their own text in the new language.
 await page.getByRole('button',{name:'Sluiten',exact:true}).click();await chooseCameras(page,'camera.garden');await chooseTypes(page,'pet');await expect(page.locator('.status')).toHaveText('Geen opnames van dit type op deze dag voor deze camera.');
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});await expect(page.locator('.status')).toHaveText('No recordings of this type for this camera and day.');
 await chooseTypes(page);await chooseCameras(page);await expect(page.locator('.event-type')).toHaveText(['Person: Peter · Pet','Doorbell pressed','Motion']);
 await page.route(url=>url.pathname.startsWith('/api/eufy_viewer/recordings/')&&url.pathname.endsWith('/playback'),route=>route.fulfill({status:410,json:{error:'recording_expired'}}));
 await page.locator('.event').first().click();await expect(page.locator('.player-status')).toHaveText('Recording link expired. Load the date again.');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});await expect(page.locator('.player-status')).toHaveText('Opnamelink verlopen. Laad de datum opnieuw.');
 await page.getByRole('button',{name:'Sluiten',exact:true}).click();await expect(page.locator('.status')).toHaveText('Opnamelink verlopen. Laad de datum opnieuw.');
 // An empty day and the hint of a new card too.
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:[],complete:true}}));await page.getByRole('button',{name:'Opnames tonen',exact:true}).click();await expect(page.locator('.status')).toHaveText('Geen opnames op deze dag voor deze camera.');
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');
 await autoCard(page,{});await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});await expect(page.locator('.status')).toHaveText('Kies een dag en toon de bestaande HomeBase-opnames.');
});
test('a name that ends with an accent or an emoji stays whole before its separator, also without Intl.Segmenter (#502)',async({page})=>{
 const names=[{...rows[0],detections:['person','pet'],persons:['Zoe\u0308 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}']},{...rows[1],detections:['person','pet'],persons:['Jose\u0301 \u{1F44D}\u{1F3FD}']}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:names,complete:true}}));
 for(const segmenter of [true,false]){
  if(!segmenter)await page.evaluate(()=>{delete Intl.Segmenter;});
  await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('2 recordings');
  await expect(page.locator('.event-type')).toHaveText(['Person: Zoe\u0308 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u00a0· Pet','Person: Jose\u0301 \u{1F44D}\u{1F3FD}\u00a0· Pet']);
  expect(await page.locator('.kind-tail').allTextContents()).toEqual(['\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u00a0·','\u{1F44D}\u{1F3FD}\u00a0·']);
 }
});
test('a language change also relabels a codec failure, Download diagnostics and the calendar without a request, and keeps the focus on its day (#502)',async({page})=>{
 await page.evaluate(()=>localStorage.setItem('eufy-viewer.recording-mode','native'));
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true},callWS:async()=>{throw new Error('denied');}};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await page.locator('.event').first().click();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await page.locator('video').evaluate(v=>{Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;});
 await expect(page.locator('.player-status')).toHaveText('This browser cannot play the original codec. Select H.264.');
 const download=page.locator('dialog .diagnostic-download');await download.click();await expect(page.locator('dialog .diagnostic-status')).toContainText('Download failed.');
 let requests=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(page.locator('.player-status')).toHaveText('Deze browser kan de oorspronkelijke codec niet afspelen. Kies H.264.');
 await expect(download).toHaveText('Diagnose downloaden');await expect(download).toHaveAttribute('title','Download vóór het herstarten. Recente pogingen blijven vijftien minuten bewaard.');await expect(download).toBeVisible();
 await expect(page.locator('dialog .diagnostic-status')).toHaveText(' Download mislukt. Probeer via Instellingen → Apparaten en diensten → Eufy Security Viewer.');
 await expect(page.locator('.list-diagnostics .diagnostic-download')).toHaveText('Diagnose downloaden');await expect(page.locator('.list-diagnostics .diagnostic-download')).toBeHidden();
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
 await page.getByRole('button',{name:'Sluiten',exact:true}).click();
 await page.locator('summary').click();await chooseMonth(page,'2026-09');await expect(page.locator('.marked')).toHaveCount(2);
 await expect(page.locator('.weekday')).toHaveText(['M','D','W','D','V','Z','Z']);await expect(page.locator('.marked').first()).toHaveAttribute('aria-label','2026-09-01 · opnames');
 await page.locator('.marked').nth(1).focus();requests=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});
 await expect(page.locator('.weekday')).toHaveText(['M','T','W','T','F','S','S']);await expect(page.locator('.marked').first()).toHaveAttribute('aria-label','2026-09-01 · recordings');
 await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');await expect(page.locator('.marked')).toHaveCount(2);await expect(page.locator('.marked').nth(1)).toBeFocused();
 // German uses the English texts of the card, but its own weekdays.
 await page.evaluate(()=>{card.ha.language='de';card.hass={...card.ha};});
 await expect(page.locator('.weekday')).toHaveText(['M','D','M','D','F','S','S']);await expect(page.locator('.marked').nth(1)).toBeFocused();
 // A closed calendar follows too, so a reopening that stops before its month loads shows the new language.
 await page.locator('summary').click();await expect(page.locator('details')).not.toHaveAttribute('open','');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(page.locator('.weekday')).toHaveText(['M','D','W','D','V','Z','Z']);await expect(page.locator('.marked').first()).toHaveAttribute('aria-label','2026-09-01 · opnames');
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
});
// #412: a recording without a type shows Unclassified, so every tile has a type line, and a taller tile does not move the previews of its row.
test('only explicit motion matches Motion, including when a day also has unclassified clips (#578)',async({page})=>{
 const mixed=[{...rows[0],detections:['motion']},{...rows[1],detections:[]},{...rows[2],detections:['unsupported']}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:mixed,complete:true}}));
 await autoCard(page,{auto_load:true,detection:'motion'});
 await expect(page.locator('.event-type')).toHaveText(['Motion']);
 expect(await typeOptions(page)).toEqual([['','All types'],['motion','Motion'],['unclassified','Unclassified']]);
 await chooseTypes(page,'unclassified');
 await expect(page.locator('.event-type')).toHaveText(['Unclassified','Unclassified']);
 await chooseTypes(page,'motion','unclassified');
 await expect(page.locator('.event-type')).toHaveText(['Motion','Unclassified','Unclassified']);
});
test('a recording without a type shows Unclassified and the previews of a row line up',async({page})=>{
 const mixed=[{...rows[0],detections:['person'],persons:['Alexandra van den Berg-Smit']},{...rows[1],detections:[]},{...rows[2],detections:['pet']},{...rows[3],detections:undefined}];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:mixed,complete:true}}));
 await page.evaluate(()=>card.style.width='420px');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('4 recordings');
 await expect(page.locator('.event-type')).toHaveText(['Person: Alexandra van den Berg-Smit','Unclassified','Pet','Unclassified']);
 const tiles=await page.locator('.event').evaluateAll(list=>list.map(tile=>({top:Math.round(tile.getBoundingClientRect().top),preview:tile.querySelector('.preview').getBoundingClientRect().top-tile.getBoundingClientRect().top,meta:tile.querySelector('.meta').getBoundingClientRect().height})));
 // Two tiles per row. The long name wraps, so the first tile's text is taller than the second's.
 expect(tiles[0].top).toBe(tiles[1].top);expect(tiles[0].meta).toBeGreaterThan(tiles[1].meta+5);
 for(const tile of tiles)expect(tile.preview).toBeCloseTo(tiles[0].preview,1);
 await page.locator('.event').nth(1).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:01 · Unclassified');
 await page.getByRole('button',{name:'Close',exact:true}).click();await page.evaluate(()=>card.style.width='');
});
// On a phone a long unbroken camera name neither widens the preview past its tile nor pushes the tile's text out of view, also right to left.
test('a long unbroken camera name keeps each preview and its text within the tile',async({page})=>{
 await page.setViewportSize({width:360,height:800});
 await page.evaluate(()=>{card.ha.states['camera.front'].attributes.friendly_name='Einfahrtsüberwachungskamera';card.hass={...card.ha};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await expect(page.locator('.camera-name').first()).toHaveText('Einfahrtsüberwachungskamera');
 const outside=()=>page.locator('.event').evaluateAll(list=>list.flatMap((tile,index)=>{const t=tile.getBoundingClientRect(),within=r=>r.left>=t.left-.5&&r.right<=t.right+.5;const parts=[['preview',tile.querySelector('.preview').getBoundingClientRect()],...[...tile.querySelectorAll('.meta>span')].flatMap(span=>{const range=document.createRange();range.selectNodeContents(span);return [...range.getClientRects()].map(r=>[span.className,r]);})];return parts.filter(([,r])=>!within(r)).map(([name])=>`${index}:${name}`);}));
 expect(await outside()).toEqual([]);
 await page.evaluate(()=>card.setAttribute('dir','rtl'));expect(await outside()).toEqual([]);
 // Right to left the text starts at the right edge of the tile, on the same side as the bell.
 expect(await page.locator('.event').nth(1).evaluate(tile=>{const range=document.createRange();range.selectNodeContents(tile.querySelector('.camera-name'));return tile.getBoundingClientRect().right-range.getBoundingClientRect().right;})).toBeLessThan(12);
});
test('the detection option preselects a type, also one the day does not have, and is validated',async({page})=>{
 await autoCard(page,{detection:'person'});await expect(page.locator('.type')).toHaveText('Person');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('35 recordings');await expect(page.locator('.type')).toHaveText('Person');
 await autoCard(page,{detection:'vehicle',auto_load:true});await expect(page.locator('.status')).toHaveText('No recordings of this type for this camera and day.');
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['vehicle','Vehicle'],['unclassified','Unclassified']]);await expect(page.locator('.type')).toHaveText('Vehicle');
 await chooseTypes(page);await expect(page.locator('.status')).toContainText('105 recordings');
 for(const detection of ['cat',1,'notification','Person'])expect(await page.evaluate(detection=>{try{document.createElement('eufy-events-card').setConfig({detection});}catch(error){return error.message;}},detection)).toBe('detection must be a detection type such as person or motion, or a list of them');
 // #412: none, the recordings without a type before 0.8.66, chooses Unclassified. Changing it to unclassified is no other type and keeps the chosen one.
 await autoCard(page,{detection:'none',auto_load:true});await expect(page.locator('.status')).toContainText('60 recordings');await expect(page.locator('.type')).toHaveText('Unclassified');
 await chooseTypes(page,'person');await expect(page.locator('.status')).toContainText('35 recordings');await page.evaluate(()=>card.setConfig({detection:'unclassified',auto_load:true}));await expect(page.locator('.type')).toHaveText('Person');
});

test('another detection option shows the loaded day with its type, and other edits keep the chosen type',async({page})=>{
 await autoCard(page,{detection:'person'});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('35 recordings');
 await page.evaluate(()=>card.setConfig({detection:'pet'}));await expect(page.locator('.status')).toContainText('15 recordings');await expect(page.locator('.type')).toHaveText('Pet');await expect(page.locator('.event-type').first()).toHaveText('Pet');
 await page.locator('.event').first().click();await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await page.getByRole('button',{name:'Close',exact:true}).click();
 await chooseTypes(page,'unclassified');await expect(page.locator('.status')).toContainText('60 recordings');
 await page.evaluate(()=>card.setConfig({detection:'pet',title:'Front door'}));await expect(page.locator('h2')).toHaveText('Front door');await expect(page.locator('.type')).toHaveText('Unclassified');
});
test('camera and type chosen while the day loads apply when it arrives',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',async route=>{await new Promise(resolve=>setTimeout(resolve,800));await route.fulfill({json:{recordings:rows,complete:true}});});
 await autoCard(page,{detection:'person'});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');
 await chooseTypes(page);await chooseCameras(page,'camera.garden');
 await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.type')).toHaveText('All types');await expect(page.locator('.camera')).toHaveText('Garden');await expect(page.locator('.preview img')).toHaveCount(12);
});

// #463: several types at once, from the type list or the detection option.
test('the type list chooses several types and shows the recordings that have any of them',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const button=page.locator('.type'),list=page.locator('.types'),box=name=>list.getByRole('checkbox',{name,exact:true});
 await expect(list).toBeHidden();await expect(button).toHaveAttribute('aria-expanded','false');await expect(button).toHaveAccessibleName('Type All types');
 await button.click();await expect(list).toBeVisible();await expect(button).toHaveAttribute('aria-expanded','true');await expect(box('All types')).toBeChecked();
 // 35 person and 15 pet recordings, 5 of them both. The list stays open while types are ticked.
 await box('Person').check();await expect(page.locator('.status')).toContainText('35 recordings');
 await box('Pet').check();await expect(page.locator('.status')).toContainText('45 recordings');await expect(list).toBeVisible();
 await expect(button).toHaveText('Person, Pet');await expect(button).toHaveAccessibleName('Type Person, Pet');await expect(box('All types')).not.toBeChecked();
 expect((await page.locator('.event-type').allTextContents()).every(text=>/^(Person|Pet)/.test(text))).toBe(true);
 // The camera filter applies on top of the types. The player steps through the same recordings.
 await chooseCameras(page,'camera.garden');await expect(page.locator('.status')).toContainText('22 recordings');
 await page.locator('.event').nth(1).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:03 · Person');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:09 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();await chooseCameras(page);
 // Unclassified together with a type, then clearing the last type shows all types again.
 await button.click();await box('Pet').uncheck();await box('Unclassified').check();await expect(page.locator('.status')).toContainText('95 recordings');await expect(button).toHaveText('Person, Unclassified');
 await box('Person').uncheck();await box('Unclassified').uncheck();await expect(page.locator('.status')).toContainText('105 recordings');await expect(box('All types')).toBeChecked();await expect(button).toHaveText('All types');
 // All types clears the chosen types, and a tap on it while ticked keeps it ticked.
 await box('Pet').check();await box('Person').check();await expect(page.locator('.status')).toContainText('45 recordings');
 await box('All types').check();await expect(page.locator('.status')).toContainText('105 recordings');await expect(box('Person')).not.toBeChecked();await expect(box('Pet')).not.toBeChecked();
 await box('All types').click();await expect(box('All types')).toBeChecked();await expect(page.locator('.status')).toContainText('105 recordings');
 // Dutch names the chosen types in Dutch.
 await box('Pet').check();await box('Person').check();await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(button).toHaveText('Persoon, Huisdier');await expect(list.getByRole('checkbox',{name:'Alle typen',exact:true})).not.toBeChecked();
});
test('the type list opens from the keyboard and closes with Escape, a press outside it or focus that leaves it',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const button=page.locator('.type'),list=page.locator('.types'),active=()=>page.evaluate(()=>{const a=card.shadowRoot.activeElement;return a instanceof HTMLInputElement?'box:'+a.value:a?.className;});
 await button.focus();await page.keyboard.press('Enter');await expect(list).toBeVisible();
 await page.keyboard.press('Tab');expect(await active()).toBe('box:');
 await page.keyboard.press('Tab');expect(await active()).toBe('box:person');await page.keyboard.press('Space');await expect(page.locator('.status')).toContainText('35 recordings');
 await page.keyboard.press('Escape');await expect(list).toBeHidden();await expect(button).toHaveAttribute('aria-expanded','false');expect(await active()).toBe('choice type');
 // Space opens it too. Tab past the last type closes it and moves on.
 await page.keyboard.press('Space');await expect(list).toBeVisible();for(let i=0;i<4;i++)await page.keyboard.press('Tab');expect(await active()).toBe('box:unclassified');
 await page.keyboard.press('Tab');await expect(list).toBeHidden();expect(await active()).toBe('day-prev');
 // The button closes an open list.
 await button.click();await expect(list).toBeVisible();await button.click();await expect(list).toBeHidden();
 // A press inside the list, also beside a type, keeps it open. Escape still closes it when that press left the focus outside the list, as a tap in Safari does.
 await button.click();await list.click({position:{x:2,y:2}});await expect(list).toBeVisible();
 await page.evaluate(()=>card.shadowRoot.activeElement?.blur());expect(await active()).toBeUndefined();
 await page.keyboard.press('Escape');await expect(list).toBeHidden();expect(await active()).toBe('choice type');
 // A press elsewhere in the card or on the page closes it.
 await button.click();await expect(list).toBeVisible();await page.locator('h2').click();await expect(list).toBeHidden();
 await button.click();await expect(list).toBeVisible();await page.mouse.click(5,5);await expect(list).toBeHidden();
 // A tap on a tile closes the list and plays the tile.
 await button.click();await page.locator('.event').nth(11).click();await expect(list).toBeHidden();await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // A card that leaves the page closes its list.
 await button.click();await expect(list).toBeVisible();expect(await page.evaluate(()=>{const list=card.shadowRoot.querySelector('.types');card.remove();return list.hidden;})).toBe(true);
});
test('the open type list lies over the tiles below its button and stays within the card',async({page})=>{
 // A card without recordings grows while the list is open, and shrinks back when it closes.
 await autoCard(page,{detection:['vehicle','ring'],auto_load:true});await expect(page.locator('.status')).toHaveText('No recordings of these types for this camera and day.');
 const height=await page.locator('ha-card').evaluate(c=>c.getBoundingClientRect().height);
 await page.locator('.type').click();await expect(page.locator('.types')).toBeVisible();
 const short=await page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s),c=q('ha-card'),r=c.getBoundingClientRect();return {bottom:r.bottom-parseFloat(getComputedStyle(c).paddingBottom),list:q('.types').getBoundingClientRect().bottom};});
 expect(short.list).toBeLessThanOrEqual(short.bottom+.5);
 await page.keyboard.press('Escape');await expect(page.locator('.types')).toBeHidden();expect(await page.locator('ha-card').evaluate(c=>c.getBoundingClientRect().height)).toBeCloseTo(height,0);
 await autoCard(page,{});
 // A day with every type gives the longest list, which scrolls within its own height.
 const types=['person','stranger','pet','dog','dog_lick','dog_poop','vehicle','ring','linked','package_delivered','package_taken','package_stranded','loitering','crying','sound','radar_motion','motion','unclassified'];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:rows.map((row,i)=>({...row,detections:[types[i%types.length]]})),complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);expect(await typeOptions(page)).toHaveLength(types.length+1);
 for(const [width,cardWidth,dir] of [[1280,0,''],[390,0,''],[390,180,''],[1280,240,'rtl'],[390,0,'rtl'],[320,0,'']]){
  await page.setViewportSize({width,height:844});await page.evaluate(([cardWidth,dir])=>{card.style.width=cardWidth?cardWidth+'px':'';card.dir=dir;},[cardWidth,dir]);
  await page.locator('.type').click();await expect(page.locator('.types')).toBeVisible();
  const layout=await page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s),c=q('ha-card'),r=c.getBoundingClientRect(),s=getComputedStyle(c),list=q('.types').getBoundingClientRect(),button=q('.type').getBoundingClientRect(),hit=card.shadowRoot.elementFromPoint(list.left+list.width/2,list.bottom-8);return {start:r.left+parseFloat(s.paddingLeft),end:r.right-parseFloat(s.paddingRight),list:[list.left,list.right,list.top,list.bottom],button:button.bottom,over:hit?.closest('.types')===q('.types'),tile:q('.event').getBoundingClientRect().top,scroll:document.documentElement.scrollWidth};});
  expect(layout.list[0]).toBeGreaterThanOrEqual(layout.start-.5);expect(layout.list[1]).toBeLessThanOrEqual(layout.end+.5);expect(layout.list[2]).toBeGreaterThanOrEqual(layout.button);
  expect(layout.list[3]).toBeGreaterThan(layout.tile);expect(layout.list[3]-layout.list[2]).toBeLessThanOrEqual(360.5);expect(layout.over).toBe(true);expect(layout.scroll).toBe(width);
  // Ticking types keeps the button's width, so the list stays where it is.
  const where=()=>page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s),b=q('.type').getBoundingClientRect(),l=q('.types').getBoundingClientRect();return [b.width,l.left,l.top];});
  const before=await where();for(const type of ['person','vehicle','ring','package_delivered','package_taken'])await page.locator(`.types input[value="${type}"]`).check();
  expect(await where()).toEqual(before);await page.locator('.types input[value=""]').check();
  await page.keyboard.press('Escape');await expect(page.locator('.types')).toBeHidden();
 }
});
test('an open type list follows a narrower card without a resize loop, and closes when the card hides',async({page})=>{
 await page.evaluate(()=>{window.loops=0;window.addEventListener('error',event=>{if(/ResizeObserver/.test(event.message))loops++;});});
 await autoCard(page,{detection:['vehicle','ring','package_delivered','package_taken','loitering','crying'],auto_load:true});await expect(page.locator('.status')).toHaveText('No recordings of these types for this camera and day.');
 await page.locator('.type').click();await expect(page.locator('.types')).toBeVisible();
 await page.evaluate(()=>{card.style.width='170px';});
 await expect.poll(()=>page.evaluate(()=>{const q=s=>card.shadowRoot.querySelector(s),c=q('ha-card'),r=c.getBoundingClientRect(),s=getComputedStyle(c),l=q('.types').getBoundingClientRect();return l.bottom<=r.bottom-parseFloat(s.paddingBottom)+.5&&l.left>=r.left+parseFloat(s.paddingLeft)-.5&&l.right<=r.right-parseFloat(s.paddingRight)+.5;})).toBe(true);
 await page.waitForTimeout(200);expect(await page.evaluate(()=>loops)).toBe(0);
 // A card that stops rendering closes its list and leaves the next Escape to the page.
 await page.evaluate(()=>{window.escapes=0;document.addEventListener('keydown',event=>{if(event.key==='Escape')escapes++;});card.style.display='none';});
 await expect.poll(()=>page.evaluate(()=>card.shadowRoot.querySelector('.types').hidden)).toBe(true);
 await page.keyboard.press('Escape');expect(await page.evaluate(()=>escapes)).toBe(1);
 await page.evaluate(()=>{card.style.display='';card.style.width='';});await page.locator('.type').click();await expect(page.locator('.types')).toBeVisible();
});
// #463: several cameras at once.
test('the camera list ticks several cameras and works together with the type list',async({page})=>{
 const three=rows.map((row,i)=>({...row,entity_id:['camera.drive','camera.front','camera.garden'][i%3]}));
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:three,complete:true}}));
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.drive':{state:'idle',attributes:{viewer_card:true,friendly_name:'Drive'}}}};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const button=page.locator('.camera'),list=page.locator('.cameras'),box=name=>list.getByRole('checkbox',{name,exact:true});
 await expect(button).toHaveText('All cameras');await expect(button).toHaveAccessibleName('Camera All cameras');
 await button.click();await expect(list).toBeVisible();
 expect(await list.locator('label').allTextContents()).toEqual(['All cameras','Drive','Front','Garden']);
 await box('Front').check();await expect(page.locator('.status')).toContainText('35 recordings');
 await box('Garden').check();await expect(page.locator('.status')).toContainText('70 recordings');await expect(button).toHaveText('Front, Garden');await expect(button).toHaveAccessibleName('Camera Front, Garden');
 expect(new Set(await page.locator('.camera-name').allTextContents())).toEqual(new Set(['Front','Garden']));
 // Opening the type list closes the camera list. 5 pet recordings come from each camera.
 await page.locator('.type').click();await expect(list).toBeHidden();await expect(page.locator('.types')).toBeVisible();
 await page.locator('.types').getByRole('checkbox',{name:'Pet',exact:true}).check();await expect(page.locator('.status')).toContainText('10 recordings');
 await page.keyboard.press('Escape');await expect(page.locator('.types')).toBeHidden();
 // Also an activation without a press, as some screen readers send, keeps one list open at a time.
 await page.evaluate(()=>{card.shadowRoot.querySelector('.camera').click();card.shadowRoot.querySelector('.type').click();});
 await expect(page.locator('.types')).toBeVisible();await expect(list).toBeHidden();await expect(button).toHaveAttribute('aria-expanded','false');
 await page.keyboard.press('Escape');await expect(page.locator('.types')).toBeHidden();
 // All cameras clears the ticked cameras.
 await button.click();await box('All cameras').check();await expect(page.locator('.status')).toContainText('15 recordings');await expect(button).toHaveText('All cameras');
 // A ticked camera that leaves leaves the filter, the other ticked camera stays. It is not ticked again when it returns.
 await box('Front').check();await box('Garden').check();await page.keyboard.press('Escape');await expect(page.locator('.status')).toContainText('10 recordings');
 // With the previews loaded, so the camera does not interrupt them.
 await expect(page.locator('.preview img')).toHaveCount(10);await expect.poll(()=>page.evaluate(()=>card.active)).toBe(false);
 const full=await page.evaluate(()=>card.ha);
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(button).toHaveText('Front');await expect(page.locator('.status')).toContainText('5 recordings');
 await page.evaluate(full=>{card.hass={...card.ha,states:full.states};},full);await expect(button).toHaveText('Front');await expect(page.locator('.status')).toContainText('5 recordings');
 await button.click();expect(await list.locator('label').allTextContents()).toEqual(['All cameras','Drive','Front','Garden']);await expect(box('Garden')).not.toBeChecked();
});
// #463: Today next to the day arrows.
test('Today returns to the browser today and loads it, and is off on that day',async({page})=>{
 await fakeNow(page,2026,8,5,9,0);await autoCard(page,{});
 const today=page.getByRole('button',{name:'Today',exact:true});
 await expect(today).toBeDisabled();
 await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('2026-09-04');await expect(today).toBeEnabled();await expect.poll(()=>lastList(page)).toBe('2026-09-04');
 await today.click();await expect(page.locator('.date')).toHaveValue('2026-09-05');await expect.poll(()=>lastList(page)).toBe('2026-09-05');
 await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-05');await expect(today).toBeDisabled();await expect(nextDay(page)).toBeDisabled();
 // Another month: the month follows and an open calendar closes, as with a date change.
 await page.locator('.date').fill('2026-08-20');await page.locator('.date').dispatchEvent('change');await expect.poll(()=>lastList(page)).toBe('2026-08-20');
 await page.locator('summary').click();await expect(page.locator('.month')).toHaveValue('2026-08');
 // From the keyboard, Today that turns off hands the focus to the status, which already reads the load, not the previous day.
 await page.evaluate(()=>{const status=card.shadowRoot.querySelector('.status');status.addEventListener('focus',()=>{window.focusText=status.textContent;},{once:true});});
 await today.focus();await page.keyboard.press('Enter');await expect.poll(()=>page.evaluate(()=>window.focusText)).toBe('Loading recordings…');await expect(page.locator('.date')).toHaveValue('2026-09-05');await expect(page.locator('.month')).toHaveValue('2026-09');await expect(page.locator('details')).not.toHaveAttribute('open');
 expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('status');await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-05');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});await expect(page.getByRole('button',{name:'Vandaag',exact:true})).toBeDisabled();
 // After midnight a Home Assistant update turns Today on again.
 await page.evaluate(()=>{window.now=new Date(2026,8,6,0,1).valueOf();card.hass={...card.ha};});await expect(page.getByRole('button',{name:'Vandaag',exact:true})).toBeEnabled();
});
test('with auto_load, a day chosen by hand stays, and Today makes the card follow today again',async({page})=>{
 await fakeNow(page,2026,8,5,9,0);await autoCard(page,{auto_load:true});await expect.poll(()=>lastList(page)).toBe('2026-09-05');
 await prevDay(page).click();await expect.poll(()=>lastList(page)).toBe('2026-09-04');await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-04');
 const next=async(...parts)=>{await page.evaluate(parts=>{window.now=new Date(...parts).valueOf();},parts);const count=(await lists(page)).length;await pageVisible(page,false);await pageVisible(page,true);await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(count+1);};
 await next(2026,8,6,8,0);expect(await lastList(page)).toBe('2026-09-04');await expect(page.locator('.date')).toHaveValue('2026-09-04');
 await page.getByRole('button',{name:'Today',exact:true}).click();await expect.poll(()=>lastList(page)).toBe('2026-09-06');
 await next(2026,8,7,8,0);expect(await lastList(page)).toBe('2026-09-07');await expect(page.locator('.date')).toHaveValue('2026-09-07');
});
test('the detection option takes a list of types, and a list is validated',async({page})=>{
 await autoCard(page,{detection:['vehicle','person'],auto_load:true});await expect(page.locator('.status')).toContainText('35 recordings');await expect(page.locator('.type')).toHaveText('Person, Vehicle');
 expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['vehicle','Vehicle'],['unclassified','Unclassified']]);
 expect(await page.locator('.types input:checked').evaluateAll(list=>list.map(box=>box.value))).toEqual(['person','vehicle']);
 await autoCard(page,{detection:['vehicle','ring'],auto_load:true});await expect(page.locator('.status')).toHaveText('No recordings of these types for this camera and day.');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await autoCard(page,{detection:['vehicle','ring'],auto_load:true});await expect(page.locator('.status')).toHaveText('Geen opnames van deze typen op deze dag voor deze camera.');await expect(page.locator('.type')).toHaveText('Voertuig, Aangebeld');
 await page.evaluate(()=>{card.ha.language='en';card.hass={...card.ha};});
 // An empty list shows all types. none chooses Unclassified, and a type named twice counts once.
 await autoCard(page,{detection:[],auto_load:true});await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.type')).toHaveText('All types');
 await autoCard(page,{detection:['none','pet','unclassified','pet'],auto_load:true});await expect(page.locator('.status')).toContainText('75 recordings');await expect(page.locator('.type')).toHaveText('Pet, Unclassified');
 // The same types in another order keep the chosen types. Other types choose them.
 await chooseTypes(page,'person');await expect(page.locator('.status')).toContainText('35 recordings');
 await page.evaluate(()=>card.setConfig({detection:['unclassified','pet'],auto_load:true}));await expect(page.locator('.type')).toHaveText('Person');
 await page.evaluate(()=>card.setConfig({detection:'pet',auto_load:true}));await expect(page.locator('.type')).toHaveText('Pet');await expect(page.locator('.status')).toContainText('15 recordings');
 for(const detection of [['person','cat'],[1],['Person'],[['person']],{},true,null,''])expect(await page.evaluate(detection=>{try{document.createElement('eufy-events-card').setConfig({detection});}catch(error){return error.message;}},detection)).toBe('detection must be a detection type such as person or motion, or a list of them');
});
test('a type list rebuilt when the day arrives keeps the keyboard focus on its type',async({page})=>{
 // The day arrives only after the focus is in the list.
 let arrive;const held=new Promise(resolve=>{arrive=resolve;});
 await page.route('**/api/eufy_viewer/events?**',async route=>{await held;await route.fulfill({json:{recordings:rows,complete:true}});});
 await autoCard(page,{detection:'pet'});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');
 await page.locator('.type').click();expect(await typeOptions(page)).toEqual([['','All types'],['pet','Pet']]);await page.locator('.types input[value="pet"]').focus();
 arrive();await expect(page.locator('.status')).toContainText('15 recordings');expect(await typeOptions(page)).toEqual([['','All types'],['person','Person'],['pet','Pet'],['unclassified','Unclassified']]);
 await expect(page.locator('.types')).toBeVisible();expect(await page.evaluate(()=>card.shadowRoot.activeElement?.value)).toBe('pet');
 await page.keyboard.press('Space');await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.type')).toHaveText('All types');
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
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await outage(page);await expect(page.locator('.event')).toHaveCount(0);await expect(page.locator('.pagination')).toBeHidden();await expect(page.locator('.status')).toContainText('No camera with available recordings');
 await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');await page.waitForTimeout(300);
 await expect(page.locator('.event')).toHaveCount(0);expect((await lists(page)).length).toBe(1);
 await autoCard(page);await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');
 await outage(page);await expect(page.locator('.event')).toHaveCount(0);await page.waitForTimeout(300);expect((await lists(page)).length).toBe(2);
 await page.evaluate(()=>{card.hass=fullHass;});await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(3);await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.event')).toHaveCount(12);
 await outage(page);await page.evaluate(()=>{card.hass=fullHass;});await page.waitForTimeout(1200);expect((await lists(page)).length).toBe(3);
 await pageVisible(page,false);await pageVisible(page,true);await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(4);
 await outage(page);await page.evaluate(()=>{card.hass=fullHass;});await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(5);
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
 await page.locator('.event').nth(1).click();await expect.poll(played).toEqual([`camera.front/${id(2)}`]);await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 await garden(true);
 await expect(page.locator('dialog:not(.confirm)')).not.toBeVisible();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.camera-name').nth(1)).toHaveText('Garden');
 expect(await page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length)).toBe(12);
 await page.locator('.event').nth(1).click();await expect.poll(played).toEqual([`camera.front/${id(2)}`,`camera.garden/${id(1)}`]);
});

test('a camera that leaves resets its camera filter, and a tap plays the tapped recording',async({page})=>{
 const id=i=>(i+1).toString(16).padStart(32,'0');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await chooseCameras(page,'camera.garden');await expect(page.locator('.status')).toContainText('52 recordings');await expect(page.locator('.camera-name').first()).toHaveText('Garden');await expect(page.locator('.preview img')).toHaveCount(12);await expect.poll(()=>page.evaluate(()=>card.active)).toBe(false);
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.camera')).toHaveText('All cameras');await expect(page.locator('.status')).toContainText('53 recordings');await expect(page.locator('.camera-name')).toHaveText(Array(12).fill('Front'));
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
 await page.locator('.event').first().click();await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).not.toBeVisible();
 // Stands in for a play job that has not settled after the player closed, so active is still set.
 await page.evaluate(()=>{card.active=true;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect(page.locator('.status')).toContainText('53 recordings');
});

// Fakes the browser clock at a local date and time. A card created afterwards starts at that day.
const fakeNow=(page,...parts)=>page.evaluate(parts=>{const Real=window.RealDate??=Date;window.now=new Real(...parts).valueOf();window.Date=class extends Real{constructor(...args){super(...(args.length?args:[window.now]));}static now(){return window.now;}};},parts);
const prevDay=page=>page.getByRole('button',{name:'Previous day',exact:true}),nextDay=page=>page.getByRole('button',{name:'Next day',exact:true});
const lastList=page=>lists(page).then(dates=>dates.at(-1));
// Taps an arrow several times in one browser task, so every tap lands inside the wait on a slow runner too.
const tapArrow=(page,selector,times)=>page.evaluate(([selector,times])=>{for(let n=0;n<times;n++)card.shadowRoot.querySelector(selector).click();},[selector,times]);

test('calendar dropdowns browse month and year without changing the day until a tap',async({page})=>{
 await fakeNow(page,2026,9,27,12,0);await autoCard(page,{});
 await page.setViewportSize({width:320,height:680});
 await page.locator('summary').click();
 const year=page.getByRole('combobox',{name:'Year',exact:true});
 const month=page.getByRole('combobox',{name:'Month',exact:true});
 await expect(page.locator('.calendar input')).toHaveCount(0);
 await expect(month.locator('option')).toHaveCount(12);
 await expect(month.locator('option:checked')).toHaveText('October');
 await expect(year).toHaveValue('2026');
 const period=page.locator('.calendar-period');
 expect(await period.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await month.selectOption('2026-02');await expect(page.locator('.day')).toHaveCount(28);
 await year.selectOption('2024');await expect(month).toHaveValue('2024-02');
 await expect(page.locator('.day')).toHaveCount(29);
 await expect.poll(()=>page.evaluate(()=>urls.at(-1))).toContain('month=2024-02');
 await expect(page.locator('.date')).toHaveValue('2026-10-27');
 expect(await lists(page)).toEqual([]);
 await page.getByRole('button',{name:'2024-02-29',exact:true}).click();
 await expect.poll(()=>lastList(page)).toBe('2024-02-29');
 await expect(page.locator('.date')).toHaveValue('2024-02-29');
 await expect(page.locator('.day.chosen')).toHaveText('29');
});

test('calendar dropdowns gain the new year on reopen and on a HA update without moving the selected month',async({page})=>{
 await fakeNow(page,2026,11,31,23,58);await autoCard(page,{});
 await page.locator('summary').click();await chooseMonth(page,'2026-07');
 await page.locator('summary').click();
 await fakeNow(page,2027,0,1,0,1);
 await page.locator('summary').click();
 const year=page.locator('.year');
 await expect(year.locator('option[value="2027"]')).toHaveCount(1,{timeout:1500});
 await expect(year).toHaveValue('2026');
 await expect(page.locator('.month')).toHaveValue('2026-07');
 const requests=await page.evaluate(()=>urls.length);
 await fakeNow(page,2028,0,1,0,1);
 await page.evaluate(()=>{card.hass={...card.ha};});
 await expect(year.locator('option[value="2028"]')).toHaveCount(1);
 await expect(page.locator('.month')).toHaveValue('2026-07');
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
});

test('calendar dropdowns use the HA language even when no cameras are available',async({page})=>{
 await fakeNow(page,2026,2,14,9,0);await autoCard(page,{});
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,language:'nl',states:{}};});
 await page.locator('summary').click();
 const month=page.getByRole('combobox',{name:'Maand',exact:true});
 await expect(month.locator('option:checked')).toHaveText('maart',{timeout:1500});
 await page.evaluate(()=>{card.hass={...fullHass,language:'nl'};});
 await expect(month.locator('option:checked')).toHaveText('maart');
});

test('calendar dropdowns keep selection, marks and focus across a language change',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);await autoCard(page,{});
 await page.locator('summary').click();await expect(page.locator('.day.marked')).toHaveCount(2);
 await page.locator('.month').focus();
 const requests=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 const month=page.getByRole('combobox',{name:'Maand',exact:true});
 await expect(month).toBeFocused();
 await expect(month.locator('option:checked')).toHaveText('september');
 await expect(page.getByRole('combobox',{name:'Jaar',exact:true})).toHaveValue('2026');
 await expect(page.locator('.day.marked')).toHaveCount(2);
 expect(await page.evaluate(()=>urls.length)).toBe(requests);
 await month.selectOption('2026-07');await expect(month.locator('option:checked')).toHaveText('juli');
 await expect(page.locator('.day.marked')).toHaveCount(0);
 await expect(page.locator('.day')).toHaveCount(31);
});

// #358: previous and next day arrows next to the date.
test('day arrows step one calendar day across a month and a year, sync the month and load it like a date change',async({page})=>{
 await fakeNow(page,2026,8,1,9,0);await autoCard(page,{});
 await expect(page.locator('.date')).toHaveValue('2026-09-01');await expect(nextDay(page)).toBeDisabled();await expect(prevDay(page)).toBeEnabled();
 await page.locator('summary').click();await expect(page.locator('.marked')).toHaveCount(2);await expect(page.locator('.day.chosen')).toHaveText('1');
 // Another month closes the open calendar, because its marks belong to the old month.
 await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('2026-08-31');await expect(page.locator('.month')).toHaveValue('2026-08');await expect(page.locator('details')).not.toHaveAttribute('open');
 await expect(page.locator('.status')).toContainText('105 recordings · 2026-08-31');expect(await lists(page)).toEqual(['2026-08-31']);await expect(nextDay(page)).toBeEnabled();
 // The same month keeps the calendar open and marks the new day.
 await page.locator('summary').click();await expect(page.locator('.day.chosen')).toHaveText('31');await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');
 await prevDay(page).click();await expect(page.locator('details')).toHaveAttribute('open','');await expect(page.locator('.day.chosen')).toHaveText('30');await expect.poll(()=>lastList(page)).toBe('2026-08-30');
 await tapArrow(page,'.day-next',2);await expect(page.locator('.date')).toHaveValue('2026-09-01');await expect(page.locator('.month')).toHaveValue('2026-09');await expect(page.locator('details')).not.toHaveAttribute('open');await expect(nextDay(page)).toBeDisabled();
 await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-01');expect(await lists(page)).toEqual(['2026-08-31','2026-08-30','2026-09-01']);
 await page.locator('.date').fill('2026-01-01');await expect.poll(()=>lastList(page)).toBe('2026-01-01');
 await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('2025-12-31');await expect(page.locator('.month')).toHaveValue('2025-12');await expect.poll(()=>lastList(page)).toBe('2025-12-31');await expect(page.locator('.status')).toContainText('105 recordings · 2025-12-31');
 await page.locator('.date').fill('0100-01-01');await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('0099-12-31');await expect.poll(()=>lastList(page)).toBe('0099-12-31');
});

test('the next day stops at the browser today, which follows the clock, while the date picker keeps later days',async({page})=>{
 await fakeNow(page,2026,8,5,23,59);await autoCard(page,{});
 await expect(nextDay(page)).toBeDisabled();
 await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('2026-09-04');await expect(nextDay(page)).toBeEnabled();
 await nextDay(page).click();await expect(page.locator('.date')).toHaveValue('2026-09-05');await expect(nextDay(page)).toBeDisabled();
 // After midnight a Home Assistant update enables the next day.
 await page.evaluate(()=>{window.now=new Date(2026,8,6,0,1).valueOf();card.hass={...card.ha};});await expect(nextDay(page)).toBeEnabled();
 // The date input has no maximum. A later day disables the next day, and a step past today sends nothing.
 await page.locator('.date').fill('2026-09-10');await expect.poll(()=>lastList(page)).toBe('2026-09-10');await expect(nextDay(page)).toBeDisabled();expect(await page.locator('.date').getAttribute('max')).toBeNull();
 const count=(await lists(page)).length;await page.evaluate(()=>card.step(1));await page.waitForTimeout(900);
 expect((await lists(page)).length).toBe(count);await expect(page.locator('.date')).toHaveValue('2026-09-10');
 await prevDay(page).click();await expect(page.locator('.date')).toHaveValue('2026-09-09');await expect(nextDay(page)).toBeDisabled();
 // A five-digit year is later than today, and no step goes before the year 1.
 const setDate=value=>page.evaluate(value=>{const input=card.shadowRoot.querySelector('.date');input.value=value;input.dispatchEvent(new Event('change'));},value);
 await setDate('10000-01-01');await expect(page.locator('.date')).toHaveValue('10000-01-01');await expect(nextDay(page)).toBeDisabled();
 await setDate('0001-01-01');await expect(prevDay(page)).toBeDisabled();await page.evaluate(()=>card.step(-1));await expect(page.locator('.date')).toHaveValue('0001-01-01');await expect(nextDay(page)).toBeEnabled();
});

test.describe('in a time zone with daylight saving time',()=>{
 test.use({timezoneId:'Europe/Amsterdam'});
 test('day arrows step one calendar day across both daylight saving changes',async({page})=>{
  await fakeNow(page,2026,10,15,12,0);await autoCard(page,{});
  expect(await page.evaluate(()=>[new Date(2026,9,24,12).getTimezoneOffset()-new Date(2026,9,25,12).getTimezoneOffset(),new Date(2026,2,28,12).getTimezoneOffset()-new Date(2026,2,29,12).getTimezoneOffset()])).toEqual([-60,60]);
  for(const [start,arrow,expected] of [['2026-10-26',prevDay,['2026-10-25','2026-10-24']],['2026-10-24',nextDay,['2026-10-25','2026-10-26']],['2026-03-30',prevDay,['2026-03-29','2026-03-28']],['2026-03-28',nextDay,['2026-03-29','2026-03-30']]]){
   await page.locator('.date').fill(start);await expect.poll(()=>lastList(page)).toBe(start);
   for(const date of expected){await arrow(page).click();await expect(page.locator('.date')).toHaveValue(date);}
   await expect.poll(()=>lastList(page)).toBe(expected.at(-1));await expect(page.locator('.status')).toContainText(`105 recordings · ${expected.at(-1)}`);
  }
 });
});

test('rapid day arrow clicks show the loading day at once and send one list request for the last day',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);await autoCard(page,{});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);
 await tapArrow(page,'.day-prev',4);
 await expect(page.locator('.date')).toHaveValue('2026-09-01');await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(page.locator('.event')).toHaveCount(0);
 await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-01');await page.waitForTimeout(900);
 expect(await lists(page)).toEqual(['2026-09-05','2026-09-01']);
});

test('day arrows have English and Dutch names and titles, outside the date label',async({page})=>{
 await expect(prevDay(page)).toHaveAttribute('title','Previous day');await expect(nextDay(page)).toHaveAttribute('title','Next day');
 await page.evaluate(()=>{card.ha.language='nl';card.hass={...card.ha};});
 await expect(page.getByRole('button',{name:'Vorige dag',exact:true})).toHaveAttribute('title','Vorige dag');await expect(page.getByRole('button',{name:'Volgende dag',exact:true})).toHaveAttribute('title','Volgende dag');
 expect(await page.locator('.day-nav label').evaluate(label=>[label.control?.className,label.querySelectorAll('button').length])).toEqual(['date',0]);
});

test('auto_load keeps a day chosen with the arrows when the page returns, and follows today again from today',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);await autoCard(page);await expect.poll(()=>lists(page)).toEqual(['2026-09-05']);
 await prevDay(page).click();await expect.poll(()=>lists(page)).toEqual(['2026-09-05','2026-09-04']);await expect(page.locator('.status')).toContainText('105 recordings');
 await page.evaluate(()=>{window.now=new Date(2026,8,6,8,0).valueOf();});await pageVisible(page,false);await pageVisible(page,true);
 await expect.poll(()=>lists(page)).toEqual(['2026-09-05','2026-09-04','2026-09-04']);
 await nextDay(page).click();await expect.poll(()=>lastList(page)).toBe('2026-09-05');await expect(page.locator('.status')).toContainText('105 recordings');
 await pageVisible(page,false);await pageVisible(page,true);await expect.poll(()=>lastList(page)).toBe('2026-09-06');await expect(page.locator('.date')).toHaveValue('2026-09-06');
});

// #359: with auto_load, Show recordings shows only when the card asks for a new load.
const show=page=>page.locator('.show');
const slowList=page=>page.route('**/api/eufy_viewer/events?**',async route=>{if(new URL(route.request().url()).searchParams.has('date'))await new Promise(resolve=>setTimeout(resolve,600));await route.fallback().catch(()=>{});});
test('auto_load hides Show recordings while a load runs and after it succeeded',async({page})=>{
 await slowList(page);
 await autoCard(page);await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(show(page)).toBeHidden();
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);await expect(show(page)).toBeHidden();
 await prevDay(page).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(show(page)).toBeHidden();
 await expect.poll(()=>lists(page).then(dates=>dates.length)).toBe(2);await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeHidden();
});

test('auto_load shows Show recordings after each kind of failed load, and a tap loads again',async({page})=>{
 let failure;
 await page.route('**/api/eufy_viewer/events?**',route=>!failure||!new URL(route.request().url()).searchParams.has('date')?route.fallback():failure==='network'?route.abort():route.fulfill({status:failure==='history_incomplete'?503:409,json:{error:failure}}));
 for(const [code,text] of [['history_incomplete','The complete day could not be confirmed. Try again.'],['live_busy','Close live viewers before loading recordings.'],['live_stopping','The previous live session is still stopping. Try again shortly.'],['recording_busy','Another recording is being prepared. Try again shortly.'],['network','Recordings unavailable. Load the date again.']]){
  failure=code;await autoCard(page);await expect(page.locator('.status')).toHaveText(text);await expect(show(page)).toBeVisible();await expect(show(page)).toBeEnabled();
  failure=undefined;await show(page).click();await expect(show(page)).toBeHidden();await expect(page.locator('.status')).toContainText('105 recordings');
 }
});

test('auto_load shows Show recordings after a stop, also during a day arrow wait, and a tap continues',async({page})=>{
 await page.evaluate(()=>{window.held=0;window.free=false;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')&&!window.free?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);});
 await autoCard(page);await expect.poll(()=>page.evaluate(()=>held)).toBe(1);await expect(show(page)).toBeHidden();
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(show(page)).toBeVisible();
 await page.evaluate(()=>{window.free=true;});await show(page).click();await expect(show(page)).toBeHidden();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);
 const count=(await lists(page)).length;await prevDay(page).click();await expect(show(page)).toBeHidden();await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(show(page)).toBeVisible();await page.waitForTimeout(900);expect((await lists(page)).length).toBe(count);
});

test('auto_load shows Show recordings after an expired recording link or a playback error that asks to load the date again, not after one that a tap on the tile retries',async({page})=>{
 let playback='recording_busy',thumbnail;
 await page.route('**/recordings/**/playback?**',route=>playback==='gateway'?route.fulfill({status:502,body:'HomeBase recording request failed'}):route.fulfill({status:playback==='recording_busy'?409:410,json:{error:playback}}));
 await page.route('**/thumbnail',route=>thumbnail?route.fulfill({status:410,json:{error:thumbnail}}):route.fallback());
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);await expect(show(page)).toBeHidden();
 await page.locator('.event').first().click();await expect(page.locator('.player-status')).toHaveText('Another recording is being prepared. Try again shortly.');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(show(page)).toBeHidden();
 playback='recording_expired';await page.locator('.event').first().click();await expect(page.locator('.player-status')).toHaveText('Recording link expired. Load the date again.');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.status')).toHaveText('Recording link expired. Load the date again.');await expect(show(page)).toBeVisible();
 await show(page).click();await expect(show(page)).toBeHidden();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);
 playback='gateway';await page.locator('.event').first().click();await expect(page.locator('.player-status')).toHaveText('Recordings unavailable. Load the date again.');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(show(page)).toBeVisible();
 await show(page).click();await expect(show(page)).toBeHidden();await expect(page.locator('.preview img')).toHaveCount(12);
 // Previews of the next page whose links expired offer the button too.
 thumbnail='recording_expired';await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.preview').first()).toHaveText('No preview available');await expect(show(page)).toBeVisible();await expect(page.locator('.status')).toContainText('105 recordings');
});

test('auto_load shows Show recordings when an outage cleared the day, until a load runs again',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeHidden();
 // The first outage of a trigger: the button shows, disabled, until the automatic load on return hides it.
 await outage(page);await expect(page.locator('.status')).toContainText('No camera with available recordings');await expect(show(page)).toBeVisible();await expect(show(page)).toBeDisabled();
 await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeHidden();
 // A second outage of the same trigger loads nothing on return, so the button stays to load the day.
 await outage(page);await page.evaluate(()=>{card.hass=fullHass;});await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');await expect(show(page)).toBeVisible();await expect(show(page)).toBeEnabled();
 await page.waitForTimeout(300);expect((await lists(page)).length).toBe(2);
 await show(page).click();await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeHidden();
});

test('auto_load shows Show recordings when the calendar cancels the day list or its previews',async({page})=>{
 await slowList(page);
 await autoCard(page);await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(show(page)).toBeHidden();
 await page.locator('summary').click();await expect(show(page)).toBeVisible();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');
 await page.locator('summary').click();
 await page.evaluate(()=>{window.held=0;const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((_resolve,reject)=>{held++;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):original(path,init);});
 await show(page).click();await expect.poll(()=>page.evaluate(()=>held)).toBe(1);await expect(show(page)).toBeHidden();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.locator('summary').click();await expect(show(page)).toBeVisible();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');
});

test('a day arrow followed by the calendar within the wait stops the day without a request',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);await autoCard(page,{});
 await prevDay(page).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');await page.locator('summary').click();
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');
 await page.waitForTimeout(900);expect(await lists(page)).toEqual([]);await expect(show(page)).toBeVisible();
});

// Holds every request whose path contains match until it is aborted, and logs when each one starts and aborts.
const holdRequests=(page,match)=>page.evaluate(match=>{window.log=[];const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.includes(match)?new Promise((_resolve,reject)=>{const entry={start:performance.now()};log.push(entry);init.signal.addEventListener('abort',()=>{entry.abort=performance.now();reject(new DOMException('Aborted','AbortError'));});}):original(path,init);},match);
// The time from the abort of the first held request to the start of the second.
const settleGap=async page=>{await expect.poll(()=>page.evaluate(()=>log.length)).toBe(2);return page.evaluate(()=>log[1].start-log[0].abort);};
test('a stop during the settle wait keeps the 750 ms settle for the cancelled day list',async({page})=>{
 await holdRequests(page,'&date=');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect.poll(()=>page.evaluate(()=>log.length)).toBe(1);
 await page.evaluate(async()=>{const q=s=>card.shadowRoot.querySelector(s),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));q('.day-prev').click();await pause(100);window.dispatchEvent(new Event('pagehide'));await pause(50);q('.show').click();});
 await expect(page.locator('.status')).toHaveText('Loading recordings…');
 expect(await settleGap(page)).toBeGreaterThanOrEqual(740);
});
test('closing the player during the settle wait keeps the 750 ms settle for the cancelled playback',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await holdRequests(page,'/playback?');
 await page.locator('.event').first().click();await expect.poll(()=>page.evaluate(()=>log.length)).toBe(1);
 await page.evaluate(async()=>{const q=s=>card.shadowRoot.querySelector(s),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));q('.next').click();await pause(100);q('.player-bar .close').click();await pause(50);card.shadowRoot.querySelectorAll('.event')[2].click();});
 await expect(page.locator('.player-status')).toHaveText('Preparing recording…');
 expect(await settleGap(page)).toBeGreaterThanOrEqual(740);
});

test('a keyboard tap on Show recordings or a day arrow that hides or disables it keeps the focus in the card',async({page})=>{
 let failed=false;
 await page.route('**/api/eufy_viewer/events?**',route=>{if(failed||!new URL(route.request().url()).searchParams.has('date'))return route.fallback();failed=true;return route.fulfill({status:503,json:{error:'history_incomplete'}});});
 await autoCard(page);await expect(page.locator('.status')).toHaveText('The complete day could not be confirmed. Try again.');
 await page.evaluate(()=>{window.focusText=[];card.shadowRoot.querySelector('.status').addEventListener('focus',e=>focusText.push(e.target.textContent));});
 await show(page).focus();await page.keyboard.press('Enter');await expect(show(page)).toBeHidden();await expect(page.locator('.status')).toContainText('105 recordings');
 expect(await page.evaluate(()=>[card.shadowRoot.activeElement?.className,focusText])).toEqual(['status',['Loading recordings…']]);
 expect(await page.locator('.status').evaluate(e=>getComputedStyle(e).outlineStyle)).toBe('solid');
 // Next key presses on the focused status load nothing else.
 const count=(await lists(page)).length;for(const key of ['Enter','ArrowDown',' '])await page.keyboard.press(key);await page.waitForTimeout(900);expect((await lists(page)).length).toBe(count);await expect(page.locator('.date')).toHaveValue(await page.evaluate(()=>card.today()));
 // The next day button that reaches today disables itself and hands the focus to the status too.
 await prevDay(page).focus();await page.keyboard.press('Enter');await expect(nextDay(page)).toBeEnabled();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.evaluate(()=>{focusText.length=0;});await nextDay(page).focus();await page.keyboard.press('Enter');await expect(nextDay(page)).toBeDisabled();
 expect(await page.evaluate(()=>[card.shadowRoot.activeElement?.className,focusText])).toEqual(['status',['Loading recordings…']]);await expect(page.locator('.status')).toContainText('105 recordings');
 // Arrows that every camera leaving disables hand the focus to the status with its new text.
 await page.evaluate(()=>{focusText.length=0;});await prevDay(page).focus();await outage(page);
 expect(await page.evaluate(()=>[card.shadowRoot.activeElement?.className,focusText])).toEqual(['status',['No camera with available recordings. See the camera card for the reason.']]);
});

test('without auto_load Show recordings stays visible, and an edit that adds auto_load hides it only after a load',async({page})=>{
 await slowList(page);
 await expect(show(page)).toBeVisible();
 await show(page).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(show(page)).toBeVisible();
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeVisible();
 await prevDay(page).click();await expect(page.locator('.status')).toHaveText('Loading recordings…');await expect(show(page)).toBeVisible();await expect(page.locator('.status')).toContainText('105 recordings');await expect(show(page)).toBeVisible();
 await expect(page.locator('.preview img')).toHaveCount(12);await expect.poll(()=>page.evaluate(()=>card.active)).toBe(false);
 await page.evaluate(()=>card.setConfig({auto_load:true}));await expect(show(page)).toBeHidden();
 await page.evaluate(()=>card.setConfig({}));await expect(show(page)).toBeVisible();
 // A card that never loaded has no automatic load armed after the edit, so it keeps the button.
 await autoCard(page,{});await expect.poll(()=>page.evaluate(()=>card.inView)).toBe(true);
 await page.evaluate(()=>card.setConfig({auto_load:true}));await expect(show(page)).toBeVisible();await expect(page.locator('.status')).toHaveText('Choose a day to view existing HomeBase recordings.');
});

test('a day arrow while the calendar month still loads closes the calendar, and opening it again loads the month',async({page})=>{
 let slow=true;
 await page.route('**/api/eufy_viewer/events?**',async route=>{if(slow&&new URL(route.request().url()).searchParams.has('month'))await new Promise(resolve=>setTimeout(resolve,1500));await route.fallback().catch(()=>{});});
 await fakeNow(page,2026,8,5,12,0);await autoCard(page,{});
 // A tap in the calendar keeps it open, as before.
 await page.locator('summary').click();await expect(page.locator('.legend')).toHaveText('Loading recordings…');
 await page.getByRole('button',{name:'2026-09-03',exact:true}).click();await expect(page.locator('details')).toHaveAttribute('open','');await expect(page.locator('.day.chosen')).toHaveText('3');await expect.poll(()=>lastList(page)).toBe('2026-09-03');
 await page.locator('summary').click();await expect(page.locator('details')).not.toHaveAttribute('open');await page.locator('.date').fill('2026-09-05');await expect.poll(()=>lastList(page)).toBe('2026-09-05');
 await page.locator('summary').click();await expect(page.locator('.legend')).toHaveText('Loading recordings…');
 await prevDay(page).click();await expect(page.locator('details')).not.toHaveAttribute('open');await expect(page.locator('.status')).toContainText('105 recordings · 2026-09-04');
 slow=false;await page.locator('summary').click();await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');await expect(page.locator('.marked')).toHaveCount(2);await expect(page.locator('.day.chosen')).toHaveText('4');
 // A calendar that could not load its days stays open as a day grid.
 await page.route('**/api/eufy_viewer/events?**',route=>new URL(route.request().url()).searchParams.has('month')?route.fulfill({status:403,json:{}}):route.fallback());
 await chooseMonth(page,'2026-08');await expect(page.locator('.legend')).toHaveText('Recording days unavailable for this user or HomeBase.');
 await page.getByRole('button',{name:'2026-08-31',exact:true}).click();await expect(page.locator('details')).toHaveAttribute('open','');await expect(page.locator('.day.chosen')).toHaveText('31');
 await prevDay(page).click();await expect(page.locator('details')).toHaveAttribute('open','');await expect(page.locator('.day.chosen')).toHaveText('30');await expect.poll(()=>lastList(page)).toBe('2026-08-30');
});

test('auto_load that follows today into a new month closes the open calendar of the old month',async({page})=>{
 await fakeNow(page,2026,8,30,22,0);await autoCard(page);await expect.poll(()=>lists(page)).toEqual(['2026-09-30']);await expect(page.locator('.status')).toContainText('105 recordings');
 await page.locator('summary').click();await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');await expect(page.locator('.day.chosen')).toHaveText('30');
 await page.evaluate(()=>{window.now=new Date(2026,9,1,8,0).valueOf();});await pageVisible(page,false);await pageVisible(page,true);
 await expect.poll(()=>lastList(page)).toBe('2026-10-01');await expect(page.locator('.month')).toHaveValue('2026-10');await expect(page.locator('details')).not.toHaveAttribute('open');
});

// #432: a recording link, as from a phone alert. The front camera has serial FRONT1, and Home Assistant runs in Amsterdam, two hours ahead of UTC on 5 September.
const linkHass=page=>page.evaluate(()=>{const states=card.ha.states,front=states['camera.front'];card.hass={...card.ha,config:{time_zone:'Europe/Amsterdam'},states:{...states,'camera.front':{...front,attributes:{...front.attributes,serial:'FRONT1'}}}};});
// Home Assistant opens the view at this address and announces it, as it does for a link it navigates to.
const openLink=(page,search)=>page.evaluate(search=>{history.pushState(null,'',`/cameras${search}`);window.dispatchEvent(new CustomEvent('location-changed'));},search);
const thumbnails=page=>page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length);
const playbacks=page=>page.evaluate(()=>urls.filter(u=>u.includes('/playback?')).map(u=>u.split('?')[0]));
// The front recording that started at 12:00:32 is the newest one that started at most 2 s after 12:00:30.
const linkedPlayback='/api/eufy_viewer/recordings/camera.front/00000000000000000000000000000021/playback';
test('a recording link plays the recording of its moment with only its camera ticked, and leaves the address',async({page})=>{
 await linkHass(page);
 // An unencoded + arrives as a space.
 await openLink(page,'?tab=1&eufy_play=FRONT1&eufy_at=2026-09-05T12:00:30+02:00');
 await expect(page.locator('dialog:not(.confirm)')).toBeVisible();
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:32 · Unclassified');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 expect(await playbacks(page)).toEqual([linkedPlayback]);
 expect(await page.evaluate(()=>location.pathname+location.search)).toBe('/cameras?tab=1');
 expect(await lists(page)).toEqual(['2026-09-05']);await expect(page.locator('.date')).toHaveValue('2026-09-05');
 await expect(page.locator('.camera .choice-value')).toHaveText('Front');await expect(page.locator('.type .choice-value')).toHaveText('All types');
 await expect(page.locator('.status')).toHaveText('53 recordings · 2026-09-05 · HomeBase time');
 // The previews wait until the player closes, so the recording starts first.
 expect(await thumbnails(page)).toBe(0);await expect(page.getByRole('button',{name:'Next recording',exact:true})).toBeEnabled();
 await page.getByRole('button',{name:'Close',exact:true}).click();
 await expect(page.locator('.preview img')).toHaveCount(12);expect(await thumbnails(page)).toBe(12);
 // A tile then plays as before, and closing it loads nothing more.
 await page.locator('.event').first().click();await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.getByRole('button',{name:'Close',exact:true}).click();await page.waitForTimeout(900);expect(await thumbnails(page)).toBe(12);
});
test('a recording link waits while its recording is not on the HomeBase yet, and plays it once it is there',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 let count=0;await page.route('**/api/eufy_viewer/events?**',route=>{count++;return route.fulfill({json:{recordings:count===1?rows.filter(r=>r.entity_id==='camera.garden'):rows,complete:true}});});
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10%3A00%3A30.000Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:30');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 await expect(page.locator('video')).toBeHidden();await expect(page.locator('.download')).toBeDisabled();
 await page.clock.runFor(13_000);expect(count).toBe(1);
 await page.clock.runFor(3_000);await expect.poll(()=>count).toBe(2);
 // The playback waits the 750 ms settle after the list request.
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:32 · Unclassified');expect(await playbacks(page)).toEqual([]);
 await page.clock.runFor(1_000);await expect.poll(()=>playbacks(page)).toEqual([linkedPlayback]);
});
test('a recording link stops looking five minutes after its moment and shows the day under the player',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 let count=0;await page.route('**/api/eufy_viewer/events?**',route=>{count++;return route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}});});
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 // Each check waits 15 s after the list before it, until 10:05:30.
 for(let i=0;i<40&&await page.locator('.player-status').textContent()!=='No recording of this camera at that moment.';i++){const before=count;await page.clock.runFor(15_000);await expect.poll(()=>count).toBe(before+1);await expect.poll(()=>page.locator('.player-status').textContent()).not.toBe('Loading recordings…');}
 const total=count;expect(total).toBeGreaterThanOrEqual(20);expect(total).toBeLessThanOrEqual(21);
 await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');
 await page.clock.runFor(60_000);expect(count).toBe(total);
});
test('an old recording link that finds no recording shows the day under the player without waiting, and its previews when the player closes',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T13:00:00%2B02:00');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
 await expect(page.locator('.status')).toHaveText('53 recordings · 2026-09-05 · HomeBase time');await expect(page.locator('.event')).toHaveCount(12);
 const before=await thumbnails(page);expect((await lists(page)).at(-1)).toBe('2026-09-05');expect(await playbacks(page)).toEqual([]);
 await page.waitForTimeout(300);expect(await thumbnails(page)).toBe(before);
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 await expect(page.locator('.preview img')).toHaveCount(12);await expect(page.locator('.status')).toHaveText('53 recordings · 2026-09-05 · HomeBase time');await expect(page.locator('.show')).toBeHidden();
});
test('closing the player while a recording link waits stops the load and offers Show recordings',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 let count=0;await page.route('**/api/eufy_viewer/events?**',route=>{count++;return route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}});});
 await autoCard(page);await expect.poll(()=>count).toBe(1);await expect(page.locator('.show')).toBeHidden();
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');expect(count).toBe(2);
 await page.keyboard.press('Escape');await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
 await page.clock.runFor(60_000);expect(count).toBe(2);
});
test('a recording link stays in the address for a card without its camera or inside the camera card, and the first card with its camera takes it',async({page})=>{
 const search='?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z';
 await linkHass(page);await page.evaluate(()=>{const ha=card.ha;card.setConfig({entities:['camera.garden']});card.hass=ha;});
 await openLink(page,search);
 await page.evaluate(()=>{window.inner=document.createElement('eufy-events-card');inner.setAttribute('embedded','');inner.setConfig({});inner.hass=card.ha;document.body.append(inner);});
 await page.waitForTimeout(300);
 expect(await page.evaluate(()=>[card,inner].map(c=>c.shadowRoot.querySelector('dialog').open))).toEqual([false,false]);
 expect(await page.evaluate(()=>location.search)).toBe(search);expect(await lists(page)).toEqual([]);
 await page.evaluate(()=>{for(const name of ['first','second']){const c=window[name]=document.createElement('eufy-events-card');c.setConfig({});c.hass=card.ha;}document.body.append(first,second);});
 await expect.poll(()=>page.evaluate(()=>[first,second].map(c=>c.shadowRoot.querySelector('dialog').open))).toEqual([true,false]);
 expect(await page.evaluate(()=>location.search)).toBe('');await expect.poll(()=>lists(page)).toEqual(['2026-09-05']);
});
test('a recording link names the camera by its entity too and waits for the camera',async({page})=>{
 await linkHass(page);await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.front'];window.fullHass=card.ha;card.hass={...card.ha,states};});
 await openLink(page,'?eufy_play=camera.front&eufy_at=2026-09-05T10:00:30Z');
 await page.waitForTimeout(300);await expect(page.locator('dialog:not(.confirm)')).toBeHidden();expect(await page.evaluate(()=>location.search)).not.toBe('');
 await page.evaluate(()=>{card.hass=fullHass;});
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:32 · Unclassified');await expect.poll(()=>playbacks(page)).toEqual([linkedPlayback]);
 expect(await page.evaluate(()=>location.search)).toBe('');
});
test('a recording link without a valid time names the problem and leaves the card as it was, also auto_load',async({page})=>{
 await page.evaluate(()=>history.pushState(null,'','/cameras?eufy_play=camera.front&eufy_at=yesterday'));
 const today=await page.evaluate(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;});
 await autoCard(page);
 await expect.poll(()=>lists(page)).toEqual([today]);await expect(page.locator('dialog:not(.confirm)')).toBeHidden();expect(await page.evaluate(()=>location.search)).toBe('');
 await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.show')).toBeHidden();
 await openLink(page,'?eufy_play=camera.front&eufy_at=2026-13-05T10:00:30Z');
 await expect(page.locator('.status')).toHaveText('This recording link has no valid time.');await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 expect(await lists(page)).toEqual([today]);await expect(page.locator('.camera .choice-value')).toHaveText('All cameras');
 // A link without eufy_at says the same and leaves the address.
 await page.evaluate(()=>{card.shadowRoot.querySelector('.status').textContent='';});await openLink(page,'?view=2&eufy_play=camera.front');
 await expect(page.locator('.status')).toHaveText('This recording link has no valid time.');expect(await page.evaluate(()=>location.search)).toBe('?view=2');expect(await lists(page)).toEqual([today]);
});
test('a recording link waits for the recording of its moment instead of playing the one before, which it takes only after the wait',async({page})=>{
 // The camera recorded 12:00:00 to 12:01:00, and records again from 12:01:05. The alert says 12:01:10.
 const before={id:'a'.repeat(32),entity_id:'camera.front',start:'2026-09-05T12:00:00',end:'2026-09-05T12:01:00',thumbnail:true,detections:['person']};
 const current={id:'b'.repeat(32),entity_id:'camera.front',start:'2026-09-05T12:01:05',end:'2026-09-05T12:02:05',thumbnail:true,detections:['person']};
 await page.clock.install({time:new Date('2026-09-05T10:01:15Z')});
 let listed=[before];await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:listed,complete:true}}));
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:01:10Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 listed=[before,current];await page.clock.runFor(16_000);
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:01:05 · Person');
 await page.clock.runFor(1_000);await expect.poll(()=>playbacks(page)).toEqual([`/api/eufy_viewer/recordings/camera.front/${'b'.repeat(32)}/playback`]);
 // After the wait, the moment may come up to 30 s after the end, as for the detection types. This link is older than the wait.
 await page.getByRole('button',{name:'Close',exact:true}).click();listed=[{...before,id:'d'.repeat(32),start:'2026-09-05T11:00:00',end:'2026-09-05T11:01:00'}];
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T09:01:10Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 11:00:00 · Person');
});
test('a recording link just after midnight finds the recording that started the day before',async({page})=>{
 const late={id:'c'.repeat(32),entity_id:'camera.front',start:'2026-09-05T23:59:55',end:'2026-09-06T00:00:55',thumbnail:true,detections:['person']};
 let newDay=[];await page.route('**/api/eufy_viewer/events?**',route=>{const date=new URL(route.request().url()).searchParams.get('date');return route.fulfill({json:{recordings:date==='2026-09-05'?[...rows,late]:newDay,complete:true}});});
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:00:03Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 23:59:55 · Person');
 await expect.poll(()=>playbacks(page)).toEqual([`/api/eufy_viewer/recordings/camera.front/${'c'.repeat(32)}/playback`]);
 expect(await lists(page)).toEqual(['2026-09-06','2026-09-05']);await expect(page.locator('.date')).toHaveValue('2026-09-05');
 await expect(page.locator('.status')).toHaveText('54 recordings · 2026-09-05 · HomeBase time');
 // Later in the day, or with a recording on the new day that started before the moment, the day before is not asked.
 await page.getByRole('button',{name:'Close',exact:true}).click();
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:10:00Z');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');expect((await lists(page)).slice(2)).toEqual(['2026-09-06']);
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 newDay=[{id:'f'.repeat(32),entity_id:'camera.front',start:'2026-09-06T00:00:10',end:'2026-09-06T00:01:10',thumbnail:true,detections:['person']}];
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:00:30Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-06 00:00:10 · Person');expect((await lists(page)).slice(3)).toEqual(['2026-09-06']);
 // A recording on the new day that started before the moment but does not match it still keeps the day before out.
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 newDay=[{id:'f'.repeat(32),entity_id:'camera.front',start:'2026-09-06T00:00:00',end:'2026-09-06T00:00:01',thumbnail:true}];
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:04:00Z');
 await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-06 00:04:00');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');expect((await lists(page)).slice(4)).toEqual(['2026-09-06']);
});
test('a recording link before a recording that is already on the HomeBase plays the nearest recording at once, up to 60 s away',async({page})=>{
 // As reported for a C220 without events: it recorded 22:11:36 to 22:11:58, and the links said 22:11:30 or 22:11:10.
 const clip={id:'e'.repeat(32),entity_id:'camera.front',start:'2026-09-05T22:11:36',end:'2026-09-05T22:11:58',thumbnail:true};
 await page.clock.install({time:new Date('2026-09-05T20:13:00Z')});
 let count=0;await page.route('**/api/eufy_viewer/events?**',route=>{count++;return route.fulfill({json:{recordings:[clip],complete:true}});});
 await linkHass(page);
 for(const [i,at] of ['20:11:30','20:11:10'].entries()){
  // Both links play the same recording, so the second waits for its own list first.
  await openLink(page,`?eufy_play=FRONT1&eufy_at=2026-09-05T${at}Z`);await page.clock.runFor(1_000);await expect.poll(()=>count).toBe(i+1);
  await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 22:11:36 · Unclassified');
  await page.clock.runFor(1_000);await expect.poll(()=>playbacks(page)).toHaveLength(i+1);
  await expect(page.locator('.player-status')).not.toHaveText('Waiting for the recording to finish…');
  await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 }
 expect(new Set(await playbacks(page))).toEqual(new Set([`/api/eufy_viewer/recordings/camera.front/${'e'.repeat(32)}/playback`]));
 // 66 s before the recording nothing is near enough. The later recording means none of the moment can still appear, so the card does not wait.
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T20:10:30Z');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
 await expect(page.locator('.status')).toHaveText('1 recordings · 2026-09-05 · HomeBase time');
 await page.clock.runFor(60_000);expect(count).toBe(3);expect(await playbacks(page)).toHaveLength(2);
});
test('between two recordings a link plays the one the detection types give it, else the nearer one once the later is there, and after the wait one up to 60 s before',async({page})=>{
 const earlier={id:'a'.repeat(32),entity_id:'camera.front',start:'2026-09-05T22:00:00',end:'2026-09-05T22:01:00',thumbnail:true,detections:['person']};
 const later={id:'b'.repeat(32),entity_id:'camera.front',start:'2026-09-05T22:01:50',end:'2026-09-05T22:02:50',thumbnail:true,detections:['vehicle']};
 await page.clock.install({time:new Date('2026-09-05T20:04:00Z')});
 let listed=[earlier,later];await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:listed,complete:true}}));
 await linkHass(page);
 const opens=async(at,title)=>{await openLink(page,`?eufy_play=FRONT1&eufy_at=2026-09-05T${at}Z`);await expect(page.locator('.player-title')).toHaveText(title);await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();};
 // 35 s after the earlier recording and 15 s before the later one.
 await opens('20:01:35','Front · 2026-09-05 22:01:50 · Vehicle');
 // Up to 30 s after a recording ended, the detection types give the moment to that recording, also with a nearer later one.
 listed=[earlier,{...later,start:'2026-09-05T22:01:30'}];await opens('20:01:25','Front · 2026-09-05 22:00:00 · Person');
 // Without a later recording the card waits while the camera may still record the moment. After the wait, a recording that ended up to 60 s before plays.
 listed=[earlier];await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T20:01:45Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 await page.clock.runFor(10*60_000);
 await opens('20:01:45','Front · 2026-09-05 22:00:00 · Person');
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T20:02:01Z');await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
});
test('a link just after midnight plays the nearer of the recordings on both days when neither covers its moment',async({page})=>{
 const old={id:'c'.repeat(32),entity_id:'camera.front',start:'2026-09-05T23:59:00',end:'2026-09-05T23:59:45',thumbnail:true,detections:['person']};
 let next={id:'f'.repeat(32),entity_id:'camera.front',start:'2026-09-06T00:00:58',end:'2026-09-06T00:01:30',thumbnail:true,detections:['pet']};
 await page.route('**/api/eufy_viewer/events?**',route=>{const date=new URL(route.request().url()).searchParams.get('date');return route.fulfill({json:{recordings:date==='2026-09-05'?[old]:[next],complete:true}});});
 await linkHass(page);
 // 00:00:20 is 35 s after the recording before midnight and 38 s before the one after it.
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:00:20Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 23:59:00 · Person');
 expect(await lists(page)).toEqual(['2026-09-06','2026-09-05']);await expect(page.locator('.date')).toHaveValue('2026-09-05');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();
 // 35 s after the one before and 35 s before the one after: a tie goes to the later recording, and the day stays.
 next={...next,start:'2026-09-06T00:00:55'};
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T22:00:20Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-06 00:00:55 · Pet');
 expect((await lists(page)).slice(2)).toEqual(['2026-09-06','2026-09-05']);await expect(page.locator('.date')).toHaveValue('2026-09-06');
 await expect(page.locator('.status')).toHaveText('1 recordings · 2026-09-06 · HomeBase time');
});
test('a recording the browser refuses to start with sound plays muted with Enable sound, and the next recording tries sound first',async({page})=>{
 // As the Home Assistant Android app after a phone alert: sound needs a tap, a muted start does not.
 // The autoplay attribute would start the video past this refusal, so the card's own play() calls decide.
 await page.evaluate(()=>{window.refuse='sound';const play=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){return refuse==='all'||refuse==='sound'&&!this.muted?Promise.reject(new DOMException('Refused','NotAllowedError')):play.call(this);};Object.defineProperty(HTMLMediaElement.prototype,'autoplay',{configurable:true,get:()=>false,set:()=>{}});});
 const video=page.locator('video'),sound=page.getByRole('button',{name:'Enable sound',exact:true}),status=page.locator('.player-status');
 const state=()=>video.evaluate(v=>({muted:v.muted,paused:v.paused}));
 await page.setViewportSize({width:390,height:844});
 // Each change of the status, and its text whenever it takes the focus.
 await page.evaluate(()=>{const status=card.shadowRoot.querySelector('.player-status');window.changes=0;window.focusTexts=[];new MutationObserver(list=>{changes+=list.length;}).observe(status,{childList:true,characterData:true,subtree:true});status.addEventListener('focus',()=>focusTexts.push(status.textContent));});
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);expect(await state()).toEqual({muted:true,paused:false});
 await expect(sound).toBeVisible();
 // The button leads the player bar, off the video, where Safari draws its own buttons. The bar stays within a phone screen. The status names the muted start for a screen reader.
 expect(await page.locator('.player-actions button:not([hidden])').evaluateAll(list=>list.map(b=>b.className))).toEqual(['sound','download','close']);
 expect(await page.locator('dialog:not(.confirm)').evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true);
 await expect(status).toHaveText('Playing without sound.');
 // Home Assistant updates the card at each state change. The muted status is not written again, so a screen reader says it once.
 const before=await page.evaluate(()=>changes);await page.evaluate(()=>{for(let i=0;i<5;i++)card.hass={...card.ha};});await video.evaluate(v=>new Promise(resolve=>{v.addEventListener('volumechange',()=>setTimeout(resolve),{once:true});v.volume=.5;}));expect(await page.evaluate(()=>changes)).toBe(before);
 // In Dutch the button and the status follow, and a tap clears the status in either language.
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});const geluid=page.getByRole('button',{name:'Geluid aan',exact:true});await expect(geluid).toBeVisible();await expect(status).toHaveText('Speelt af zonder geluid.');
 await geluid.click();await expect(geluid).toBeHidden();expect(await state()).toEqual({muted:false,paused:false});await expect(status).toHaveText('');
 await page.evaluate(()=>{card.hass={...card.ha,language:'en'};});
 // A keyboard tap turns the sound on and keeps playing. The focus moves to the video, and the status clears.
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect.poll(()=>playbacks(page)).toHaveLength(2);await expect(sound).toBeVisible();await expect(status).toHaveText('Playing without sound.');
 await sound.focus();await page.keyboard.press('Enter');await expect(sound).toBeHidden();expect(await state()).toEqual({muted:false,paused:false});await expect(status).toHaveText('');
 expect(await page.evaluate(()=>card.shadowRoot.activeElement?.tagName)).toBe('VIDEO');
 // The next recording tries sound first, and plays with it when the browser allows it.
 await page.evaluate(()=>{refuse='';});await page.getByRole('button',{name:'Next recording',exact:true}).click();
 await expect.poll(()=>playbacks(page)).toHaveLength(3);await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);expect(await state()).toEqual({muted:false,paused:false});await expect(sound).toBeHidden();
 await page.evaluate(()=>{refuse='sound';});await page.getByRole('button',{name:'Previous recording',exact:true}).click();
 await expect.poll(()=>playbacks(page)).toHaveLength(4);await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);expect(await state()).toEqual({muted:true,paused:false});await expect(sound).toBeVisible();await expect(status).toHaveText('Playing without sound.');
 // Sound turned on with the video's own controls hides the button, and a mute there afterwards is the user's: it stays for the next recording without the button.
 await video.evaluate(v=>{v.muted=false;});await expect(sound).toBeHidden();await expect(status).toHaveText('');await video.evaluate(v=>{v.muted=true;});await page.waitForTimeout(100);await expect(sound).toBeHidden();
 await page.getByRole('button',{name:'Next recording',exact:true}).click();
 await expect.poll(()=>playbacks(page)).toHaveLength(5);await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);expect(await state()).toEqual({muted:true,paused:false});await expect(sound).toBeHidden();
 // A browser that refuses a muted start too gets the sound back, so the video's own play button plays with sound.
 await video.evaluate(v=>{v.muted=false;});await page.evaluate(()=>{refuse='all';});await page.getByRole('button',{name:'Next recording',exact:true}).click();
 await expect.poll(()=>playbacks(page)).toHaveLength(6);await expect(page.locator('.player-status')).toHaveText('');await expect(video).toBeVisible();
 expect(await state()).toEqual({muted:false,paused:true});await expect(sound).toBeHidden();
 // A failure that hides the focused button hands its focus to the status once it names the failure. Home Assistant updates the card while the release of the failed recording is still on its way, which changes nothing until then.
 const failWhileUpdating=async()=>{
  let open;const held=new Promise(resolve=>{open=resolve;});const deletes=url=>url.pathname.startsWith('/api/eufy_viewer/playback/')&&!url.search;
  await page.route(deletes,async route=>{if(route.request().method()!=='DELETE')return route.fallback();await held;await route.fulfill({status:204}).catch(()=>{});});
  const count=await page.evaluate(()=>released.length);
  await sound.focus();await video.evaluate(v=>v.dispatchEvent(new Event('error')));
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(count+1);
  await page.evaluate(()=>{for(let i=0;i<3;i++)card.hass={...card.ha};});
  expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('sound');
  await page.keyboard.press('Enter');expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('sound');await expect(sound).toBeVisible();
  open();await page.unroute(deletes);
  await expect(status).toHaveText('Recordings unavailable. Load the date again.');await expect(sound).toBeHidden();
  expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('player-status');
 };
 await page.evaluate(()=>{refuse='sound';});await page.getByRole('button',{name:'Previous recording',exact:true}).click();await expect(sound).toBeVisible();
 await failWhileUpdating();
 // The status took the focus only once it named the failure.
 expect(await page.evaluate(()=>focusTexts)).toEqual(['Recordings unavailable. Load the date again.']);
 // A failure before the first frame, while Enable sound already shows during the preparation, does the same. The recording's video stays on its way until then.
 let release;const gate=new Promise(resolve=>{release=resolve;});const media=url=>url.pathname.startsWith('/api/eufy_viewer/playback/')&&url.searchParams.get('authSig')==='test';
 await page.route(media,async route=>{await gate;await route.abort().catch(()=>{});});
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(sound).toBeVisible();await expect(status).toHaveText('Preparing recording…');
 await failWhileUpdating();
 expect(await page.evaluate(()=>focusTexts)).toEqual(['Recordings unavailable. Load the date again.','Recordings unavailable. Load the date again.']);
 release();await page.unroute(media);
 // A failure after Enable sound, which handed the focus to the video, hands it to the status once it names the failure.
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(sound).toBeVisible();await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await sound.focus();await page.keyboard.press('Enter');await expect(sound).toBeHidden();expect(await page.evaluate(()=>card.shadowRoot.activeElement?.tagName)).toBe('VIDEO');
 await video.evaluate(v=>v.dispatchEvent(new Event('error')));await expect(status).toHaveText('Recordings unavailable. Load the date again.');
 expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('player-status');
 expect(await page.evaluate(()=>focusTexts)).toEqual(Array(3).fill('Recordings unavailable. Load the date again.'));
 // Closing the player hides the button with the video. Escape from the focused video returns the focus without a stop at the status.
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(sound).toBeVisible();
 await video.focus();await page.keyboard.press('Escape');await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(sound).toBeHidden();expect(await state()).toEqual({muted:false,paused:true});
 expect(await page.evaluate(()=>focusTexts)).toHaveLength(3);
});
test('a camera that leaves while a recording link waits or plays shows Stopped and offers Show recordings',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');
 await linkHass(page);await page.evaluate(()=>{window.fullHass=card.ha;});
 const leave=()=>page.evaluate(()=>{const states={...fullHass.states};delete states['camera.garden'];card.hass={...fullHass,states};});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await leave();
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
 // The day lists the other camera's recordings while the front camera still records.
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}}));
 await page.evaluate(()=>{card.hass=fullHass;});await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 await leave();
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
});
test('a page that hides after a recording link found nothing on an empty day keeps the status, with nothing to show again',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:[],complete:true}}));
 await autoCard(page);await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');await expect(page.locator('.show')).toBeHidden();
});
test('a recording link whose later check fails keeps no earlier list, so a camera that returns leaves the failure on screen',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 let fail=false;await page.route('**/api/eufy_viewer/events?**',route=>fail?route.fulfill({status:503,json:{error:'history_incomplete'}}):route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}}));
 await linkHass(page);await page.evaluate(()=>{window.withSide={...card.ha,states:{...card.ha.states,'camera.side':{state:'idle',attributes:{viewer_card:true,friendly_name:'Side'}}}};});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 fail=true;await page.clock.runFor(16_000);
 await expect(page.locator('.player-status')).toHaveText('The complete day could not be confirmed. Try again.');
 await page.evaluate(()=>{card.hass=withSide;});await page.clock.runFor(1_000);
 await expect(page.locator('.status')).toHaveText('The complete day could not be confirmed. Try again.');await expect(page.locator('.event')).toHaveCount(0);await expect(page.locator('.show')).toBeVisible();
});
test('a page that hides after a link found nothing for its camera keeps the status, and its camera that leaves then shows Stopped',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}}));
 await autoCard(page);await expect(page.locator('.status')).toContainText('52 recordings');
 await linkHass(page);await page.evaluate(()=>{window.fullHass=card.ha;});await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');await expect(page.locator('.show')).toBeHidden();
 // The garden recordings were never shown under the link, so the front camera leaving offers them.
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
 await page.evaluate(()=>{const states={...fullHass.states};delete states['camera.front'];card.hass={...fullHass,states};});
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
});
test('the camera of a linked recording that leaves while it plays shows Stopped and offers Show recordings',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.front'];card.hass={...card.ha,states};});
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
});
test('closing a waiting recording link drops the list of its earlier check, so a camera that returns shows nothing new',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:rows.filter(r=>r.entity_id==='camera.garden'),complete:true}}));
 await linkHass(page);await page.evaluate(()=>{window.withSide={...card.ha,states:{...card.ha.states,'camera.side':{state:'idle',attributes:{viewer_card:true,friendly_name:'Side'}}}};});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 await page.evaluate(()=>{card.hass=withSide;});await page.clock.runFor(1_000);
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.event')).toHaveCount(0);
});
test('a recording link whose day fails to load offers an administrator the diagnostics of its camera',async({page})=>{
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({status:503,json:{error:'history_incomplete'}}));
 await linkHass(page);await page.evaluate(()=>{window.ws=[];card.hass={...card.ha,user:{is_admin:true},callWS:async message=>{ws.push(message);return {config_entry_id:'entry1'};}};});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('The complete day could not be confirmed. Try again.');
 await page.locator('dialog .diagnostic-download').click();
 await expect.poll(()=>page.evaluate(()=>ws)).toEqual([{type:'config/entity_registry/get',entity_id:'camera.front'}]);
});
test('a page that hides while a linked recording plays stops it and offers Show recordings for the skipped previews',async({page})=>{
 await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);await expect(page.locator('.show')).toBeHidden();
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');await expect(page.locator('.show')).toBeVisible();
 await page.locator('.show').click();await expect(page.locator('.preview img')).toHaveCount(12);
});
test('a card of the view that Home Assistant leaves does not take the link of the new view',async({page})=>{
 await linkHass(page);
 await page.evaluate(()=>{history.pushState(null,'','/other?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');window.dispatchEvent(new CustomEvent('location-changed'));
  // Home Assistant shows the new view after the event, before the next frame.
  queueMicrotask(()=>{const ha=card.ha;window.old=card;card.remove();window.card=document.createElement('eufy-events-card');card.setConfig({});card.hass=ha;document.body.append(card);});});
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:32 · Unclassified');
 expect(await page.evaluate(()=>old.shadowRoot.querySelector('dialog').open)).toBe(false);expect(await lists(page)).toEqual(['2026-09-05']);
});
test('a camera that returns while a recording link waits keeps the wait, and one that returns while it plays loads the skipped previews',async({page})=>{
 await page.clock.install({time:new Date('2026-09-05T10:00:40Z')});
 const front=rows.filter(r=>r.entity_id==='camera.front');let listed=[];
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:listed,complete:true}}));
 await linkHass(page);await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.garden'];window.fullHass=card.ha;window.frontOnly={...card.ha,states};card.hass=frontOnly;});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 await page.evaluate(()=>{card.hass=fullHass;});
 await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');
 listed=rows;await page.clock.runFor(16_000);
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:32 · Unclassified');await page.clock.runFor(1_000);await expect.poll(()=>playbacks(page)).toEqual([linkedPlayback]);
 // Without the garden camera, an older link plays at once. The garden camera then returns and closes the player.
 await page.getByRole('button',{name:'Close',exact:true}).click();await page.evaluate(()=>{card.hass=frontOnly;});listed=[...front,{id:'e'.repeat(32),entity_id:'camera.front',start:'2026-09-05T11:50:00',end:'2026-09-05T11:51:00',thumbnail:true}];
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T09:50:30Z');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 11:50:00 · Unclassified');await page.clock.runFor(1_000);await expect.poll(()=>playbacks(page).then(p=>p.length)).toBe(2);
 await expect(page.locator('.preview img')).toHaveCount(0);
 await page.evaluate(()=>{card.hass=fullHass;});
 await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await page.clock.runFor(1_000);await expect(page.locator('.preview img')).toHaveCount(12);
});
test('the playback mode select replays no earlier recording while a recording link shows its result',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await page.locator('.event').nth(3).click();
 await expect.poll(()=>playbacks(page).then(p=>p.length)).toBe(1);await page.getByRole('button',{name:'Close',exact:true}).click();
 await linkHass(page);await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T11:00:00Z');
 await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
 await page.locator('.recording-mode').selectOption('native');await page.waitForTimeout(1200);
 expect((await playbacks(page)).length).toBe(1);await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
});
test.describe('in a browser in another time zone than Home Assistant',()=>{
 test.use({timezoneId:'Pacific/Auckland'});
 test('a recording link reads its moment in the Home Assistant zone, or in the browser zone without a valid one, and accepts an offset without a colon',async({page})=>{
  // 02:00 UTC on 6 September is 22:00 on 5 September in New York and 14:00 on 6 September in Auckland.
  await page.evaluate(()=>{const front=card.ha.states['camera.front'];window.zoned={...card.ha,config:{time_zone:'America/New_York'},states:{...card.ha.states,'camera.front':{...front,attributes:{...front.attributes,serial:'FRONT1'}}}};card.hass=zoned;});
  await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-06T02:00:00Z');
  await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 22:00:00');
  for(const config of [{},{time_zone:'Not/A_Zone'}]){
   await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('dialog:not(.confirm)')).toBeHidden();await page.evaluate(config=>{card.hass={...zoned,config};},config);
   await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-06T02:00:00%2B0000');
   await expect(page.locator('dialog:not(.confirm)')).toBeVisible();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-06 14:00:00');await expect(page.locator('.player-status')).toHaveText('No recording of this camera at that moment.');
  }
  await expect.poll(()=>lists(page)).toEqual(['2026-09-05','2026-09-06','2026-09-06']);
 });
});
// #499: Delete, for an administrator with a bridge that offers it.
const deleter=async(page,{admin=true,route=true,language='en'}={})=>{
 await page.evaluate(({admin,language})=>{const states=Object.fromEntries(Object.entries(card.ha.states).map(([id,state])=>[id,{...state,attributes:{...state.attributes,viewer_recording_delete:true}}]));card.hass={...card.ha,language,states,...(admin?{user:{is_admin:true}}:{})};},{admin,language});
 const deletes=[];
 if(route)await page.route('**/api/eufy_viewer/events/delete',async r=>{const body=JSON.parse(r.request().postData());deletes.push(body.recordings);await r.fulfill({json:{deleted:body.recordings.length}});});
 return deletes;
};
const tile=(page,n)=>page.locator('.event').nth(n);
/** A delete that answers when the spec releases it. */
const holdDelete=async(page,fail=false)=>{let release;const held=new Promise(resolve=>release=resolve);await page.route('**/api/eufy_viewer/events/delete',async r=>{await held;await r.fulfill(fail?{status:503,json:{error:'recording_delete_failed'}}:{json:{deleted:JSON.parse(r.request().postData()).recordings.length}});});return release;};
test('the heading and calendar can be hidden independently without losing date navigation (#519)',async({page})=>{
 await expect(page.locator('h2')).toHaveText('Events');
 await page.evaluate(()=>card.setConfig({show_title:false}));
 await expect(page.locator('h2')).toBeHidden();
 await page.locator('summary').click();
 await expect(page.locator('.day').first()).toBeVisible();
 await page.evaluate(()=>card.setConfig({title:'Garden',show_calendar:false}));
 await expect(page.getByRole('heading',{name:'Garden'})).toBeVisible();
 await expect(page.locator('details')).toBeHidden();
 await expect(page.locator('details')).toHaveJSProperty('open',false);
 await page.locator('.day-prev').click();
 await expect(page.locator('.status')).toContainText('105 recordings');
 expect(await page.evaluate(()=>urls.filter(url=>url.includes('month=')))).toHaveLength(1);
 await page.evaluate(()=>card.setConfig({}));
 await expect(page.locator('summary')).toBeVisible();
 await expect(page.locator('.month')).toBeHidden();
 for(const key of ['show_title','show_calendar','inline_select']){
  await expect(page.evaluate(key=>card.setConfig({[key]:'false'}),key)).rejects.toThrow(key+' must be true or false');
 }
});
test('inline Select saves space, wraps on phones and follows permissions and keyboard focus (#519)',async({page})=>{
 await deleter(page,{language:'nl'});
 await autoCard(page,{auto_load:true,layout:'list',show_title:false,show_calendar:false,inline_select:true});
 const select=page.getByRole('button',{name:'Selecteren',exact:true});
 await expect(select).toBeVisible();
 await expect(page.locator('h2')).toBeHidden();
 await expect(page.locator('summary')).toBeHidden();
 await expect(page.locator('.select-bar')).toBeHidden();
 const [filters,today,button]=await Promise.all(['.filters','.day-today','.select-toggle'].map(s=>page.locator(s).boundingBox()));
 expect(button.y+button.height).toBeCloseTo(today.y+today.height,0);
 expect(button.x+button.width).toBeCloseTo(filters.x+filters.width,0);
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 await select.press('Enter');
 await expect(page.locator('.select-cancel')).toBeFocused();
 await tile(page,0).click();
 await expect(page.locator('.select-count')).toHaveText('1 geselecteerd');
 await page.locator('.select-cancel').press('Enter');
 await expect(select).toBeFocused();
 await page.evaluate(()=>card.hass={...card.ha,user:{is_admin:false}});
 await expect(page.locator('.select-toggle')).toBeHidden();
 await expect(page.locator('.status')).toBeFocused();
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true}};card.setConfig({});});
 await expect(page.locator('.select-bar .select-toggle')).toBeVisible();
});
test('inline Select and Cancel stay in view with the calendar open (#519)',async({page})=>{
 await page.setViewportSize({width:900,height:390});
 await deleter(page);
 await autoCard(page,{auto_load:true,inline_select:true});
 const select=page.locator('.select-toggle'), cancel=page.locator('.select-cancel');
 await expect(select).toBeVisible();
 await page.locator('summary').click();
 await expect(page.locator('.day').first()).toBeVisible();
 await select.press('Enter');
 await expect(cancel).toBeFocused();
 await expect(cancel).toBeInViewport({ratio:1,timeout:1500});
 await page.keyboard.press('Enter');
 await expect(select).toBeFocused();
 await expect(select).toBeInViewport({ratio:1,timeout:1500});
});
test('an administrator selects recordings across pages, confirms, and the deleted recordings leave the list',async({page})=>{
 const deletes=await deleter(page);
 await page.evaluate(()=>{const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>{if(path.endsWith('/events/delete'))window.deleteInit=init;return original(path,init);};});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await expect(page.locator('.select-delete, .delete-selected')).toBeHidden();
 await page.getByRole('button',{name:'Select',exact:true}).click();
 await expect(page.locator('.select-count')).toHaveText('0 selected');await expect(page.locator('.delete-selected')).toBeDisabled();
 await expect(tile(page,0)).toHaveAttribute('aria-pressed','false');
 const ids=[await tile(page,0).getAttribute('data-id'),await tile(page,1).getAttribute('data-id')];
 await tile(page,0).click();await tile(page,1).click();await expect(tile(page,0)).toHaveAttribute('aria-pressed','true');await expect(page.locator('.select-count')).toHaveText('2 selected');
 // A tap while selecting plays nothing.
 await expect(page.locator('dialog:not(.confirm)').first()).not.toBeVisible();
 await page.getByRole('button',{name:'Next page',exact:true}).click();ids.push(await tile(page,0).getAttribute('data-id'));await tile(page,0).click();await expect(page.locator('.select-count')).toHaveText('3 selected');
 // Delete asks first, with Cancel focused. Cancel sends nothing and keeps the selection.
 await page.locator('.delete-selected').click();const confirm=page.locator('dialog.confirm');await expect(confirm).toBeVisible();
 await expect(page.locator('.confirm-title')).toHaveText('Delete 3 recordings?');await expect(page.locator('.confirm-text')).toContainText('cannot be restored');
 await expect(page.locator('.confirm-cancel')).toBeFocused();
 await page.locator('.confirm-cancel').click();await expect(confirm).not.toBeVisible();expect(deletes).toEqual([]);await expect(page.locator('.select-count')).toHaveText('3 selected');
 await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^3 deleted · 102 recordings/);
 expect(deletes).toEqual([ids.map(id=>({entity_id:rows.find(r=>r.id===id).entity_id,id}))]);
 // A sent delete has no abort signal, so no later action can recall it.
 expect(await page.evaluate(()=>window.deleteInit.signal)).toBeUndefined();
 for(const id of ids)await expect(page.locator(`.event[data-id="${id}"]`)).toHaveCount(0);
 // Selecting ended, so a tap plays again.
 await expect(page.getByRole('button',{name:'Select',exact:true})).toBeVisible();await expect(tile(page,0)).not.toHaveAttribute('aria-pressed',/.*/);
});
test('Select all selects every shown recording, a filter keeps only shown ones, and more than 100 go in parts of 100',async({page})=>{
 const deletes=await deleter(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await page.getByRole('button',{name:'Select all',exact:true}).click();
 await expect(page.locator('.select-count')).toHaveText('105 selected');await expect(page.locator('.select-all')).toHaveText('Select none');
 // A camera filter drops the recordings it hides from the selection.
 await chooseCameras(page,'camera.garden');await expect(page.locator('.select-count')).toHaveText('52 selected');
 await chooseCameras(page);await expect(page.locator('.select-count')).toHaveText('52 selected');
 await page.getByRole('button',{name:'Select all',exact:true}).click();await expect(page.locator('.select-count')).toHaveText('105 selected');
 await page.locator('.delete-selected').click();await expect(page.locator('.confirm-title')).toHaveText('Delete 105 recordings?');await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^105 deleted · No recordings/);
 expect(deletes.map(part=>part.length)).toEqual([100,5]);
 await expect(page.locator('.select-bar')).toBeHidden();
});
test('the player deletes the shown recording after confirmation and closes',async({page})=>{
 const deletes=await deleter(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 const id=await tile(page,0).getAttribute('data-id');await tile(page,0).click();
 const remove=page.locator('.delete-one');await expect(remove).toBeVisible();await expect(remove).toHaveAttribute('title','Delete this recording from the HomeBase');
 await remove.click();await expect(page.locator('.confirm-title')).toHaveText('Delete this recording?');
 // Escape closes the confirmation only, and the player stays open.
 await page.keyboard.press('Escape');await expect(page.locator('dialog.confirm')).not.toBeVisible();await expect(page.locator('dialog:not(.confirm)').first()).toBeVisible();expect(deletes).toEqual([]);
 await remove.click();await page.locator('.confirm-delete').click();
 await expect(page.locator('dialog:not(.confirm)').first()).not.toBeVisible();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 expect(deletes).toEqual([[{entity_id:rows.find(r=>r.id===id).entity_id,id}]]);await expect(page.locator(`.event[data-id="${id}"]`)).toHaveCount(0);
});
test('Delete is hidden for a user who is no administrator and for a bridge without delete, and speaks Dutch',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.event')).toHaveCount(12);
 await expect(page.locator('.select-bar')).toBeHidden();await tile(page,0).click();await expect(page.locator('.delete-one')).toBeHidden();await page.getByRole('button',{name:'Close',exact:true}).click();
 await deleter(page,{admin:false,route:false});await expect(page.locator('.select-bar')).toBeHidden();
 await page.evaluate(()=>{card.hass={...card.ha,user:{is_admin:true},states:{...card.ha.states,'camera.front':{...card.ha.states['camera.front'],attributes:{...card.ha.states['camera.front'].attributes,viewer_recording_delete:false}}}};});
 // Only the garden camera's recordings can be selected. A front door tile neither plays nor ticks while selecting.
 await page.getByRole('button',{name:'Select',exact:true}).click();await page.getByRole('button',{name:'Select all',exact:true}).click();await expect(page.locator('.select-count')).toHaveText('52 selected');
 await expect(page.locator('.event:disabled')).toHaveCount(6);
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await expect(page.locator('.select-count')).toHaveText('52 geselecteerd');await expect(page.locator('.delete-selected')).toHaveText('Verwijderen');await expect(page.locator('.select-cancel')).toHaveText('Annuleren');
 await page.locator('.select-cancel').click();await expect(page.getByRole('button',{name:'Selecteren',exact:true})).toBeFocused();
});
test('a failed delete loads the day again and names the failure, and a busy refusal says why',async({page})=>{
 await deleter(page,{route:false});
 let lists=0;await page.route('**/api/eufy_viewer/events?**',r=>{lists++;return r.fallback();});
 let answer={status:503,json:{error:'recording_delete_failed'}};await page.route('**/api/eufy_viewer/events/delete',r=>r.fulfill(answer));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');expect(lists).toBe(1);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^Not every recording could be deleted · 105 recordings/);expect(lists).toBe(2);
 answer={status:409,json:{error:'recording_busy'}};
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^Another recording is being prepared/);expect(lists).toBe(3);
 // A recording that changed or went since the list loaded deletes nothing.
 answer={status:410,json:{error:'recording_expired'}};
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^The list had changed, so nothing was deleted\. Check it and try again · 105 recordings/);expect(lists).toBe(4);
 // Any other refusal of the first request deleted nothing either.
 answer={status:503,json:{error:'capability_unavailable'}};
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^Nothing was deleted\. Try again · 105 recordings/);expect(lists).toBe(5);
});
test('a confirmed delete is sent when the user turns the page while previews load, and the next page shows its outcome',async({page})=>{
 const deletes=await deleter(page);
 // Previews take a while, so a job is active when the delete is confirmed.
 await page.evaluate(()=>{const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(original(path,init)),1500);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));});}):original(path,init);});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();const id=await tile(page,0).getAttribute('data-id');await tile(page,0).click();
 await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await page.getByRole('button',{name:'Next page',exact:true}).click();
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);expect(deletes).toEqual([[{entity_id:rows.find(r=>r.id===id).entity_id,id}]]);
 await expect(page.locator('.page-info')).toHaveText('2 / 9');
 // Select works again.
 await expect(page.getByRole('button',{name:'Select',exact:true})).toBeEnabled();
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await expect(page.locator('.delete-selected')).toBeEnabled();
});
test('a delete that fails while the user turns the page loads the day again and names the failure',async({page})=>{
 await deleter(page,{route:false});
 let lists=0;await page.route('**/api/eufy_viewer/events?**',r=>{lists++;return r.fallback();});
 let release;const answered=new Promise(resolve=>release=resolve);
 await page.route('**/api/eufy_viewer/events/delete',async r=>{await answered;await r.fulfill({status:503,json:{error:'recording_delete_failed'}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.getByRole('button',{name:'Next page',exact:true}).click();release();
 await expect(page.locator('.status')).toHaveText(/^Not every recording could be deleted · 105 recordings/);expect(lists).toBe(2);
 await expect(page.locator('.select-count')).toBeHidden();
});
/** Previews that take a while: a job stays active until they load. */
const slowPreviews=page=>page.evaluate(()=>{const original=card.ha.fetchWithAuth;card.ha.fetchWithAuth=(path,init)=>path.endsWith('/thumbnail')?new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(original(path,init)),1500);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));});}):original(path,init);});
test('after a delete from the player the keyboard focus goes to the status at once, and stays where the user moves it',async({page})=>{
 await deleter(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await slowPreviews(page);
 await tile(page,0).focus();await page.keyboard.press('Enter');
 const remove=page.locator('.delete-one');await expect(remove).toBeVisible();await remove.focus();await page.keyboard.press('Enter');
 await expect(page.locator('.confirm-cancel')).toBeFocused();await page.keyboard.press('Tab');await expect(page.locator('.confirm-delete')).toBeFocused();await page.keyboard.press('Enter');
 // The previews of the new tiles still load, and the status already has the focus.
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);await expect(page.locator('.status')).toBeFocused({timeout:1000});
 await expect(page.locator('.preview img')).toHaveCount(11);
 // Focus the user moves elsewhere stays there when the previews arrive.
 await page.locator('.date').focus();await expect(page.locator('.preview img')).toHaveCount(12);await expect(page.locator('.date')).toBeFocused();
});
test('a stop during a delete or its previews keeps saying Stopped, names the outcome and leaves no unhandled error',async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await deleter(page,{route:false});
 let release;let held=new Promise(resolve=>release=resolve);
 await page.route('**/api/eufy_viewer/events/delete',async r=>{await held;await r.fulfill({json:{deleted:JSON.parse(r.request().postData()).recordings.length}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));release();
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 await expect(page.getByRole('button',{name:'Show recordings',exact:true})).toBeVisible();
 // A stop while the previews after a delete load. The test server keeps every recording.
 held=Promise.resolve();await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.preview img')).toHaveCount(12);
 await slowPreviews(page);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);await expect(page.locator('.preview img')).toHaveCount(11);
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 await page.waitForTimeout(1700);
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 expect(errors).toEqual([]);
});
test('a failed delete whose day loads again while the user picks another day shows only the new day',async({page})=>{
 await deleter(page,{route:false});
 await page.route('**/api/eufy_viewer/events/delete',r=>r.fulfill({status:503,json:{error:'recording_delete_failed'}}));
 const dates=[];let holdOld,holdNew;const holds={};
 await page.route('**/api/eufy_viewer/events?**',async r=>{const date=new URL(r.request().url()).searchParams.get('date');if(date)dates.push(date);const hold=date&&holds[date];if(hold)await hold;return r.fallback();});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const day=dates.at(-1);let releaseOld,releaseNew;holds[day]=new Promise(resolve=>releaseOld=resolve);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 // The day loads again after the failure, and meanwhile the user picks the day before.
 await expect.poll(()=>dates.length).toBe(2);
 const before=await page.evaluate(day=>{const d=new Date(`${day}T12:00:00`);d.setDate(d.getDate()-1);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;},day);
 holds[before]=new Promise(resolve=>releaseNew=resolve);
 await page.getByRole('button',{name:'Previous day',exact:true}).click();
 releaseOld();await page.waitForTimeout(200);
 // The old day's answer shows nothing while the new day loads.
 await expect(page.locator('.event')).toHaveCount(0);
 await expect.poll(()=>dates.at(-1)).toBe(before);releaseNew();
 await expect(page.locator('.status')).toContainText(`105 recordings · ${before}`);
});
test('the outcome of a delete follows a language change',async({page})=>{
 await deleter(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await expect(page.locator('.status')).toHaveText(/^1 verwijderd · 104 opnames/);
 // The next action ends the outcome, and the status keeps following the language.
 await tile(page,0).click();await expect(page.locator('dialog:not(.confirm)').first()).toBeVisible();await expect(page.locator('.status')).toHaveText(/^104 opnames/);
 await page.getByRole('button',{name:'Sluiten',exact:true}).click();
 await page.evaluate(()=>{card.hass={...card.ha,language:'en'};});
 await expect(page.locator('.status')).toHaveText(/^104 recordings/);
});
test('a recording opened while a failed delete loads the day again closes with the new list, and Delete stays off until then',async({page})=>{
 await deleter(page,{route:false});
 const sent=[];await page.route('**/api/eufy_viewer/events/delete',r=>{sent.push(JSON.parse(r.request().postData()).recordings);return r.fulfill({status:503,json:{error:'recording_delete_failed'}});});
 let lists=0,release;const held=new Promise(resolve=>release=resolve);
 // The day that loads again has one more recording before the others.
 await page.route('**/api/eufy_viewer/events?**',async r=>{const url=new URL(r.request().url());if(url.searchParams.has('month'))return r.fallback();lists++;if(lists<2)return r.fallback();await held;return r.fulfill({json:{recordings:[{...rows[0],id:'f'.repeat(32)},...rows],complete:true}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await expect.poll(()=>lists).toBe(2);
 // A tap while the day loads again opens a recording of the old list.
 await tile(page,3).click();await expect(page.locator('dialog:not(.confirm)').first()).toBeVisible();
 await expect(page.locator('.delete-one')).toBeDisabled();await expect(page.locator('.select-toggle')).toBeDisabled();
 release();
 await expect(page.locator('.status')).toHaveText(/^Not every recording could be deleted · 106 recordings/);
 await expect(page.locator('dialog:not(.confirm)').first()).not.toBeVisible();
 // The closed recording leaves the previews of the new list to the delete.
 await expect(page.locator('.preview img')).toHaveCount(12);
 expect(sent).toHaveLength(1);
});
test('Show recordings of the same day during a delete keeps its outcome, also while a failed delete loads the day again, and after a stop',async({page})=>{
 await deleter(page,{route:false});
 let fail=true,releaseDelete;let heldDelete=Promise.resolve();
 await page.route('**/api/eufy_viewer/events/delete',async r=>{await heldDelete;await r.fulfill(fail?{status:503,json:{error:'recording_delete_failed'}}:{json:{deleted:JSON.parse(r.request().postData()).recordings.length}});});
 let lists=0,releaseList;const heldList=new Promise(resolve=>releaseList=resolve);
 await page.route('**/api/eufy_viewer/events?**',async r=>{const url=new URL(r.request().url());if(url.searchParams.has('month'))return r.fallback();lists++;if(lists===2)await heldList;return r.fallback();});
 const remove=async()=>{await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();};
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 // Show recordings while the failed delete loads the day again.
 await remove();await expect.poll(()=>lists).toBe(2);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();releaseList();
 await expect.poll(()=>lists).toBe(3);
 await expect(page.locator('.status')).toHaveText(/^Not every recording could be deleted · 105 recordings/);
 // Show recordings during a delete, then a stop.
 fail=false;heldDelete=new Promise(resolve=>releaseDelete=resolve);
 await remove();await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));releaseDelete();
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
});
test('a stop during a delete and then a page turn shows the outcome with the count, and a camera that arrives keeps Deleting',async({page})=>{
 await deleter(page,{route:false});
 let release;const held=new Promise(resolve=>release=resolve);
 await page.route('**/api/eufy_viewer/events/delete',async r=>{await held;await r.fulfill({json:{deleted:JSON.parse(r.request().postData()).recordings.length}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.side':{state:'idle',attributes:{viewer_card:true,friendly_name:'Side',viewer_recording_delete:true}}}};});
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 await page.getByRole('button',{name:'Next page',exact:true}).click();release();
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await expect(page.locator('.preview img')).toHaveCount(12);
});
test('a stop after the user turned the page during a delete, or a camera that leaves during its previews, keeps the outcome with Stopped',async({page})=>{
 await deleter(page,{route:false});
 let release;const held=new Promise(resolve=>release=resolve);
 await page.route('**/api/eufy_viewer/events/delete',async r=>{await held;await r.fulfill({json:{deleted:JSON.parse(r.request().postData()).recordings.length}});});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.getByRole('button',{name:'Next page',exact:true}).click();
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));release();
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 await page.waitForTimeout(300);await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 await expect(page.getByRole('button',{name:'Show recordings',exact:true})).toBeVisible();
 // A camera that leaves while the previews after a delete load.
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 await slowPreviews(page);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.garden'];card.hass={...card.ha,states};});
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
});
for(const fail of [false,true])test(`the calendar that stops a newer load during a delete keeps the outcome with Stopped${fail?', also after a failure':''}`,async({page})=>{
 await deleter(page,{route:false});const release=await holdDelete(page,fail);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await page.locator('summary').click();await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 release();
 await expect(page.locator('.status')).toHaveText(`${fail?'Not every recording could be deleted':'1 deleted'} · Stopped. Tap Show recordings to continue.`);
});
test('a recording that stays open through a delete loads the previews as it closes, and a camera that leaves after a delete keeps the count',async({page})=>{
 await deleter(page,{route:false});let release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const player=page.locator('dialog:not(.confirm)').first();
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(player).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await expect(page.locator('.preview img')).toHaveCount(11);
 await page.getByRole('button',{name:'Close',exact:true}).click();
 await expect(page.locator('.preview img')).toHaveCount(12);await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 // A recording that closes during the delete leaves the previews to the delete, which then ends its work.
 await page.unroute('**/api/eufy_viewer/events/delete');release=await holdDelete(page);
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(player).toBeVisible();await page.getByRole('button',{name:'Close',exact:true}).click();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 103 recordings/);await expect(page.locator('.preview img')).toHaveCount(12);
 await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.garden'];card.hass={...card.ha,states};});
 await expect(page.locator('.status')).toHaveText(/^1 deleted · \d+ recordings/);
});
test('a camera that leaves while a recording opened during a delete prepares keeps the outcome with the count',async({page})=>{
 await deleter(page,{route:false});const release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 // A recording that never finishes preparing keeps its job running.
 await page.route('**/recordings/**/playback',()=>{});
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(page.locator('dialog:not(.confirm)').first()).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await page.evaluate(()=>{const states={...card.ha.states};delete states['camera.garden'];card.hass={...card.ha,states};});
 await expect(page.locator('.status')).toHaveText(/^1 deleted · \d+ recordings/);
});
test('with auto_load, the calendar opened during a delete offers Show recordings',async({page})=>{
 await deleter(page,{route:false});await autoCard(page);await expect(page.locator('.status')).toContainText('105 recordings');await expect(page.locator('.show')).toBeHidden();
 const release=await holdDelete(page);await expect(page.locator('.preview img')).toHaveCount(12);
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 await page.locator('summary').click();await expect(page.locator('.show')).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);await expect(page.locator('.show')).toBeVisible();
});
for(const how of ['calendar','pagehide'])test(`Show recordings after a stop during a delete (${how}) ends with the outcome and the count, not Stopped`,async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await deleter(page,{route:false});const release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await tile(page,0).click();await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText('Deleting recordings…');
 if(how==='calendar'){await page.getByRole('button',{name:'Show recordings',exact:true}).click();await page.locator('summary').click();}
 else await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('.status')).toHaveText('Stopped. Tap Show recordings to continue.');
 // The user continues, as the status asks, and the load waits for the delete.
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();release();
 // The test server keeps every recording, so the day loads with 105.
 await expect(page.locator('.preview img')).toHaveCount(12);
 await expect(page.locator('.status')).toHaveText(/^1 deleted · 105 recordings/);
 expect(errors).toEqual([]);
});
test('a camera that arrives while a recording stays open after a delete keeps the outcome',async({page})=>{
 await deleter(page,{route:false});const release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const player=page.locator('dialog:not(.confirm)').first();
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(player).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await page.evaluate(()=>{card.hass={...card.ha,states:{...card.ha.states,'camera.side':{state:'idle',attributes:{viewer_card:true,friendly_name:'Side',viewer_recording_delete:true}}}};});
 await expect(player).toBeHidden();
 await expect(page.locator('.preview img')).toHaveCount(12);await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
});
for(const how of ['fails','waits'])test(`a recording link that ${how} after a delete left a recording open keeps its status when the player closes`,async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await deleter(page,{route:false});const release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const player=page.locator('dialog:not(.confirm)').first();
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(player).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);
 await linkHass(page);
 if(how==='fails'){await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({status:503,json:{error:'history_incomplete'}}));await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T12:00:30%2B02:00');await expect(page.locator('.status')).toHaveText('The complete day could not be confirmed. Try again.');}
 else {await openLink(page,`?eufy_play=FRONT1&eufy_at=${encodeURIComponent(new Date().toISOString())}`);await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');}
 await page.keyboard.press('Escape');await expect(player).toBeHidden();await page.waitForTimeout(1200);
 await expect(page.locator('.status')).toHaveText(how==='fails'?'The complete day could not be confirmed. Try again.':'Stopped. Tap Show recordings to continue.');
 expect(errors).toEqual([]);
});
test('a stop while a recording stays open after a delete says Stopped and offers the missing previews',async({page})=>{
 await deleter(page,{route:false});const release=await holdDelete(page);
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const player=page.locator('dialog:not(.confirm)').first();
 await tile(page,0).click();await page.locator('.delete-one').click();await page.locator('.confirm-delete').click();
 await tile(page,3).click();await expect(player).toBeVisible();
 release();await expect(page.locator('.status')).toHaveText(/^1 deleted · 104 recordings/);await expect(page.locator('.preview img')).toHaveCount(11);
 // The recording plays, so no job runs any more.
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(player).toBeHidden();
 await expect(page.locator('.status')).toHaveText('1 deleted · Stopped. Tap Show recordings to continue.');
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
});
// #509: layout list arranges the same tiles as rows, one recording per row, as in the Eufy app. Per row its box, the boxes of its parts and its borders.
const rowBoxes=page=>page.locator('.tiles.list .event').evaluateAll(list=>list.map(tile=>{const box=element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};},style=getComputedStyle(tile);return {...box(tile),list:tile.parentElement.getBoundingClientRect().width,preview:box(tile.querySelector('.preview')),name:box(tile.querySelector('.camera-name')),type:box(tile.querySelector('.event-type')),time:box(tile.querySelector('.event-time')),borders:[style.borderTopWidth,style.borderInlineStartWidth,style.borderInlineEndWidth,style.borderBottomWidth]};}));
test('layout list shows one recording per row with its preview, camera, types and time, and a tap or Enter plays that recording (#509)',async({page})=>{
 await autoCard(page,{layout:'list'});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('105 recordings');
 const tiles=page.locator('.tiles.list .event');await expect(tiles).toHaveCount(12);await expect(page.locator('.preview img')).toHaveCount(12);
 expect((await page.evaluate(()=>urls)).filter(u=>u.includes('thumbnail')).length).toBe(12);
 await expect(tiles.nth(0).locator('.camera-name')).toHaveText('Front');await expect(tiles.nth(0).locator('.event-type')).toHaveText('Person');await expect(tiles.nth(0).locator('.event-time')).toHaveText('▶ 12:00:00 – 12:03:00');
 const boxes=await rowBoxes(page);
 boxes.forEach((row,i)=>{
  // Each row fills the list, below the row before it, and a thin line separates it from the next row.
  expect(Math.abs(row.width-row.list)).toBeLessThan(1);expect(row.left).toBeCloseTo(boxes[0].left,0);if(i)expect(row.top).toBeGreaterThanOrEqual(boxes[i-1].bottom-.5);
  expect(row.borders).toEqual(['0px','0px','0px',i<11?'1px':'0px']);
  // The preview at the start keeps 16:9. The camera follows it with its types below, and the time at the end is centred on both.
  expect(Math.abs(row.preview.width/row.preview.height-16/9)).toBeLessThan(.03);expect(row.preview.left).toBeCloseTo(row.left,0);
  expect(row.name.left).toBeGreaterThan(row.preview.right);expect(row.type.left).toBeCloseTo(row.name.left,0);expect(row.type.top).toBeGreaterThanOrEqual(row.name.bottom-.5);
  expect(row.time.left).toBeGreaterThan(row.name.right);expect(row.time.right).toBeLessThanOrEqual(row.right);expect(Math.abs((row.time.top+row.time.bottom)/2-(row.name.top+row.type.bottom)/2)).toBeLessThan(2);
 });
 await tiles.nth(1).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:01 · Pet');await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:00:02 · Unclassified');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // The keyboard plays a row as it plays a tile, and the pages keep 12 rows with their previews.
 await tiles.nth(3).focus();await page.keyboard.press('Enter');await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:03 · Person');await page.getByRole('button',{name:'Close',exact:true}).click();
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('2 / 9');await expect(tiles).toHaveCount(12);await expect(page.locator('.preview img')).toHaveCount(12);
 await expect(tiles.nth(0).locator('.event-time')).toHaveText('▶ 12:00:12 – 12:03:00');
});
test('the default layout stays the grid, the layout option rearranges the shown tiles without a request, and another value is an error (#509)',async({page})=>{
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.preview img')).toHaveCount(12);
 const rowsShown=()=>page.locator('.event').evaluateAll(list=>new Set(list.map(tile=>Math.round(tile.getBoundingClientRect().top))).size);
 // The grid puts several tiles on each row.
 await expect(page.locator('.tiles')).not.toHaveClass(/\blist\b/);expect(await rowsShown()).toBeLessThan(12);
 const count=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>card.setConfig({layout:'list'}));expect(await rowsShown()).toBe(12);await expect(page.locator('.preview img')).toHaveCount(12);
 await page.evaluate(()=>card.setConfig({layout:'grid'}));expect(await rowsShown()).toBeLessThan(12);
 expect(await page.evaluate(()=>urls.length)).toBe(count);
 for(const layout of ['List','rows','tiles','',1,true,null,['list'],{}])expect(await page.evaluate(layout=>{try{document.createElement('eufy-events-card').setConfig({layout});}catch(error){return error.message;}},layout)).toBe('layout must be grid or list');
 // An invalid edit keeps the shown layout, also the list.
 await page.evaluate(()=>card.setConfig({layout:'list'}));expect(await rowsShown()).toBe(12);
 expect(await page.evaluate(()=>{try{card.setConfig({layout:'rows'});}catch(error){return error.message;}})).toBe('layout must be grid or list');expect(await rowsShown()).toBe(12);
 expect(await page.evaluate(()=>urls.length)).toBe(count);
});
test('in the list layout an administrator selects and deletes rows, the bell and the check mark lie on the preview, and a phone shows the rows without scrolling (#509)',async({page})=>{
 await autoCard(page,{layout:'list'});const deletes=await deleter(page);
 await page.evaluate(()=>{card.ha.states['camera.front'].attributes.friendly_name='Einfahrtsüberwachungskamera';card.hass={...card.ha};});
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings:[{...rows[0],detections:['ring'],thumbnail:false},...rows.slice(1,20)],complete:true}}));
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('20 recordings');
 await page.getByRole('button',{name:'Select',exact:true}).click();await expect(tile(page,0)).toHaveAttribute('aria-pressed','false');
 const ids=[await tile(page,0).getAttribute('data-id'),await tile(page,2).getAttribute('data-id')];
 await tile(page,0).click();await tile(page,2).click();await expect(page.locator('.select-count')).toHaveText('2 selected');await expect(tile(page,0)).toHaveAttribute('aria-pressed','true');
 // A tap while selecting plays nothing.
 await expect(page.locator('dialog:not(.confirm)').first()).not.toBeVisible();
 // The bell lies in the top start corner of the preview and the check mark in its top end corner, also right to left. The text of the missing preview lies below them.
 const corners=()=>tile(page,0).evaluate(t=>{const r=e=>e.getBoundingClientRect(),p=r(t.querySelector('.preview')),bell=r(t.querySelector('.ring-badge')),check=r(t.querySelector('.check')),rtl=getComputedStyle(t).direction==='rtl',range=document.createRange();range.selectNodeContents(t.querySelector('.preview'));const text=[...range.getClientRects()];
  return {bell:[Math.round(rtl?p.right-bell.right:bell.left-p.left),Math.round(bell.top-p.top)],check:[Math.round(rtl?check.left-p.left:p.right-check.right),Math.round(check.top-p.top)],text:text.length>0&&text.every(x=>x.top>=Math.max(bell.bottom,check.bottom)-.5&&x.bottom<=p.bottom+.5&&x.left>=p.left-.5&&x.right<=p.right+.5)};});
 const placed={bell:[6,6],check:[6,6],text:true};
 expect(await corners()).toEqual(placed);
 // On a phone the rows stay one column within the screen. The preview shrinks, the time moves below the types, and a long camera name wraps within its row.
 const outside=()=>page.locator('.event').evaluateAll(list=>list.flatMap((tile,index)=>{const t=tile.getBoundingClientRect(),within=r=>r.left>=t.left-.5&&r.right<=t.right+.5;return [['preview',tile.querySelector('.preview').getBoundingClientRect()],...[...tile.querySelectorAll('.meta>span')].flatMap(span=>{const range=document.createRange();range.selectNodeContents(span);return [...range.getClientRects()].map(r=>[span.className,r]);})].filter(([,r])=>!within(r)).map(([name])=>`${index}:${name}`);}));
 await page.setViewportSize({width:360,height:800});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360);expect(await outside()).toEqual([]);expect(await corners()).toEqual(placed);
 for(const row of await rowBoxes(page)){expect(Math.round(row.preview.width)).toBe(112);expect(row.name.left).toBeGreaterThan(row.preview.right);expect(row.time.top).toBeGreaterThanOrEqual(row.type.bottom-.5);expect(row.time.left).toBeCloseTo(row.name.left,0);}
 await page.evaluate(()=>card.setAttribute('dir','rtl'));expect(await outside()).toEqual([]);expect(await corners()).toEqual(placed);
 await page.evaluate(()=>card.removeAttribute('dir'));await page.setViewportSize({width:1280,height:720});
 await page.locator('.delete-selected').click();await expect(page.locator('.confirm-title')).toHaveText('Delete 2 recordings?');await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^2 deleted · 18 recordings/);
 expect(deletes).toEqual([ids.map(id=>({entity_id:rows.find(r=>r.id===id).entity_id,id}))]);
 for(const id of ids)await expect(page.locator(`.event[data-id="${id}"]`)).toHaveCount(0);
 // Selecting ended, so a tap plays the tapped row again.
 await expect(page.locator('.tiles.list .event')).toHaveCount(12);await expect(tile(page,0)).not.toHaveAttribute('aria-pressed',/.*/);
 await tile(page,0).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:00:01 · Pet');
});
// #509: mode_changes. Home Assistant's registries: camera.front connects through HomeBase 3 with the Guard Mode select.homebase_guard_mode, and camera.garden through HomeBase 2 with select.homebase_2_guard_mode. The other two selects are no Guard Mode of Eufy Viewer.
// The recordings of 5 September, newest first as the integration sends them, and the recorder's history in Home Assistant's compressed form, with moments in seconds. The HomeBase time is that of Europe/Amsterdam, UTC+2 in September.
const at=local=>Date.parse(`${local}+02:00`)/1000;
const modeRows=[['camera.front','12:10'],['camera.garden','12:08'],['camera.front','12:06'],['camera.garden','12:04'],['camera.front','12:02']].map(([entity_id,time],i)=>({id:(0xa0+i).toString(16).padStart(32,'0'),entity_id,start:`2026-09-05T${time}:00`,end:`2026-09-05T${time}:40`,thumbnail:true,detections:['person']}));
// HomeBase 3: Home before the day, Away the evening before, then Home, Off, Off again across unavailable and unknown, Away twice, and Home the next day. HomeBase 2: Disarmed before the day, then Away.
const modeAnswer={
 'select.homebase_guard_mode':[['Home','2026-09-04T08:00:00'],['Away','2026-09-04T23:30:00'],['Home','2026-09-05T11:00:00'],['Off','2026-09-05T12:03:00'],['unavailable','2026-09-05T12:05:00'],['Off','2026-09-05T12:05:30'],['unknown','2026-09-05T12:06:30'],['Away','2026-09-05T12:09:00'],['Away','2026-09-05T12:09:30'],['Home','2026-09-06T00:30:00']].map(([s,time],i)=>i?{s,lu:at(time)}:{s,a:{},lu:at(time)}),
 'select.homebase_2_guard_mode':[{s:'Disarmed',a:{},lu:at('2026-09-04T08:00:00')},{s:'Away',lu:at('2026-09-05T12:20:00')}]
};
const modeHass=(page,{answer=modeAnswer,via=true}={})=>page.evaluate(({answer,via})=>{window.recorder=[];const entity=(id,device,platform='eufy_viewer',translation_key)=>[id,{entity_id:id,device_id:device,platform,...(translation_key?{translation_key}:{})}];
 card.hass={...card.ha,config:{time_zone:'Europe/Amsterdam'},
  entities:Object.fromEntries([entity('camera.front','dev-front'),entity('camera.garden','dev-garden'),entity('select.homebase_guard_mode','dev-hb','eufy_viewer','guard_mode'),entity('select.homebase_2_guard_mode','dev-hb2','eufy_viewer','guard_mode'),entity('select.homebase_alarm_tone','dev-hb','eufy_viewer','alarm_tone'),entity('select.other_guard_mode','dev-other','other','guard_mode')]),
  devices:{'dev-front':{name:'Front',name_by_user:null,via_device_id:via?'dev-hb':null},'dev-hb':{name:'HomeBase 3',name_by_user:'Thuisbasis',via_device_id:null},'dev-garden':{name:'Garden',name_by_user:null,via_device_id:'dev-hb2'},'dev-hb2':{name:'HomeBase 2',name_by_user:null,via_device_id:null},'dev-other':{name:'Other',name_by_user:null,via_device_id:null}},
  callWS:async message=>{window.recorder.push(message);if(message.type!=='history/history_during_period')throw new Error('unexpected');return answer;}};},{answer,via});
// Loads 5 September with these recordings.
const showModeDay=async(page,recordings=modeRows)=>{await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings,complete:true}}));await page.evaluate(()=>{card.shadowRoot.querySelector('.date').value='2026-09-05';});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText(recordings.length?`${recordings.length} recordings`:'No recordings');};
// The list from top to bottom: a guard mode row as its HomeBase, mode and time, a recording as its start time.
const listOrder=page=>page.locator('.tiles > *').evaluateAll(list=>list.map(row=>row.classList.contains('mode-change')?`${row.querySelector('.mode-name').textContent} ${row.querySelector('.mode-time').textContent}`:row.querySelector('.event-time').textContent.slice(2,10)));
const allModes=['HomeBase 2 · Away 12:20:00','12:10:00','Thuisbasis · Away 12:09:00','12:08:00','12:06:00','12:04:00','Thuisbasis · Off 12:03:00','12:02:00','Thuisbasis · Home 11:00:00'];
test('mode_changes shows the guard mode changes of the HomeBases between the rows in time order, from the recorder history of the day (#509)',async({page})=>{
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);await showModeDay(page);
 await expect(page.locator('.mode-change')).toHaveCount(4);await expect.poll(()=>listOrder(page)).toEqual(allModes);
 await expect(page.locator('.status')).toHaveText('5 recordings · 2026-09-05 · HomeBase time');
 // One request to the recorder, for the Guard Mode entities of the cameras' HomeBases, over a span that holds the whole HomeBase day.
 const asked=await page.evaluate(()=>window.recorder);expect(asked).toHaveLength(1);
 const {start_time,end_time,...rest}=asked[0];
 expect(rest).toEqual({type:'history/history_during_period',entity_ids:['select.homebase_2_guard_mode','select.homebase_guard_mode'],minimal_response:true,no_attributes:true,significant_changes_only:false,include_start_time_state:true});
 expect(Date.parse(start_time)).toBeLessThanOrEqual(Date.parse('2026-09-04T22:00:00Z'));expect(Date.parse(end_time)).toBeGreaterThanOrEqual(Date.parse('2026-09-05T22:00:00Z'));
 // A row has the shield, hidden from assistive technology, the HomeBase with its mode, Guard mode and the time. It is no button and takes no focus.
 const row=page.locator('.mode-change').nth(1);
 await expect(row.locator('.mode-name')).toHaveText('Thuisbasis · Away');await expect(row.locator('.mode-label')).toHaveText('Guard mode');await expect(row.locator('.mode-time')).toHaveText('12:09:00');
 expect(await row.evaluate(r=>[r.localName,r.tabIndex,r.querySelectorAll('button,a,input,[tabindex]').length,r.querySelector('.mode-icon').getAttribute('aria-hidden')])).toEqual(['div',-1,0,'true']);
 // A tap on a row plays nothing, the keyboard goes from recording to recording, and the player steps through the recordings only.
 await row.click();await expect(page.locator('dialog:not(.confirm)')).not.toBeVisible();
 await tile(page,0).focus();await page.keyboard.press('Tab');expect(await page.evaluate(()=>card.shadowRoot.activeElement.dataset.id)).toBe(modeRows[1].id);
 await tile(page,0).click();await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:10:00 · Person');
 await page.getByRole('button',{name:'Next recording',exact:true}).click();await expect(page.locator('.player-title')).toHaveText('Garden · 2026-09-05 12:08:00 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 // The camera filter shows the HomeBase of each ticked camera.
 await chooseCameras(page,'camera.garden');await expect.poll(()=>listOrder(page)).toEqual(['HomeBase 2 · Away 12:20:00','12:08:00','12:04:00']);
 await chooseCameras(page,'camera.front');await expect.poll(()=>listOrder(page)).toEqual(['12:10:00','Thuisbasis · Away 12:09:00','12:06:00','Thuisbasis · Off 12:03:00','12:02:00','Thuisbasis · Home 11:00:00']);
 // A camera whose HomeBase Home Assistant does not know shows the changes of every HomeBase.
 await page.evaluate(()=>{card.hass={...card.ha,devices:{...card.ha.devices,'dev-front':{name:'Front',name_by_user:null,via_device_id:null}}};});
 await chooseCameras(page);await chooseCameras(page,'camera.front');await expect.poll(()=>listOrder(page)).toEqual(['HomeBase 2 · Away 12:20:00','12:10:00','Thuisbasis · Away 12:09:00','12:06:00','Thuisbasis · Off 12:03:00','12:02:00','Thuisbasis · Home 11:00:00']);
 // In Dutch the rows name the mode and Guard mode in Dutch, in place.
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await expect(page.locator('.mode-change .mode-name')).toHaveText(['HomeBase 2 · Afwezig','Thuisbasis · Afwezig','Thuisbasis · Uit','Thuisbasis · Thuis']);await expect(page.locator('.mode-change .mode-label')).toHaveText(Array(4).fill('Beveiligingsmodus'));
 expect(await page.evaluate(()=>window.recorder.length)).toBe(1);
});
test('guard mode rows do not count toward the 12 recordings of a page: a row goes with the recording after it, and the changes after the last recording follow it on the last page (#509)',async({page})=>{
 const fourteen=Array.from({length:14},(_,i)=>({id:(0xb0+i).toString(16).padStart(32,'0'),entity_id:i%2?'camera.garden':'camera.front',start:`2026-09-05T12:${String(13-i).padStart(2,'0')}:00`,end:`2026-09-05T12:${String(13-i).padStart(2,'0')}:30`,thumbnail:true}));
 await autoCard(page,{layout:'list',mode_changes:true});
 await modeHass(page,{answer:{'select.homebase_guard_mode':[{s:'Home',a:{},lu:at('2026-09-04T08:00:00')},{s:'Away',lu:at('2026-09-05T11:00:00')},{s:'Home',lu:at('2026-09-05T12:01:30')},{s:'Away',lu:at('2026-09-05T12:20:00')}]}});
 await showModeDay(page,fourteen);
 const firstPage=['Thuisbasis · Away 12:20:00',...Array.from({length:12},(_,i)=>`12:${String(13-i).padStart(2,'0')}:00`)];
 await expect(page.locator('.mode-change')).toHaveCount(1);await expect.poll(()=>listOrder(page)).toEqual(firstPage);await expect(page.locator('.page-info')).toHaveText('1 / 2');
 await page.getByRole('button',{name:'Next page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('2 / 2');
 await expect(page.locator('.mode-change')).toHaveCount(2);await expect.poll(()=>listOrder(page)).toEqual(['Thuisbasis · Home 12:01:30','12:01:00','12:00:00','Thuisbasis · Away 11:00:00']);
 await page.getByRole('button',{name:'Previous page',exact:true}).click();await expect(page.locator('.page-info')).toHaveText('1 / 2');await expect.poll(()=>listOrder(page)).toEqual(firstPage);
 // Paging asks the recorder nothing more.
 expect(await page.evaluate(()=>window.recorder.length)).toBe(1);
});
test('mode_changes is on by default in the list and needs layout list, the grid asks the recorder nothing, and turning the option off and on changes the shown list without a request (#509)',async({page})=>{
 const error=config=>page.evaluate(config=>{try{document.createElement('eufy-events-card').setConfig(config);return 'ok';}catch(error){return error.message;}},config);
 for(const value of ['true',1,null,[],{}])expect(await error({layout:'list',mode_changes:value})).toBe('mode_changes must be true or false');
 for(const config of [{mode_changes:true},{layout:'grid',mode_changes:true}])expect(await error(config)).toBe('mode_changes needs layout: list');
 for(const config of [{mode_changes:false},{layout:'grid',mode_changes:false},{layout:'list',mode_changes:false},{layout:'list',mode_changes:true}])expect(await error(config)).toBe('ok');
 // The default grid and the list with the option off leave the recorder alone.
 await modeHass(page);await showModeDay(page);await expect(page.locator('.preview img')).toHaveCount(5);
 await expect(page.locator('.tiles')).not.toHaveClass(/\blist\b/);await expect(page.locator('.mode-change')).toHaveCount(0);
 await page.evaluate(()=>card.setConfig({layout:'list',mode_changes:false}));await expect(page.locator('.mode-change')).toHaveCount(0);
 expect(await page.evaluate(()=>window.recorder.length)).toBe(0);
 // A shown list without the option asks the recorder once. Off and on again shows the same rows without a request, also without a recordings request.
 const count=await page.evaluate(()=>urls.length);
 await page.evaluate(()=>card.setConfig({layout:'list'}));await expect(page.locator('.mode-change')).toHaveCount(4);await expect.poll(()=>listOrder(page)).toEqual(allModes);
 await page.evaluate(()=>card.setConfig({layout:'list',mode_changes:false}));await expect(page.locator('.mode-change')).toHaveCount(0);
 // The last row then has no line below it.
 expect(await page.locator('.tiles > *').evaluateAll(list=>list.map(row=>getComputedStyle(row).borderBottomWidth))).toEqual(['1px','1px','1px','1px','0px']);
 await page.evaluate(()=>card.setConfig({layout:'list',mode_changes:true}));await expect(page.locator('.mode-change')).toHaveCount(4);
 expect(await page.locator('.tiles > *').evaluateAll(list=>list.map(row=>getComputedStyle(row).borderBottomWidth))).toEqual([...Array(8).fill('1px'),'0px']);
 // An invalid edit keeps the rows.
 expect(await page.evaluate(()=>{try{card.setConfig({layout:'grid',mode_changes:true});}catch(error){return error.message;}})).toBe('mode_changes needs layout: list');await expect(page.locator('.mode-change')).toHaveCount(4);
 expect(await page.evaluate(()=>window.recorder.length)).toBe(1);expect(await page.evaluate(()=>urls.length)).toBe(count);
 // Back to the grid removes the rows.
 await page.evaluate(()=>card.setConfig({}));await expect(page.locator('.mode-change')).toHaveCount(0);await expect(page.locator('.event')).toHaveCount(5);
 // An edit that also chooses other detection types removes the rows at once, also on its way to the grid.
 await page.evaluate(()=>card.setConfig({layout:'list',mode_changes:true}));await expect(page.locator('.mode-change')).toHaveCount(4);
 expect(await page.evaluate(()=>{card.setConfig({detection:'person'});return card.shadowRoot.querySelectorAll('.mode-change').length;})).toBe(0);
 await expect(page.locator('.event')).toHaveCount(5);await page.waitForTimeout(1000);await expect(page.locator('.mode-change')).toHaveCount(0);
});
test('without an answer from the recorder the list shows its recordings as before, and a late answer adds the rows without rendering the recordings again (#509)',async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);
 // No recorder, a failing call, a call that throws at once, no callWS, and answers that hold no states.
 const failures=[()=>{card.hass={...card.ha,callWS:async()=>{throw {code:'unknown_command',message:'Unknown command.'};}};},()=>{card.hass={...card.ha,callWS:()=>{throw new Error('closed');}};},()=>{const {callWS,...ha}=card.ha;card.hass=ha;},()=>{card.hass={...card.ha,callWS:async()=>null};},()=>{card.hass={...card.ha,callWS:async()=>({'select.homebase_guard_mode':'Away','select.homebase_2_guard_mode':[{s:1,lu:'x'},{s:'Away'},{lu:5},{s:'Home',a:{},lu:1788595200},{s:'Away',lu:1e20},{s:'Off',lu:NaN}]})};}];
 for(const failure of failures){
  await page.evaluate(failure);await page.unroute('**/api/eufy_viewer/events?**');await showModeDay(page);
  await expect(page.locator('.status')).toHaveText('5 recordings · 2026-09-05 · HomeBase time');await expect(page.locator('.event')).toHaveCount(5);await expect(page.locator('.preview img')).toHaveCount(5);
  await page.waitForTimeout(100);await expect(page.locator('.mode-change')).toHaveCount(0);
 }
 // An answer that comes after the recordings adds its rows between them. The recordings, their previews and the focus stay.
 await page.evaluate(answer=>{card.hass={...card.ha,callWS:()=>new Promise(resolve=>{window.answer=()=>resolve(answer);})};},modeAnswer);
 await page.unroute('**/api/eufy_viewer/events?**');await showModeDay(page);await expect(page.locator('.preview img')).toHaveCount(5);
 await page.evaluate(()=>{window.kept=[...card.shadowRoot.querySelectorAll('.event')];window.kept[2].focus();});const thumbs=await page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length);
 await page.evaluate(()=>answer());await expect(page.locator('.mode-change')).toHaveCount(4);await expect.poll(()=>listOrder(page)).toEqual(allModes);
 expect(await page.evaluate(()=>{const now=[...card.shadowRoot.querySelectorAll('.event')];return now.length===kept.length&&now.every((tile,i)=>tile===kept[i])&&card.shadowRoot.activeElement===kept[2];})).toBe(true);
 await expect(page.locator('.preview img')).toHaveCount(5);expect(await page.evaluate(()=>urls.filter(u=>u.endsWith('/thumbnail')).length)).toBe(thumbs);
 // An answer for a day the card no longer shows adds nothing.
 await page.evaluate(answer=>{card.hass={...card.ha,callWS:()=>new Promise(resolve=>{window.answer=()=>resolve(answer);})};},modeAnswer);
 await page.unroute('**/api/eufy_viewer/events?**');await showModeDay(page);await page.evaluate(()=>{window.late=answer;});
 await page.evaluate(()=>{card.shadowRoot.querySelector('.date').value='2026-09-06';});await page.getByRole('button',{name:'Show recordings',exact:true}).click();await expect(page.locator('.status')).toContainText('2026-09-06');
 await page.evaluate(()=>late());await page.waitForTimeout(100);await expect(page.locator('.mode-change')).toHaveCount(0);
 expect(errors).toEqual([]);
});
for(const [name,bounded] of [['HomeBase 3',false],['HomeBase 2',true]])
test('a loaded '+name+' day without recordings shows its guard mode changes, a failed load and a filter without matches show none',async({page})=>{
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);
 if(bounded)await page.evaluate(()=>{const states=structuredClone(card.ha.states);for(const id of ['camera.front','camera.garden'])states[id].attributes.capabilities={recordings:{available:false},recordingPreviews:{available:true}};card.hass={...card.ha,states};});
 const coverage=bounded?{complete:false,preview_entities:['camera.front','camera.garden'],previews_ended:true}:{complete:true};
 let day={json:{...coverage,recordings:[]}};
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill(day));
 await page.evaluate(()=>{card.shadowRoot.querySelector('.date').value='2026-09-05';});
 const show=page.getByRole('button',{name:'Show recordings',exact:true}),status=page.locator('.status'),modes=page.locator('.mode-change');
 const all=['HomeBase 2 · Away 12:20:00','Thuisbasis · Away 12:09:00','Thuisbasis · Off 12:03:00','Thuisbasis · Home 11:00:00'];
 await show.click();
 await expect(status).toContainText(bounded?'may be missing':'No recordings for this camera and day.');
 await expect.poll(()=>listOrder(page)).toEqual(all);
 // The ticked camera chooses the HomeBase, also without recordings.
 await chooseCameras(page,'camera.garden');await expect.poll(()=>listOrder(page)).toEqual(['HomeBase 2 · Away 12:20:00']);
 await chooseCameras(page);await expect.poll(()=>listOrder(page)).toEqual(all);
 day={status:503,json:{error:'history_incomplete'}};
 await show.click();await expect(status).toContainText('could not be confirmed');
 await page.evaluate(()=>{card.hass={...card.ha,devices:{...card.ha.devices}};});
 await expect(modes).toHaveCount(0);
 day={json:{...coverage,recordings:modeRows.filter(row=>row.entity_id==='camera.front').map(row=>bounded?{...row,preview:true}:row)}};
 await show.click();await expect(page.locator('.event')).toHaveCount(3);await expect(modes).toHaveCount(4);
 await chooseCameras(page,'camera.garden');await expect(page.locator('.event')).toHaveCount(0);await expect(modes).toHaveCount(0);
});
test('the guard mode rows of a day without recordings follow the filter beside an open calendar, a camera that leaves, other cameras and a delete of all recordings (#509)',async({page})=>{
 await autoCard(page,{layout:'list'});await deleter(page);await modeHass(page);await showModeDay(page,[]);
 const garden=['HomeBase 2 · Away 12:20:00'],front=['Thuisbasis · Away 12:09:00','Thuisbasis · Off 12:03:00','Thuisbasis · Home 11:00:00'],all=[...garden,...front];
 await expect.poll(()=>listOrder(page)).toEqual(all);
 // An open calendar keeps the empty list, and the rows still follow the ticked camera.
 await page.locator('summary').click();await expect(page.locator('.day').first()).toBeVisible();
 await chooseCameras(page,'camera.garden');await expect.poll(()=>listOrder(page)).toEqual(garden);
 await page.locator('summary').click();
 // The ticked camera leaves, so the filter returns to all cameras and the rows to the HomeBase that stays. It returns with its rows.
 await page.evaluate(()=>{window.fullHass=card.ha;card.hass={...card.ha,states:{...card.ha.states,'camera.garden':{state:'unavailable',attributes:{friendly_name:'Garden'}}}};});
 await expect.poll(()=>listOrder(page)).toEqual(front);
 await page.evaluate(()=>{card.hass=fullHass;});await expect.poll(()=>listOrder(page)).toEqual(all);
 // A camera whose day never loaded shows no rows until it loads.
 await page.evaluate(()=>card.setConfig({layout:'list',entities:['camera.front']}));await expect.poll(()=>listOrder(page)).toEqual(front);
 await showModeDay(page,[]);await expect.poll(()=>listOrder(page)).toEqual(front);
 await page.evaluate(()=>card.setConfig({layout:'list',entities:['camera.garden']}));await expect(page.locator('.mode-change')).toHaveCount(0);
 await page.waitForTimeout(300);await expect(page.locator('.mode-change')).toHaveCount(0);
 await showModeDay(page,[]);await expect.poll(()=>listOrder(page)).toEqual(garden);
 // Deleting every recording leaves the rows of the day.
 await page.evaluate(()=>card.setConfig({layout:'list'}));await showModeDay(page);await expect.poll(()=>listOrder(page)).toEqual(allModes);
 await page.getByRole('button',{name:'Select',exact:true}).click();await page.getByRole('button',{name:'Select all',exact:true}).click();
 await page.locator('.delete-selected').click();await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^5 deleted/);await expect(page.locator('.event')).toHaveCount(0);await expect.poll(()=>listOrder(page)).toEqual(all);
});
test('Select, Delete and the player leave the guard mode rows out, the rows keep their place after a delete, and a recording link plays its recording (#509)',async({page})=>{
 await autoCard(page,{layout:'list',mode_changes:true});const deletes=await deleter(page);await modeHass(page);await showModeDay(page);
 await expect(page.locator('.mode-change')).toHaveCount(4);
 await page.getByRole('button',{name:'Select',exact:true}).click();await expect(tile(page,0)).toHaveAttribute('aria-pressed','false');
 await expect(page.locator('.mode-change[aria-pressed], .mode-change .check, .mode-change[disabled]')).toHaveCount(0);
 await page.getByRole('button',{name:'Select all',exact:true}).click();await expect(page.locator('.select-count')).toHaveText('5 selected');
 await page.locator('.mode-change').first().click();await expect(page.locator('.select-count')).toHaveText('5 selected');
 await page.getByRole('button',{name:'Select none',exact:true}).click();await tile(page,0).click();await tile(page,2).click();await expect(page.locator('.select-count')).toHaveText('2 selected');
 await page.locator('.delete-selected').click();await expect(page.locator('.confirm-title')).toHaveText('Delete 2 recordings?');await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toHaveText(/^2 deleted · 3 recordings/);
 expect(deletes).toEqual([[modeRows[0],modeRows[2]].map(({entity_id,id})=>({entity_id,id}))]);
 await expect(page.locator('.event')).toHaveCount(3);await expect.poll(()=>listOrder(page)).toEqual(['HomeBase 2 · Away 12:20:00','Thuisbasis · Away 12:09:00','12:08:00','12:04:00','Thuisbasis · Off 12:03:00','12:02:00','Thuisbasis · Home 11:00:00']);
 expect(await page.evaluate(()=>window.recorder.length)).toBe(1);
 // A recording link opens its recording with only its camera ticked. Closing the player shows the rows of that camera's HomeBase.
 await page.evaluate(()=>{const front=card.ha.states['camera.front'];card.hass={...card.ha,states:{...card.ha.states,'camera.front':{...front,attributes:{...front.attributes,serial:'FRONT1'}}}};});
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T12:06:20%2B02:00');
 await expect(page.locator('.player-title')).toHaveText('Front · 2026-09-05 12:06:00 · Person');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 await expect.poll(()=>listOrder(page)).toEqual(['12:10:00','Thuisbasis · Away 12:09:00','12:06:00','Thuisbasis · Off 12:03:00','12:02:00','Thuisbasis · Home 11:00:00']);
});
for(const [name,recordings] of [['a day with recordings',modeRows],['a day without recordings',[]]])test('while a recording link waits for its recording on '+name+', a recorder answer adds no rows to the list it has not shown, also after the player closes (#509)',async({page})=>{
 await page.clock.setFixedTime(new Date('2026-09-05T12:15:00+02:00'));
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);
 await page.evaluate(answer=>{const front=card.ha.states['camera.front'];card.hass={...card.ha,states:{...card.ha.states,'camera.front':{...front,attributes:{...front.attributes,serial:'FRONT1'}}},callWS:()=>new Promise(resolve=>{window.answer=()=>resolve(answer);})};},modeAnswer);
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{recordings,complete:true}}));
 // The front camera has no recording of 12:14 yet, so the link waits for it.
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T12:14:00%2B02:00');
 await expect(page.locator('.player-status')).toHaveText('Waiting for the recording to finish…');await expect.poll(()=>page.evaluate(()=>typeof window.answer)).toBe('function');
 await page.evaluate(()=>answer());await page.waitForTimeout(100);await expect(page.locator('.tiles > *')).toHaveCount(0);
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.status')).toContainText('Stopped');await expect(page.locator('.tiles > *')).toHaveCount(0);
});
test('a list that loaded before the registries arrived gets its guard mode rows when they come, and a renamed HomeBase renames its rows (#509)',async({page})=>{
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);
 await page.evaluate(()=>{window.registry=card.ha.entities;card.hass={...card.ha,entities:undefined};});
 await showModeDay(page);await expect(page.locator('.preview img')).toHaveCount(5);await page.waitForTimeout(100);
 await expect(page.locator('.mode-change')).toHaveCount(0);expect(await page.evaluate(()=>window.recorder.length)).toBe(0);
 await page.evaluate(()=>{card.hass={...card.ha,entities:registry};});
 await expect(page.locator('.mode-change')).toHaveCount(4);await expect.poll(()=>listOrder(page)).toEqual(allModes);expect(await page.evaluate(()=>window.recorder.length)).toBe(1);
 // Other updates of Home Assistant ask the recorder nothing more.
 await page.evaluate(()=>{card.hass={...card.ha};card.hass={...card.ha,entities:{...registry}};});await page.waitForTimeout(100);
 expect(await page.evaluate(()=>window.recorder.length)).toBe(1);await expect(page.locator('.mode-change')).toHaveCount(4);
 // A device registry that arrives later, or a renamed HomeBase, names the rows without a request.
 await page.evaluate(()=>{window.devices=card.ha.devices;card.hass={...card.ha,devices:undefined};});await expect(page.locator('.mode-change .mode-name').first()).toHaveText('select.homebase_2_guard_mode · Away');
 await page.evaluate(()=>{card.hass={...card.ha,devices:{...devices,'dev-hb':{...devices['dev-hb'],name_by_user:'Huis'}}};});
 await expect(page.locator('.mode-change .mode-name')).toHaveText(['HomeBase 2 · Away','Huis · Away','Huis · Off','Huis · Home']);expect(await page.evaluate(()=>window.recorder.length)).toBe(1);
});
test('a different Home Assistant connection or user cannot reuse cached or pending guard mode history (#509)',async({page})=>{
 await autoCard(page,{layout:'list',mode_changes:true});await modeHass(page);
 await page.evaluate(()=>{card.hass={...card.ha,user:{id:'first'}};});
 await showModeDay(page);await expect(page.locator('.mode-change')).toHaveCount(4);
 // The new connection sees the same registry. Its own history request is still pending.
 const remaining=await page.evaluate(()=>{
  card.ha.connection.dispatchEvent(new Event('disconnected'));
  card.hass={...card.ha,connection:new EventTarget(),callWS:()=>new Promise(resolve=>{window.lateHistory=resolve;})};
  return card.shadowRoot.querySelectorAll('.mode-change').length;
 });
 expect(remaining).toBe(0);
 await expect.poll(()=>page.evaluate(()=>typeof window.lateHistory)).toBe('function');
 // While the answer is on its way, another user gets a permission-filtered answer.
 await page.evaluate(async answer=>{
  window.reads=0;
  card.hass={...card.ha,user:{id:'second'},callWS:async()=>{reads++;return {};}};
  lateHistory(answer);
  await new Promise(resolve=>requestAnimationFrame(resolve));
 },modeAnswer);
 expect(await page.evaluate(()=>reads)).toBe(1);
 await expect(page.locator('.mode-change')).toHaveCount(0);
 await expect(page.locator('.event')).toHaveCount(5);
 // An ordinary update for this user keeps the answer, even when it was empty.
 await page.evaluate(()=>{card.hass={...card.ha,user:{id:'second'},entities:{...card.ha.entities}};});
 expect(await page.evaluate(()=>reads)).toBe(1);
});

test('the open calendar follows all detection and camera choices before a day is loaded (#532)',async({page})=>{
 await fakeNow(page,2026,8,6,12,0);
 await autoCard(page,{});
 const types={
  '2026-09-01':{'camera.front':['person','ring','motion']},
  '2026-09-02':{'camera.garden':['pet','linked']},
  '2026-09-03':{'camera.front':['vehicle'],'camera.garden':['person']},
  '2026-09-04':{'camera.front':['unclassified']},
 };
 const queries=[];
 await page.route('**/api/eufy_viewer/events?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.has('month'))return route.fulfill({json:{days:Object.keys(types)}});
  queries.push([params.get('date'),params.get('summary')]);
  return route.fulfill({json:{complete:true,types:types[params.get('date')]}});
 });
 await page.locator('summary').click();
 const dots=page.locator('.day.marked');
 await expect(dots).toHaveText(['1','2','3','4']);
 expect(queries).toEqual([]);
 await chooseTypes(page,'person');
 await expect(dots).toHaveText(['1','3']);
 await expect(page.locator('.legend')).toHaveText('• Recordings matching the filters');
 await chooseTypes(page,'pet');await expect(dots).toHaveText(['2']);
 await chooseTypes(page,'vehicle');await expect(dots).toHaveText(['3']);
 await chooseTypes(page,'linked');await expect(dots).toHaveText(['2']);
 await chooseTypes(page,'ring');await expect(dots).toHaveText(['1']);
 await chooseTypes(page,'motion');await expect(dots).toHaveText(['1']);
 await chooseTypes(page,'unclassified');await expect(dots).toHaveText(['4']);
 await chooseTypes(page,'person','pet');await expect(dots).toHaveText(['1','2','3']);
 await chooseCameras(page,'camera.front');await expect(dots).toHaveText(['1']);
 await expect(dots).toHaveAttribute('aria-label','2026-09-01 · recordings');
 await expect(page.locator('.day').nth(2)).toHaveAttribute('aria-label','2026-09-03');
 await chooseTypes(page);await expect(dots).toHaveText(['1','2','3','4']);
 await expect(page.locator('details')).toHaveAttribute('open','');
 expect(queries).toEqual(Object.keys(types).reverse().map(date=>[date,'types']));
 expect(await page.evaluate(()=>urls.some(url=>url.includes('thumbnail')))).toBe(false);
});

test('changing type while the month loads uses the latest choice and keeps the loaded list (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{auto_load:true});
 await expect(page.locator('.preview img')).toHaveCount(12);
 let reply;
 await page.route('**/api/eufy_viewer/events?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.has('month')){reply=()=>route.fulfill({json:{days:['2026-09-01','2026-09-05']}});return;}
  return route.fulfill({json:{complete:true,types:{'camera.front':[params.get('date')==='2026-09-01'?'vehicle':'person']}}});
 });
 await page.locator('summary').click();
 await expect.poll(()=>!!reply).toBe(true);
 await chooseTypes(page,'vehicle');
 await reply();
 await expect(page.locator('.marked')).toHaveText(['1']);
 await expect(page.locator('.event')).toHaveCount(0);
 await chooseTypes(page,'person');
 await expect(page.locator('.marked')).toHaveText(['5']);
 await expect(page.locator('.status')).toContainText('35 recordings');
 await expect(page.locator('.preview img')).toHaveCount(12);
});

test('a configured type keeps confirmed matches and signals an incomplete calendar (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{detection:'ring'});
 await page.route('**/api/eufy_viewer/events?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.has('month'))return route.fallback();
  return route.fulfill({json:{complete:params.get('date')==='2026-09-05',types:{'camera.front':['ring']}}});
 });
 await page.locator('summary').click();
 await expect(page.locator('.legend')).toContainText('Some days could not be checked');
 await expect(page.locator('.marked')).toHaveText(['5']);
 await chooseTypes(page);
 await expect(page.locator('.marked')).toHaveText(['1','5']);
 await expect(page.locator('.legend')).toContainText('all cameras');
});

test('All types and closing the calendar cancel a pending day check without stale dots (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{detection:'person'});
 await page.evaluate(()=>{
  window.checks=window.cancelled=0;
  const fetch=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=(path,init)=>path.includes('summary=types')?new Promise(resolve=>{
   checks++;
   init.signal.addEventListener('abort',()=>{cancelled++;resolve(Response.json({complete:true,types:{'camera.front':['person']}}));});
  }):fetch(path,init);
 });
 await page.locator('summary').click();
 await expect.poll(()=>page.evaluate(()=>checks)).toBe(1);
 await expect(page.locator('.marked')).toHaveCount(0);
 await chooseTypes(page);
 await expect.poll(()=>page.evaluate(()=>cancelled)).toBe(1);
 await expect(page.locator('.marked')).toHaveText(['1','5']);
 await chooseTypes(page,'person');
 await expect.poll(()=>page.evaluate(()=>checks)).toBe(2);
 await page.locator('summary').click();
 await expect.poll(()=>page.evaluate(()=>cancelled)).toBe(2);
 await expect(page.locator('.marked')).toHaveCount(0);
});

test('a day tap interrupts the month, then the open calendar resumes with the chosen type (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{});
 let months=0;
 await page.route('**/api/eufy_viewer/events?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.has('month')){
   if(++months===1)return;
   // The retried month still omits the freshly confirmed day.
   return route.fulfill({json:{days:['2026-09-01']}});
  }
  if(params.has('summary'))return route.fulfill({json:{complete:true,types:{'camera.front':[params.get('date')==='2026-09-05'?'pet':'person']}}});
  return route.fallback();
 });
 await page.locator('summary').click();
 await expect.poll(()=>months).toBe(1);
 await page.getByRole('button',{name:'2026-09-05',exact:true}).click();
 await expect(page.locator('.status')).toContainText('105 recordings');
 await chooseTypes(page,'pet');
 await expect(page.locator('.legend')).toHaveText('• Recordings matching the filters');
 await expect(page.locator('.marked')).toHaveText(['5']);
 expect(months).toBe(2);
 await chooseTypes(page);
 await expect(page.locator('.marked')).toHaveText(['1','5']);
});

test('a failed day tap leaves an interrupted month retryable (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{auto_load:true});
 await expect(page.locator('.preview img')).toHaveCount(12);
 let months=0;
 await page.route('**/api/eufy_viewer/events?**',route=>{
  if(new URL(route.request().url()).searchParams.has('month')){
   if(++months===1)return;
   return route.fallback();
  }
  return route.fulfill({status:503,json:{error:'history_incomplete'}});
 });
 await page.locator('summary').click();
 await expect.poll(()=>months).toBe(1);
 await chooseTypes(page,'person');
 await page.getByRole('button',{name:'2026-09-05',exact:true}).click();
 await expect(page.locator('.status')).toContainText('complete day could not be confirmed');
 await expect(page.locator('.legend')).toContainText('Some days could not be checked');
 await chooseTypes(page);
 await expect(page.locator('.marked')).toHaveText(['1','5']);
 await expect(page.locator('.status')).toContainText('complete day could not be confirmed');
});

test('a fresh day can add a dot and changing to unavailable cameras clears previous dots (#532)',async({page})=>{
 await fakeNow(page,2026,8,5,12,0);
 await autoCard(page,{detection:'person'});
 await page.route('**/api/eufy_viewer/events?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.has('month'))return route.fulfill({json:{days:['2026-09-01']}});
  if(params.has('summary'))return route.fulfill({json:{complete:true,types:{'camera.front':['person']}}});
  return route.fallback();
 });
 await page.locator('summary').click();
 await expect(page.locator('.marked')).toHaveText(['1']);
 await page.getByRole('button',{name:'2026-09-05',exact:true}).click();
 await expect(page.locator('.marked')).toHaveText(['1','5']);
 await page.evaluate(()=>card.setConfig({entities:['camera.unavailable'],detection:'person'}));
 await expect(page.locator('.marked')).toHaveCount(0);
 await expect(page.locator('.legend')).toBeEmpty();
});

test('HomeBase 2 bounded history keeps preview and playback handles separate in a mixed account',async({page})=>{
  const play='e'.repeat(32);
  const items=[{...rows[0],preview:true,playback_id:play},{...rows[2],preview:true},rows[1]];
  await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{complete:false,preview_entities:['camera.front'],recordings:items}}));
  await page.evaluate(()=>{
    const current=card.ha.states;
    card.hass={...card.ha,user:{is_admin:true},states:{...current,'camera.front':{state:'idle',attributes:{
      viewer_card:true,viewer_recording_delete:true,friendly_name:'Front',capabilities:{
        recordings:{available:false},recordingPreviews:{available:true},recordingPlayback:{available:true},
      },
    }}}};
  });
  await page.getByRole('button',{name:'Show recordings',exact:true}).click();
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.preview img')).toHaveCount(3);
  await expect(page.locator('.event').nth(1)).toBeDisabled();
  await expect(page.locator('.event').nth(1)).toContainText('Preview only');
  await expect(page.locator('.select-toggle')).toBeHidden();
  expect(await page.evaluate(()=>urls.some(url=>url.includes('/playback')))).toBe(false);
  await page.locator('.event').first().click();
  await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
  expect(await page.evaluate(()=>urls.find(url=>url.includes('/playback')))).toContain('/'+play+'/playback');
  await expect(page.locator('.delete-one')).toBeHidden();
  await page.getByRole('button',{name:'Next recording',exact:true}).click();
  await expect(page.locator('.player-title')).toContainText('Garden');
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.evaluate(()=>{const state=card.ha.states['camera.front'];state.attributes.capabilities.recordingPlayback.available=false;card.hass={...card.ha,language:'nl'};});
  await expect(page.locator('.event').first()).toBeDisabled();
  await expect(page.locator('.event').first()).toContainText('Alleen voorbeeldbeeld');
  await expect(page.locator('.status')).toContainText('kunnen ontbreken');
});

test('partial HomeBase 2 lists beyond 20 keep preview rights and restore the warning on an empty unverified day',async({page})=>{
  await page.evaluate(()=>{
    card.ha.states['camera.front'].attributes.capabilities={recordings:{available:false},recordingPreviews:{available:true}};
    card.hass={...card.ha};
  });
  const items=Array.from({length:25},(_,i)=>({...rows[0],preview:true,id:i.toString(16).padStart(32,'0')}));
  let populated=true;
  await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{complete:false,preview_entities:['camera.front'],recordings:populated?items:[]}}));
  const show=page.getByRole('button',{name:'Show recordings',exact:true});
  await show.click();
  await expect(page.locator('.status')).toContainText('25');
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.event').first()).toBeDisabled();
  await expect(page.locator('.select-toggle')).toBeHidden();
  populated=false;
  await show.click();
  await expect(page.locator('.status')).toContainText('may be missing');
});

test('HomeBase 2 empty preview is visibly limited and never masks an incomplete full day',async({page})=>{
  await page.evaluate(()=>{
    const front=card.ha.states['camera.front'];
    front.attributes.capabilities={recordings:{available:false},recordingPreviews:{available:true}};
    card.hass={...card.ha};
  });
  let coverage=['camera.front'];
  await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{complete:false,preview_entities:coverage,recordings:[]}}));
  const show=page.getByRole('button',{name:'Show recordings',exact:true});
  await show.click();
  await expect(page.locator('.status')).toContainText('No matching recordings in this list');
  await expect(page.locator('.status')).toContainText('may be missing');
  coverage.push('camera.garden');
  await show.click();
  await expect(page.locator('.status')).toContainText('complete day could not be confirmed');
});

test('an empty day follows the selected HomeBase while the calendar stays open', async ({page}) => {
  await page.evaluate(()=>{
    card.ha.states['camera.front'].attributes.capabilities={
      recordings:{available:false},recordingPreviews:{available:true},
    };
    card.hass={...card.ha};
  });
  await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:
    route.request().url().includes('month=') ? {days:[],scope:'homebase'}
      : {complete:false,preview_entities:['camera.front'],recordings:[]}}));
  await chooseCameras(page,'camera.garden');
  await page.getByRole('button',{name:'Show recordings',exact:true}).click();
  const status=page.locator('.status');
  await expect(status).toHaveText('No recordings for this camera and day.');
  await page.locator('summary').click();
  await expect(page.locator('.month')).toBeVisible();
  await chooseCameras(page,'camera.front');
  await expect(status).toContainText('may be missing');
  await chooseCameras(page,'camera.garden');
  await expect(status).toHaveText('No recordings for this camera and day.');
});

// The calendar marks 1 and 5 September. Days load per date from `days`, by default empty and ended without an error.
const homeBase2=async(page,{cameras=['camera.front','camera.garden'],days={},config={},today=20}={})=>{
  await fakeNow(page,2026,8,today,12,0);
  await autoCard(page,config);
  await page.route('**/api/eufy_viewer/events?**',route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.has('month'))return route.fallback();
    const day=days[params.get('date')]??{};
    if(day.status)return route.fulfill(day);
    const listed=params.get('entities').split(',').filter(id=>cameras.includes(id));
    return route.fulfill({json:{complete:false,preview_entities:listed,previews_ended:true,recordings:[],...day}});
  });
  await page.evaluate(cameras=>{
    const states=structuredClone(card.ha.states);
    for(const id of cameras)states[id].attributes.capabilities={recordings:{available:false},recordingPreviews:{available:true}};
    card.hass={...card.ha,states};
  },cameras);
};
const openDay=async(page,day)=>{
  const answer=page.waitForResponse(response=>response.url().includes('date='+day));
  await page.locator(`.day[data-day="${day}"]`).click();
  await answer;
  await expect(page.locator('.status')).not.toHaveText('Loading recordings…');
};
const openCalendar=async page=>{
  await page.locator('summary').click();
  await expect(page.locator('.marked')).toHaveText(['1','5']);
};

test('an empty HomeBase 2 day keeps its activity mark as a hollow dot',async({page})=>{
  await homeBase2(page);
  await openCalendar(page);
  const legend=page.locator('.legend'),day=page.locator('.day[data-day="2026-09-05"]');
  await expect(legend).toHaveText('• Activity on this HomeBase');
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveText(['5']);
  await expect(day).toHaveAttribute('aria-label','2026-09-05 · Activity, but no recordings in the list');
  expect(await day.evaluate(e=>getComputedStyle(e,':after').content)).toBe('"◦"');
  await expect(legend).toHaveText('• Activity on this HomeBase ◦ Activity, but no recordings in the list');
  await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
  await expect(legend).toHaveText('• Activiteit op deze HomeBase ◦ Activiteit, maar geen opnames in de lijst');
  // Another day keeps the result, and opening the calendar again keeps that of the shown day.
  await openDay(page,'2026-09-01');
  await expect(page.locator('.unlisted')).toHaveText(['1','5']);
  await page.locator('summary').click();
  await page.locator('summary').click();
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveText(['1']);
});

test('reopening the calendar fills the dot of an empty today, which can have new activity',async({page})=>{
  await homeBase2(page,{today:5});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
  await page.locator('summary').click();
  await openCalendar(page);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

test('a list of today no longer hollows its dot after midnight',async({page})=>{
  await homeBase2(page,{today:5});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
  await fakeNow(page,2026,8,6,8,0);
  await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await page.locator('summary').click();
  await openCalendar(page);
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
});

test('a HomeBase 2 dot is hollow only while the list covers every camera',async({page})=>{
  await homeBase2(page);
  const garden=available=>page.evaluate(available=>{
    window.garden??=card.ha.states['camera.garden'];
    card.hass={...card.ha,entities:{'camera.garden':{entity_id:'camera.garden',platform:'eufy_viewer'}},
      states:{...card.ha.states,'camera.garden':available?window.garden:{state:'unavailable',attributes:{}}}};
  },available);
  await garden(false);
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveCount(0);
  // The camera returns, which closes the calendar. The shown list never requested its recordings.
  await garden(true);
  await openCalendar(page);
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
});

for(const [reason,hollow] of [['standalone_recordings_unverified',['5']],['camera_media_unverified',[]]])
test('a camera without recordings, '+reason+', '+(hollow.length?'cannot have marked':'can have marked')+' a HomeBase 2 day',async({page})=>{
  await homeBase2(page);
  await page.evaluate(reason=>{
    card.hass={...card.ha,states:{...card.ha.states,'camera.other':{state:'idle',attributes:{viewer_card:true,capabilities:{recordings:{available:false,status:'unsupported',reason}}}}}};
  },reason);
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.unlisted')).toHaveText(hollow);
});

test('an empty reload that did not end normally keeps a hollow HomeBase 2 dot',async({page})=>{
  const days={};
  await homeBase2(page,{days});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
  days['2026-09-05']={previews_ended:undefined};
  await openDay(page,'2026-09-05');
  await expect(page.locator('.unlisted')).toHaveText(['5']);
  days['2026-09-05']={recordings:[{...rows[0],preview:true}]};
  await openDay(page,'2026-09-05');
  await expect(page.locator('.event')).toHaveCount(1);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

test('a camera or type filter does not hollow a HomeBase 2 day with recordings',async({page})=>{
  await homeBase2(page,{days:{'2026-09-05':{recordings:[{...rows[0],preview:true}]}}});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.event')).toHaveCount(1);
  await chooseCameras(page,'camera.garden');
  await expect(page.locator('.event')).toHaveCount(0);
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await chooseCameras(page);
  await chooseTypes(page,'vehicle');
  await expect(page.locator('.event')).toHaveCount(0);
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await chooseTypes(page);
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

for(const [name,day] of [
  ['a failed load',{status:503,json:{error:'history_incomplete'}}],
  ['a read that did not end normally, or an older bridge',{previews_ended:undefined}],
])test(name+' leaves the HomeBase 2 dot filled',async({page})=>{
  await homeBase2(page,{days:{'2026-09-05':day}});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.status')).toContainText(day.status?'could not be confirmed':'may be missing');
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

test('a cancelled load leaves the HomeBase 2 dot filled',async({page})=>{
  await homeBase2(page);
  await openCalendar(page);
  await page.evaluate(()=>{
    const fetch=card.ha.fetchWithAuth;
    card.ha.fetchWithAuth=(path,init)=>path.includes('date=')?new Promise((_,reject)=>{window.asked=true;init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}):fetch(path,init);
  });
  await page.locator('.day[data-day="2026-09-05"]').click();
  await expect.poll(()=>page.evaluate(()=>window.asked)).toBe(true);
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

for(const [name,options] of [
  ['a mixed card',{cameras:['camera.front']}],
  ['a card limited to one HomeBase 2 camera',{config:{entities:['camera.front']}}],
])test(name+' keeps a filled dot, because another camera can have marked the day',async({page})=>{
  await homeBase2(page,options);
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.legend')).toHaveText('• Activity on this HomeBase');
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
});

test('an empty HomeBase 3 day keeps its dot and legend',async({page})=>{
  await homeBase2(page,{cameras:[],days:{'2026-09-05':{complete:true,preview_entities:undefined}}});
  await openCalendar(page);
  await openDay(page,'2026-09-05');
  await expect(page.locator('.status')).toHaveText('No recordings for this camera and day.');
  await expect(page.locator('.marked')).toHaveText(['1','5']);
  await expect(page.locator('.unlisted')).toHaveCount(0);
  await expect(page.locator('.day[data-day="2026-09-05"]')).toHaveAttribute('aria-label','2026-09-05 · recordings');
  await expect(page.locator('.legend')).toHaveText('• Recordings on this HomeBase (all cameras)');
});

test('the delete notice follows an empty HomeBase 2 filter after removing the last full-history entry', async ({page})=>{
  await deleter(page);
  await page.evaluate(()=>{
    card.ha.states['camera.front'].attributes.capabilities={
      recordings:{available:false},recordingPreviews:{available:true},
    };
    card.hass={...card.ha};
  });
  await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:
    route.request().url().includes('month=') ? {days:[],scope:'homebase'}
      : {complete:false,preview_entities:['camera.front'],recordings:[rows[1]]}}));
  await chooseCameras(page,'camera.garden');
  await page.getByRole('button',{name:'Show recordings',exact:true}).click();
  await page.locator('summary').click();
  await expect(page.locator('.month')).toBeVisible();
  await page.getByRole('button',{name:'Select',exact:true}).click();
  await page.getByRole('button',{name:'Select all',exact:true}).click();
  await page.locator('.delete-selected').click();
  await page.locator('.confirm-delete').click();
  await expect(page.locator('.status')).toContainText('1 deleted · No recordings');
  await chooseCameras(page,'camera.front');
  await expect(page.locator('.status')).toContainText('may be missing');
  await expect(page.locator('.status')).not.toContainText('No recordings for this camera and day.');
});

for(const [name,layout,width] of [['list','list',900],['list at its smallest width with Delete beside it','list',656],['medium list','list',500],['narrow list','list',340],['grid','grid',900]])
test('a recording with its own Delete keeps its full size in the '+name,async({page})=>{
 await page.setViewportSize({width,height:900});
 await autoCard(page,{layout});
 // The first recording has no Delete of its own and shows the normal size.
 await page.route('**/api/eufy_viewer/events?**',route=>route.fulfill({json:{complete:false,preview_entities:['camera.front'],
   recordings:[2,1,0].map(n=>({...rows[n],entity_id:'camera.front',preview:true,playback_id:'d'.repeat(31)+n,...(n<2?{deletion_id:'c'.repeat(31)+n}:{})}))}}));
 await page.evaluate(()=>{
   card.hass={...card.ha,language:'nl',user:{is_admin:true},states:{'camera.front':{state:'idle',attributes:{
     viewer_card:true,friendly_name:'Veranda',capabilities:{recordings:{available:false},recordingPreviews:{available:true},recordingPlayback:{available:true}},
   }}}};
 });
 await page.getByRole('button',{name:'Opnames tonen',exact:true}).click();
 await expect(page.locator('.single-event')).toHaveCount(2);
 await expect(page.locator('.event-time').first()).toContainText('▶');
 const boxes=await page.locator('.tiles').evaluate(root=>[...root.children].map(item=>{
   const box=e=>e&&(({left,right,top,bottom,width,height})=>({left,right,top,bottom,width,height}))(e.getBoundingClientRect());
   return {item:box(item),event:box(item.matches('.event')?item:item.querySelector('.event')),preview:box(item.querySelector('.preview')),
     name:box(item.querySelector('.camera-name')),remove:box(item.querySelector('.single-delete'))};
 }));
 if(layout==='list')expect(await page.locator('.tiles > *').evaluateAll(items=>items.map(item=>getComputedStyle(item).borderBottomWidth))).toEqual(['1px','1px','0px']);
 const plain=boxes[0];
 for(const row of boxes.slice(1)){
   expect(row.item.width).toBeCloseTo(plain.item.width,0);
   expect(row.preview.width).toBeCloseTo(plain.preview.width,0);
   // The camera name stays on one line.
   expect(row.name.height).toBeCloseTo(plain.name.height,0);
   expect(row.remove.right).toBeLessThanOrEqual(row.item.right+.5);
   if(layout==='list'&&width>600){
     expect(row.remove.left).toBeGreaterThan(row.event.right);
     expect(Math.abs((row.remove.top+row.remove.bottom)-(row.event.top+row.event.bottom))/2).toBeLessThan(2);
   }else{
     expect(row.event.width).toBeCloseTo(plain.event.width,0);
     expect(row.remove.top).toBeGreaterThanOrEqual(row.event.bottom);
   }
 }
});

for(const [outcome,message,reason] of [['confirmed','1 deleted'],['rejected','Deletion rejected'],['unknown','Outcome unknown'],
 ['rejected','HomeBase is busy','busy'],['rejected','Selection expired','expired'],['rejected','Recording changed','changed'],
 ['rejected','did not delete','station'],['rejected','Nothing sent','disconnected']])
test('T8010 single deletion '+outcome+' '+(reason??''),async({page})=>{
 const deletion_id='c'.repeat(32),requests=[];
 let reads=0;
 await page.route('**/api/eufy_viewer/events?**',route=>{
   reads++;
   return route.fulfill({json:{complete:false,preview_entities:['camera.front'],recordings:reads>1&&outcome==='confirmed'?[]:[{...rows[0],preview:true,deletion_id}]}});
 });
 await page.route('**/api/eufy_viewer/events/delete',route=>{
   requests.push(route.request().postDataJSON());
   return route.fulfill({json:{outcome,reason}});
 });
 await page.evaluate(()=>{
   card.hass={...card.ha,user:{is_admin:true},states:{'camera.front':{state:'idle',attributes:{
     viewer_card:true,friendly_name:'Front',capabilities:{recordings:{available:false},recordingPreviews:{available:true}},
   }}}};
 });
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await expect(page.locator('.select-toggle')).toBeHidden();
 await page.locator('.single-delete').click();
 await expect(page.locator('.confirm-title')).toContainText('Front · '+rows[0].start.replace('T',' '));
 expect(requests).toEqual([]);
 await page.locator('.confirm-delete').click();
 await expect(page.locator('.status')).toContainText(message);
 expect(requests).toEqual([{entity_id:'camera.front',deletion_id}]);
 expect(reads).toBe(2);
});

test('camera tracks are optional, respect filters and advance only inside the chosen track',async({page})=>{
 const clips=rows.slice(0,4).map((row,i)=>({...row,end:rows[i+1].start,thumbnail:false,track_next_id:i<2?rows[i+1].id:undefined})).reverse();
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings:clips}}));
 await page.locator('.show').click();
 await expect(page.locator('.event')).toHaveCount(4);
 expect((await page.evaluate(()=>urls))[0]).not.toContain('tracking');
 await expect(page.locator('.play-track')).toHaveCount(0);
 await page.locator('.track-toggle').click();
 await expect(page.locator('.play-track')).toHaveCount(1);
 await expect(page.locator('.track-expand')).toHaveText('3 clips');
 await expect(page.locator('.track-clips .event')).toHaveCount(3);
 expect((await page.evaluate(()=>urls))[1]).toContain('&tracking=1');
 await chooseCameras(page,'camera.front');
 await expect(page.locator('.play-track')).toHaveCount(0);
 await expect(page.locator('.track-hint')).toBeVisible();
 await chooseCameras(page);
 await page.locator('.play-track').first().click();
 await expect(page.locator('.track-line button')).toHaveCount(3);
 await expect(page.locator('.track-line [aria-current]')).toContainText('12:00:00');
 await expect(page.locator('.previous')).toBeDisabled();
 await expect(page.locator('.track-line [aria-current]')).toContainText('Garden',{timeout:7500});
 await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
 await expect(page.locator('.track-line [aria-current]')).toContainText('12:00:02',{timeout:7500});
 await expect(page.locator('.next')).toBeDisabled();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.ended)).toBe(true);
 expect(await page.evaluate(()=>urls.filter(u=>u.includes('/playback?')))).toHaveLength(3);
 await page.locator('.track-line button').first().click();
 await expect(page.locator('.player-title')).toContainText('12:00:00');
 await page.getByRole('button',{name:'Close',exact:true}).click();
 await page.locator('.track-expand').click();
 await page.locator('.track-clips .event').last().click();
 await expect(page.locator('.track-line')).toBeHidden();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.ended)).toBe(true);
 await expect(page.locator('.player-title')).toContainText('12:00:02');
});
test('camera tracks ignore forks, missing targets and backward or same-camera chains',async({page})=>{
 const clips=[2,2,0,9,6,null,null].map((next,i)=>({...rows[i],thumbnail:false,track_next_id:next===null?undefined:rows[next].id}));
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings:clips}}));
 await page.locator('.track-toggle').click();
 await expect(page.locator('.event')).toHaveCount(7);
 await expect(page.locator('.play-track')).toHaveCount(0);
 await expect(page.locator('.track-hint')).toBeVisible();
});
test('a camera leaving during a track cancels playback and prevents later requests',async({page})=>{
 const clips=[{...rows[0],thumbnail:false,track_next_id:rows[1].id},{...rows[1],thumbnail:false}];
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings:clips}}));
 await page.setViewportSize({width:320,height:680});
 await page.locator('.track-toggle').click();
 await page.locator('.play-track').last().click();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await expect(page.locator('.track-line')).toHaveAttribute('aria-label','Camerareeksen');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
 await page.evaluate(()=>{card.hass={...card.ha,states:{'camera.front':card.ha.states['camera.front']}};});
 await expect(page.locator('dialog[open]')).toHaveCount(0);
 await expect(page.locator('.play-track')).toHaveCount(0);
 await page.locator('video').dispatchEvent('ended');
 await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
 expect(await page.evaluate(()=>urls.filter(u=>u.includes('/playback?')))).toHaveLength(1);
});
for (const swap of ['user','in-place user','in-place connection'])
test('a camera track stops when HA changes the '+swap,async({page})=>{
 const clips=[{...rows[0],thumbnail:false,track_next_id:rows[1].id},{...rows[1],thumbnail:false}];
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings:clips}}));
 await page.evaluate(()=>{card.hass={...card.ha,user:{id:'first'}};});
 await page.locator('.track-toggle').click();
 await page.locator('.play-track').first().click();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 await page.evaluate(swap=>{
  if(swap==='user')card.hass={...card.ha,user:{id:'second'}};
  else {
   const ha=card.ha;
   if(swap==='in-place user')ha.user.id='second';
   else ha.connection=new EventTarget();
   card.hass=ha;
  }
 },swap);
 await expect(page.locator('dialog[open]')).toHaveCount(0);
 await expect(page.locator('.event')).toHaveCount(0);
 await expect(page.locator('.track-toggle')).toHaveAttribute('aria-pressed','false');
 await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
 expect(await playbacks(page)).toHaveLength(1);
});
test('a notification link leaves camera tracks even when extended history fails',async({page})=>{
 await linkHass(page);
 await page.route('**/api/eufy_viewer/events?**',r=>r.request().url().includes('tracking=1')
   ?r.fulfill({status:503,json:{error:'history_incomplete'}}):r.fallback());
 await page.locator('.track-toggle').click();
 await expect(page.locator('.status')).toContainText('complete day');
 await openLink(page,'?eufy_play=FRONT1&eufy_at=2026-09-05T10:00:30Z');
 await expect.poll(()=>playbacks(page)).toEqual([linkedPlayback]);
 await expect(page.locator('.track-toggle')).toHaveAttribute('aria-pressed','false');
});
test('the tracks button follows full recording access with unchanged camera names',async({page})=>{
 const change=available=>page.evaluate(available=>{
  const id='camera.garden',cam=card.ha.states[id];
  const attributes={...cam.attributes,capabilities:{recordingPreviews:{available:true},recordings:{available}}};
  card.hass={...card.ha,states:{...card.ha.states,[id]:{...cam,attributes}}};
 },available);
 await change(false);
 await expect(page.locator('.track-toggle')).toBeHidden();
 await change(true);
 await expect(page.locator('.track-toggle')).toBeVisible();
});

const trackPair = rows.slice(0,2).map((r,i)=>({...r, start:rows[i*2].start,end:rows[i*2+2].start,track_next_id:i?undefined:rows[1].id}));
async function loadTrack(page, recordings=trackPair) {
 await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:true,recordings}}));
 await page.locator('.track-toggle').click();
 await expect(page.locator('.play-track')).toHaveCount(1);
}
test('Home Assistant preview mode keeps ordinary recordings and camera tracks visible',async({page})=>{
 // The dashboard assigns preview to the custom card, even outside the editor.
 await page.evaluate(()=>{card.preview=false;});
 await page.getByRole('button',{name:'Show recordings',exact:true}).click();
 await expect(page.locator('.status')).toContainText('105 recordings');
 await expect(page.locator('.event .preview img')).toHaveCount(12);
 await page.evaluate(()=>{card.preview=true;});
 await loadTrack(page);
 await expect(page.locator('.track-cover img')).toHaveCount(2);
 await page.locator('.play-track').click();
 await expect(page.locator('.player-title')).toContainText('Front');
});

test('a camera track spans page boundaries once, selection still addresses each clip',async({page})=>{
 await page.evaluate(()=>{
  for(const s of Object.values(card.ha.states))s.attributes.viewer_recording_delete=true;
  card.hass={...card.ha,user:{is_admin:true}};
 });
 await loadTrack(page,[...rows.slice(4,15),...trackPair]);
 await expect(page.locator('.pagination')).toBeHidden();
 await expect(page.locator('.track-cover img')).toHaveCount(2);
 await expect(page.locator('.track-duration')).toHaveText('0:04');
 await expect(page.locator('.track-info')).toContainText('Front → Garden');
 await expect(page.locator('.track-clips')).toBeHidden();
 await page.locator('.select-toggle').click();
 await expect(page.locator('.play-track')).toBeDisabled();
 await page.locator('.track-clips .event').first().click();
 await expect(page.locator('.track-clips [aria-pressed=true]')).toHaveCount(1);
 await expect(page.locator('.select-count')).toContainText('1');
 await page.locator('.select-cancel').click();
 await expect(page.locator('.track-clips')).toBeHidden();
 expect(await playbacks(page)).toEqual([]);
});
test('a camera track prepares only its successor, keeps the stage fixed and restarts from the first camera',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const portrait=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=180x320:rate=15','-t','2','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
 await page.route('**/playback/'+rows[1].id+'?*',route=>route.fulfill({contentType:'video/mp4',body:portrait}));
 await loadTrack(page);
 await page.locator('.play-track').click();
 const stage=page.locator('.stage'), video=page.locator('video'), box=await stage.boundingBox();
 await expect(page.locator('.lane')).toHaveCount(2);
 await expect(page.locator('.recording-controls')).toBeHidden();
 await expect.poll(()=>playbacks(page)).toHaveLength(2);
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.pause-icon')).toBeVisible();
 await expect(page.locator('.volume-icon')).toBeVisible();
 await page.locator('.track-transport').click();
 await expect(page.locator('.play-icon')).toBeVisible();
 await page.locator('.track-transport').click();
 await expect.poll(()=>video.evaluate(v=>v.videoHeight)).toBe(320);
 expect(await stage.boundingBox()).toEqual(box);
 expect(await playbacks(page)).toHaveLength(2);
 await expect.poll(()=>video.evaluate(v=>v.ended)).toBe(true);
 await expect(page.locator('.elapsed-time')).toHaveText('0:04');
 await page.locator('.track-replay').click();
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect.poll(()=>video.evaluate(v=>v.videoWidth)).toBe(320);
 await page.locator('.track-options').click();
 await expect(page.locator('.recording-mode')).toBeVisible();
 await page.locator('.player-bar .close').click();
 await expect.poll(()=>page.evaluate(()=>released.length===urls.filter(x=>x.includes('/playback?')).length)).toBe(true);
});
test('a camera track cancels pending preparation on close and releases a late reply',async({page})=>{
 await loadTrack(page);
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')){
    const response=await original(path,{...init,signal:undefined});
    init.signal.addEventListener('abort',()=>{window.cancelled=true;});
    await new Promise(resolve=>{window.finish=resolve;});
    return response;
   }
   return original(path,init);
  };
 });
 await page.locator('.play-track').click();
 await page.waitForFunction(()=>window.finish!==undefined);
 await page.locator('.player-bar .close').click();
 expect(await page.evaluate(()=>window.cancelled)).toBe(true);
 await page.evaluate(()=>window.finish());
 await expect.poll(()=>page.evaluate(()=>released.slice().sort())).toEqual(trackPair.map(c=>'/api/eufy_viewer/playback/'+c.id));
 await expect(page.locator('video')).not.toHaveAttribute('src',/.+/);
});
test('a failed camera track preload falls back on demand, a drag only seeks on commit',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page);
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')&&!window.failedNext){
    window.failedNext=true;
    return Promise.resolve(new Response('{}',{status:503}));
   }
   return original(path,init);
  };
 });
 await page.locator('.play-track').click();
 await page.waitForFunction(()=>window.failedNext);
 await page.locator('video').evaluate(v=>v.pause());
 const range=page.locator('.track-seek');
 await range.evaluate(r=>{for(const t of ['3','1','2.5']){r.value=t;r.dispatchEvent(new Event('input'));}});
 expect(await playbacks(page)).toHaveLength(1);
 await range.dispatchEvent('change');
 await expect.poll(()=>playbacks(page)).toHaveLength(2);
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.paused && v.currentTime)).toBeCloseTo(.5,1);
});

const threeClips = rows.slice(0,3).map((r,i)=>({...r,start:rows[i*2].start,end:rows[i*2+2].start,track_next_id:rows[i+1]?.id}));
test('skipping the pending camera lets the bridge observe cancellation before a new request',async({page})=>{
 await loadTrack(page,threeClips);
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')){
    window.pendingNext=true;
    return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{
      window.cancelTime=performance.now();
      reject(new DOMException('Aborted','AbortError'));
    }));
   }
   if(init?.method==='POST' && window.pendingNext && !(performance.now()-window.cancelTime>=500))
    return Promise.resolve(new Response('{"error":"recording_busy"}',{status:409}));
   return original(path,init);
  };
 });
 await page.locator('.play-track').click();
 await page.waitForFunction(()=>window.pendingNext);
 await page.locator('.lane button[aria-label^="3/"]').click();
 await expect(page.locator('.player-title')).toContainText('3/3');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
 expect(await page.evaluate(()=>window.cancelTime)).toBeGreaterThan(0);
});

test('closing during a handoff aborts the next preparation before the old DELETE returns',async({page})=>{
 await loadTrack(page);
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')){
    window.pendingNext=true;
    return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{
     window.abortedNext=true;
     reject(new DOMException('Aborted','AbortError'));
    }));
   }
   if(init?.method==='DELETE')await new Promise(resolve=>{window.finishDelete=resolve;});
   return original(path,init);
  };
 });
 await page.locator('.play-track').click();
 await page.waitForFunction(()=>window.pendingNext);
 await page.locator('.next').click();
 await page.waitForFunction(()=>window.finishDelete!==undefined);
 await page.locator('.player-bar .close').click();
 expect(await page.evaluate(()=>{const aborted=window.abortedNext;window.finishDelete();return aborted;})).toBe(true);
});

test('the same track time lands at the same fraction inside and across clips',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page,trackPair.map((r,i)=>({...r,start:rows[10*i].start,end:rows[10*i+10].start})));
 await page.locator('.play-track').click();
 const video=page.locator('video');
 await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 // Chromium can revise the fragmented MP4 duration by one frame after a seek.
 // Compare each position to the duration available when the seek was made.
 await video.evaluate(v=>{
  v.pause();
  v.addEventListener('loadeddata',()=>{window.loadedDuration=v.duration;},{once:true});
 });
 const seek=t=>page.locator('.track-seek').evaluate((r,t)=>{
  const duration=r.getRootNode().querySelector('video').duration;
  r.value=String(t);
  r.dispatchEvent(new Event('change'));
  return duration;
 },t);
 await seek(15);
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/window.loadedDuration || 0)).toBeCloseTo(.5,2);
 const duration=await seek(18);
 await expect.poll(()=>video.evaluate((v,d)=>v.paused && !v.seeking && v.currentTime/d || 0,duration)).toBeCloseTo(.8,2);
});

test('the last camera can be replayed independently after the track ends',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page);
 await page.locator('.play-track').click();
 await page.locator('.next').click();
 await expect(page.locator('.track-replay')).toBeVisible({timeout:8000});
 const previousRequests=await playbacks(page);
 await page.locator('.track-options').click();
 await page.locator('.lane button[aria-current]').click();
 await expect.poll(()=>page.locator('video').evaluate(v=>!v.paused && v.currentTime>.25)).toBe(true);
 await expect(page.locator('.player-title')).toContainText('Garden');
 expect(await playbacks(page)).toEqual(previousRequests);
});

test('a track drag keeps its target through the end of a clip',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page,threeClips);
 await page.locator('.play-track').click();
 await expect.poll(()=>page.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0);
 const range=page.locator('.track-seek');
 await range.evaluate(r=>{r.value='5';r.dispatchEvent(new Event('input'));});
 await expect.poll(()=>page.locator('video').evaluate(v=>v.ended || v.hidden || v.src.includes('000002?'))).toBe(true);
 await expect(range).toHaveValue('5');
 await range.dispatchEvent('change');
 await expect(page.locator('.player-title')).toContainText('3/3');
 await expect.poll(()=>page.locator('video').evaluate(v=>!v.paused && v.currentTime>=1)).toBe(true);
});

test('external Play restarts the full track with the browser controls hidden',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page);
 await page.locator('.play-track').click();
 await page.locator('.next').click();
 await expect(page.locator('.track-replay')).toBeVisible({timeout:8000});
 const video=page.locator('video');
 expect(await video.evaluate(v=>v.controls)).toBe(false);
 await video.evaluate(v=>{void v.play().catch(()=>{});});
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect.poll(()=>video.evaluate(v=>!v.paused && v.currentTime>.1)).toBe(true);
});

for(const reopen of [false,true])test('a format change during handoff waits for a pending transfer to stop'+(reopen?' after reopening':''),async({page})=>{
 await loadTrack(page);
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && window.stopTime!==undefined && window.replacement===undefined){
    window.replacement={path,delay:performance.now()-window.stopTime};
    return original(path,init);
   }
   if(init?.method==='POST' && path.includes('camera.garden') && !window.pendingNext){
    window.pendingNext=true;
    return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{
     window.stopTime=performance.now();
     reject(new DOMException('Aborted','AbortError'));
    }));
   }
   if(init?.method==='DELETE' && !window.allowDelete)return new Promise(resolve=>{window.allowDelete=()=>resolve(original(path,init));});
   return original(path,init);
  };
 });
 await page.locator('.play-track').click();
 await page.waitForFunction(()=>window.pendingNext);
 await page.locator('.next').click();
 await page.waitForFunction(()=>window.allowDelete!==undefined);
 await page.evaluate(()=>{localStorage.setItem('eufy-viewer.recording-mode','h264');window.allowDelete();});
 await page.waitForFunction(()=>window.stopTime!==undefined);
 if(reopen){
  await page.locator('.player-bar .close').click();
  await page.locator('.play-track').click();
 }
 const first=await (await page.waitForFunction(()=>window.replacement)).jsonValue();
 expect(first.delay).toBeGreaterThanOrEqual(700);
 expect(first.path).toContain(reopen?'camera.front':'camera.garden');
 await expect.poll(()=>page.locator('video').evaluate(v=>v.videoWidth)).toBe(320);
});

// #591: the same HomeBase second has one position, even on a different camera.
function timedTrack(intervals) {
 return intervals.map(([camera,start,end],i)=>({...rows[i],entity_id:'camera.'+camera,
  start:rows[start].start,end:rows[end].start,track_next_id:i+1<intervals.length?rows[i+1].id:undefined}));
}
const nestedTrack=timedTrack([['front',0,40],['garden',8,16],['garden',24,32]]);
async function moveTrack(page,seconds) {
 await page.locator('.track-seek').evaluate((r,t)=>{
  r.value=String(t);
  r.dispatchEvent(new Event('input'));
  r.dispatchEvent(new Event('change'));
 },seconds);
}
test('nested camera tracks show concurrent lanes and never replay covered time',async({page})=>{
 await loadTrack(page,[...nestedTrack].reverse());
 await expect(page.locator('.track-duration')).toHaveText('0:40');
 await page.locator('.play-track').click();
 const range=page.locator('.track-seek');
 await expect(range).toHaveAttribute('max','40');
 const bars=await page.locator('.lane button').evaluateAll(nodes=>nodes.map(el=>{
  const bar=el.getBoundingClientRect(), lane=el.parentElement.getBoundingClientRect();
  return [Math.round(100*(bar.left-lane.left)/lane.width),Math.round(100*bar.width/lane.width)];
 }));
 expect(bars).toEqual([[0,100],[20,20],[60,20]]);
 await expect(page.locator('.track-replay')).toBeVisible({timeout:6000});
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.track-clock')).toHaveText('12:00:40');
 expect(await playbacks(page)).toHaveLength(1);
 await page.locator('.track-replay').click();
 await expect.poll(()=>page.locator('video').evaluate(v=>!v.paused && v.currentTime>0)).toBe(true);
 await expect(page.locator('.player-title')).toContainText('Front');
});

test('overlapping camera tracks keep the paused instant when choosing an angle and seeking',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page,nestedTrack);
 await page.locator('.play-track').click();
 const video=page.locator('video');
 await expect.poll(()=>video.evaluate(v=>v.currentTime>0)).toBe(true);
 await video.evaluate(v=>v.pause());
 await moveTrack(page,12);
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.track-clock')).toHaveText('12:00:12');
 await page.locator('.lane button[aria-label^="2/"]').click();
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/v.duration || 0)).toBeCloseTo(.5,1);
 await expect(page.locator('.track-clock')).toHaveText('12:00:12');
 await moveTrack(page,14);
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/v.duration || 0)).toBeCloseTo(.75,1);
 await expect(page.locator('.player-title')).toContainText('Garden');
 await page.locator('.track-transport').click();
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect.poll(()=>video.evaluate(v=>!v.paused && v.currentTime/v.duration>=.39 && v.currentTime/v.duration<.7)).toBe(true);
 await expect(page.locator('.track-replay')).toBeVisible({timeout:6000});
 expect((await playbacks(page)).map(p=>p.split('/').at(-2))).toEqual([rows[0].id,rows[1].id,rows[0].id]);
});

test('camera tracks hand off at the shared time and skip an uncovered gap',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page,timedTrack([['front',0,10],['garden',5,15],['front',20,24]]));
 await page.locator('.play-track').click();
 const video=page.locator('video');
 await expect(page.locator('.track-seek')).toHaveAttribute('max','24');
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>video.evaluate(v=>!v.paused && v.currentTime/v.duration>=.49 && v.currentTime/v.duration<.85)).toBe(true);
 await video.evaluate(v=>v.pause());
 await moveTrack(page,18);
 await expect(page.locator('.player-title')).toContainText('3/3');
 await expect(page.locator('.track-clock')).toHaveText('12:00:20');
 await expect.poll(()=>video.evaluate(v=>v.readyState>=2 && v.paused && v.currentTime<.2)).toBe(true);
 await page.locator('.track-transport').click();
 await expect(page.locator('.track-replay')).toBeVisible({timeout:6000});
});

test('seeking a camera track keeps the selected camera across its separate clips',async({page})=>{
 await rangedPlayback(page);
 await loadTrack(page,nestedTrack);
 await page.locator('.play-track').click();
 const video=page.locator('video');
 await expect.poll(()=>video.evaluate(v=>v.currentTime>0)).toBe(true);
 await video.evaluate(v=>v.pause());
 await moveTrack(page,8);
 await page.locator('.next').click();
 await expect(page.locator('.player-title')).toContainText('2/3');
 // The first presented frame in the fragmented MP4 is at 0.133s.
 await expect.poll(()=>video.evaluate(v=>v.paused && v.readyState>=2 && v.currentTime<.2)).toBe(true);
 await expect(page.locator('.track-clock')).toHaveText('12:00:08');
 await moveTrack(page,28);
 await expect(page.locator('.player-title')).toContainText('3/3');
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/v.duration || 0)).toBeCloseTo(.5,1);
 await page.locator('.lane button[aria-label^="1/"]').click();
 await expect(page.locator('.player-title')).toContainText('1/3');
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/v.duration || 0)).toBeCloseTo(.7,1);
 await expect(page.locator('.track-clock')).toHaveText('12:00:28');
});

for(const action of ['seeks','switches back','changes format','switches during codec recovery'])
test('a paused track keeps its time while loading and the user '+action,async({page})=>{
 const recovery=action==='switches during codec recovery';
 await rangedPlayback(page);
 await loadTrack(page,nestedTrack);
 await page.evaluate(recovery=>{
  if(recovery)HTMLVideoElement.prototype.canPlayType=()=>'probably';
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && path.includes(recovery?'/playback?card_version':'camera.garden') && !window.loadingAngle){
    window.loadingAngle=true;
    return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{
     window.cancelledAngle=true;
     reject(new DOMException('Aborted','AbortError'));
    }));
   }
   return original(path,init);
  };
 },recovery);
 await page.locator('.play-track').click();
 const video=page.locator('video');
 await expect.poll(()=>video.evaluate(v=>v.currentTime>0)).toBe(true);
 await video.evaluate(v=>v.pause());
 await moveTrack(page,12);
 if(recovery)await video.evaluate(v=>{
  Object.defineProperty(v,'error',{configurable:true,value:{code:3}});
  v.dispatchEvent(new Event('error'));
  delete v.error;
 });
 else await page.locator('.lane button[aria-label^="2/"]').click();
 await page.waitForFunction(()=>window.loadingAngle);
 await expect(page.locator('.track-clock')).toHaveText('12:00:12');
 if(action==='seeks')await moveTrack(page,14);
 else if(action==='changes format'){
  await page.locator('.track-options').click();
  await page.locator('.recording-mode').selectOption('h264');
 } else await page.locator(recovery?'.lane button[aria-label^="2/"]':'.lane button[aria-label^="1/"]').click();
 await expect.poll(()=>page.evaluate(()=>window.cancelledAngle)).toBe(true);
 const fraction=action==='seeks' ? .75 : action==='switches back' ? .3 : .5;
 await expect.poll(()=>video.evaluate(v=>v.paused && !v.seeking && v.currentTime/v.duration || 0)).toBeCloseTo(fraction,1);
 await expect(page.locator('.track-clock')).toHaveText(action==='seeks'?'12:00:14':'12:00:12');
});

// #596. Encode only synthetic clock digits on an otherwise empty frame. The
// audio deliberately lasts longer than the picture on the first angle.
function stampedFile(filename,seconds,tail=0,frozen=false,sampleRate=16000) {
 const font=[
  [14,17,17,17,17,17,17,14], [4,12,4,4,4,4,4,31],
  [14,17,1,3,6,12,24,31], [14,17,1,6,3,1,17,14],
  [3,7,13,9,17,31,1,1], [31,16,16,30,3,1,17,14],
  [7,12,16,30,17,17,17,14], [31,1,2,2,4,4,8,8],
  [14,17,17,14,17,17,17,14], [14,17,17,17,15,1,3,14],
 ];
 const input=Buffer.alloc(192*32*seconds);
 for(let i=0;i<seconds;i++) {
  for(const [col,digit] of [...('11:11:1'+(frozen?1:i))].entries()) {
   if(digit===':')continue;
   for(const [y,bits] of font[Number(digit)].entries())
    for(let x=0;x<5;x++)if(bits&(16>>x))
     for(let row=0;row<4;row++) {
      const first=(i*32+y*4+row)*192+col*24+x*4+(digit==='1'?4:2);
      input.fill(255,first,first+4);
     }
  }
 }
 execFileSync('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','gray','-s','192x32','-r','1','-i','pipe:0',
  '-f','lavfi','-t',String(seconds+tail),'-i',`anullsrc=r=${sampleRate}:cl=mono`,'-vf','pad=1920:1080:1680:27,fps=5',
  '-c:v','libx264','-preset','ultrafast','-threads','1','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',filename],{input});
 return readFile(filename);
}

async function clockAccount(page,initial=null) {
 await page.evaluate(initial=>{
  window.clockUserData=initial;
  window.clockCalls=[];
  card.hass={...card.ha,user:{id:'viewer'},callWS:async message=>{
   clockCalls.push(message);
   if(message.type==='frontend/get_user_data')return {value:window.clockUserData};
   if(message.type==='frontend/set_user_data'){window.clockUserData=message.value;return;}
   throw Error('Unexpected request');
  }};
 },initial);
}
async function stampTrack(page,info,{frozen=false,nested=false,tail=.5,third=false,secondStart=17,sync=true,sampleRate}={}) {
 await clockAccount(page,sync);
 const files=[await stampedFile(info.outputPath('first.mp4'),nested?9:6,tail,frozen,sampleRate),await stampedFile(info.outputPath('second.mp4'),nested?6:9,0,frozen)];
 await page.route('**/api/eufy_viewer/playback/*?authSig=*',route=>{
  const url=route.request().url();
  const file=url.includes(rows[2].id)?mp4:files[url.includes(rows[0].id)?0:1];
  const range=/^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range??'');
  const start=range?Number(range[1]):0, end=range?.[2]?Math.min(Number(range[2])+1,file.length):file.length;
  return route.fulfill({status:range?206:200,contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end-1}/${file.length}`}:{})},body:file.subarray(start,end)});
 });
 // Stored times claim a gap of one second. Both pictures start together.
 const intervals=[['front',10,nested?19:16],['garden',secondStart,secondStart+(nested?6:9)]];
 if(third)intervals.push(['front',20,26]);
 await loadTrack(page,timedTrack(intervals).map(r=>({...r,
  start:r.start.replace('12:00:','11:11:'),end:r.end.replace('12:00:','11:11:')})));
 await page.locator('.play-track').click();
 return page.locator('video');
}

test('video clock is opt-in per account and follows Camera tracks on a narrow Dutch card',async({page})=>{
 await page.setViewportSize({width:320,height:820});
 await clockAccount(page);
 const toggle=page.locator('.track-toggle'), option=page.getByRole('checkbox',{name:'Sync using the video clock'});
 await expect(page.locator('.clock-setting')).toBeHidden();
 await page.locator('.show').click();
 await expect(page.locator('.event')).toHaveCount(12);
 expect(await page.evaluate(()=>clockCalls)).toEqual([]);
 await loadTrack(page);
 await expect(option).toBeVisible();
 await expect(option).not.toBeChecked();
 await option.check();
 const key='eufy_viewer.picture_clock';
 expect(await page.evaluate(()=>clockCalls)).toEqual([{type:'frontend/get_user_data',key},{type:'frontend/set_user_data',key,value:true}]);
 await toggle.click();
 await expect(page.locator('.clock-setting')).toBeHidden();
 await page.evaluate(()=>{card.hass={...card.ha,language:'nl'};});
 await toggle.click();
 const dutch=page.getByRole('checkbox',{name:'Synchroniseer met de beeldklok'});
 await expect(dutch).toBeChecked();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
 await dutch.uncheck();
 expect(await page.evaluate(()=>clockCalls.at(-1))).toEqual({type:'frontend/set_user_data',key,value:false});
 await toggle.click();
 await toggle.click();
 await expect(dutch).not.toBeChecked();
});

test('video clock ignores a late preference from a previous user and reports a failed save',async({page})=>{
 await page.evaluate(()=>{
  card.hass={...card.ha,user:{id:'first'},callWS:()=>new Promise(resolve=>{window.lateClock=()=>resolve({value:true});})};
 });
 await loadTrack(page);
 await expect(page.locator('.play-track')).toBeDisabled();
 await page.evaluate(()=>{
  card.hass={...card.ha,user:{id:'second'},callWS:async()=>{throw Error('offline');}};
 });
 await expect(page.locator('.clock-setting')).toBeHidden();
 await page.locator('.track-toggle').click();
 await expect(page.locator('.clock-read-error')).toBeVisible();
 await page.evaluate(()=>window.lateClock());
 const option=page.locator('.clock-sync');
 await expect(option).not.toBeChecked();
 await expect(page.locator('.play-track')).toBeEnabled();
 await option.check();
 await expect(page.locator('.clock-write-error')).toBeVisible();
 await expect(option).toBeChecked();
 await expect(page.locator('.play-track')).toBeEnabled();
 await page.locator('.track-toggle').click();
 await page.locator('.track-toggle').click();
 await expect(option).not.toBeChecked();
});

test('video clock warns about an unconfirmed save and rereads a late success',async({page})=>{
 await clockAccount(page);
 await loadTrack(page);
 await page.evaluate(()=>{
  const call=card.ha.callWS;
  card.ha.callWS=m=>m.type==='frontend/set_user_data'
   ? new Promise(resolve=>{window.finishSave=()=>resolve(call(m));}) : call(m);
 });
 const option=page.locator('.clock-sync');
 await option.check();
 await expect(page.locator('.clock-write-error')).toBeVisible({timeout:5000});
 await expect(page.locator('.clock-write-error')).toContainText('Save not confirmed');
 await expect(page.locator('.play-track')).toBeEnabled();
 expect(await page.evaluate(()=>clockUserData)).toBeNull();
 await page.evaluate(()=>window.finishSave());
 expect(await page.evaluate(()=>clockUserData)).toBe(true);
 await page.locator('.track-toggle').click();
 await page.locator('.track-toggle').click();
 await expect(option).toBeChecked();
 await expect(page.locator('.clock-write-error')).toBeHidden();
});

test('video clock off uses HomeBase times without sampling or fetching a covered clip, even after sync',async({page},info)=>{
 await page.evaluate(()=>{
  window.clockReads=0;
  const read=CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData=function(...args){window.clockReads++;return read.apply(this,args);};
 });
 const v=await stampTrack(page,info,{nested:true,secondStart:12,sync:null});
 const option=page.locator('.clock-sync'), bar=page.locator('.lane button[aria-label^="2/"]');
 const reads=()=>page.evaluate(()=>window.clockReads);
 const original=async count=>{
  await expect.poll(()=>v.evaluate(v=>v.currentTime)).toBeGreaterThan(.8);
  await expect(bar).toHaveAttribute('aria-label',/11:11:12/);
  expect(await playbacks(page)).toHaveLength(count);
  await page.locator('.player-bar .close').click();
 };
 await original(1);
 expect(await reads()).toBe(0);
 await option.check();
 await page.locator('.play-track').click();
 await expect(bar).toHaveAttribute('aria-label',/11:11:10/);
 const n=await reads();
 expect(n).toBeGreaterThan(0);
 await page.locator('.player-bar .close').click();
 await option.uncheck();
 await page.locator('.play-track').click();
 await original(4);
 expect(await reads()).toBe(n);
});

test('camera track aligns stamped pictures and skips repeated footage on automatic handoff',async({page},info)=>{
 // WebKit reports 6.432 s for the 6.5 s fixture with 16 kHz AAC. Use shorter
 // audio packets here so both players can check the same half-second tail.
 const v=await stampTrack(page,info,{sampleRate:48000});
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect.poll(()=>v.evaluate(v=>v.duration)).toBeCloseTo(6.5,1);
 await v.evaluate(v=>v.pause());
 await moveTrack(page,3);
 await expect.poll(()=>v.evaluate(v=>v.currentTime)).toBeCloseTo(3,2);
 for(const angle of [2,1]){
  await page.locator(`.lane button[aria-label^="${angle}/"]`).click();
  await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.readyState>=2&&v.currentTime||0)).toBeCloseTo(3,2);
  await expect(page.locator('.track-clock')).toHaveText('11:11:13');
 }
 await moveTrack(page,5.7);
 await page.locator('.track-transport').click();
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=5.95&&v.currentTime<6.45)).toBe(true);
});

test('camera track keeps HomeBase times for a frozen stamp',async({page},info)=>{
 const v=await stampTrack(page,info,{frozen:true});
 await expect.poll(()=>v.evaluate(v=>v.currentTime>0)).toBe(true);
 await v.evaluate(v=>v.pause());
 await moveTrack(page,7);
 await expect.poll(()=>v.evaluate(v=>v.readyState>=2&&v.paused&&v.currentTime<.2)).toBe(true);
 await expect(page.locator('.track-seek')).toHaveAttribute('max','16');
 await expect(page.locator('.track-clock')).toHaveText('11:11:17');
});

// Let the second recording arrive only after a seek, a change of angle or the end.
async function delaySecondAngle(page) {
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')){
    await new Promise((resolve,reject)=>{
     window.finishSecond=resolve;
     init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));
    });
   }
   return original(path,init);
  };
 });
}

test('camera track stays at the end when a late angle is fully covered',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info,{nested:true});
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await page.waitForFunction(()=>{const v=card.shadowRoot.querySelector('video');return v.ended||v.hidden;});
 await page.evaluate(()=>window.finishSecond());
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect(page.locator('.track-replay')).toBeVisible();
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.track-clock')).toHaveText('11:11:19');
 expect(await playbacks(page)).toHaveLength(2);
});

test('camera track skips the overlap even if the late measurement arrives during a drag',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 const range=page.locator('.track-seek');
 await range.evaluate(r=>{r.value='12';r.dispatchEvent(new Event('input'));});
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await page.waitForFunction(()=>{const v=card.shadowRoot.querySelector('video');return v.ended||v.hidden;});
 await page.evaluate(()=>window.finishSecond());
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>v.evaluate(v=>!v.hidden&&!v.paused&&v.readyState>=2)).toBe(true);
 await expect(range).toHaveValue('12');
 await range.dispatchEvent('pointercancel');
 await expect(range).toHaveAttribute('max','9');
 expect(await v.evaluate(v=>v.currentTime)).toBeGreaterThanOrEqual(5.95);
});

test('camera track keeps a paused instant on a quick return from an unmeasured angle',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info);
 await expect.poll(()=>v.evaluate(v=>v.currentTime>0)).toBe(true);
 await v.evaluate(v=>v.pause());
 await moveTrack(page,3);
 await page.locator('.next').click();
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await expect(page.locator('.track-clock')).toHaveText('11:11:13');
 await page.locator('.lane button[aria-label^="1/"]').click();
 await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.readyState>=2&&v.currentTime||0)).toBeCloseTo(3,2);
 await expect(page.locator('.track-clock')).toHaveText('11:11:13');
});

test('camera track uses the picture duration with a long audio tail',async({page},info)=>{
 const v=await stampTrack(page,info,{tail:1.5});
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect.poll(()=>v.evaluate(v=>v.duration)).toBeCloseTo(7.5,1);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=5.95&&v.currentTime<6.45)).toBe(true);
});

for(const nested of [false,true])
test('camera track measures a successful retry after a failed preload'+(nested?' with a covered angle':''),async({page},info)=>{
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  window.attempts=0;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden') && ++window.attempts===1)
    return Promise.resolve(new Response('{}',{status:503}));
   return original(path,init);
  };
 });
 const v=await stampTrack(page,info,{nested});
 await page.waitForFunction(()=>window.attempts===1);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 if(nested){
  await expect(page.locator('.track-replay')).toBeVisible();
  await expect(page.locator('.player-title')).toContainText('Front');
 }else{
  await expect(page.locator('.player-title')).toContainText('Garden');
  await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=5.95&&v.currentTime<6.45)).toBe(true);
 }
 expect(await page.evaluate(()=>window.attempts)).toBe(2);
});

test('camera track guards the play control while waiting for an angle',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect.poll(()=>v.evaluate(v=>v.ended)).toBe(true);
 await expect(page.locator('.track-transport')).toBeDisabled();
 await v.click();
 expect(await v.evaluate(v=>v.ended)).toBe(true);
 await page.evaluate(()=>window.finishSecond());
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect(page.locator('.track-transport')).toBeEnabled();
});

test('camera track resumes a drag back into the previous camera during handoff',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 const range=page.locator('.track-seek');
 await range.evaluate(r=>{r.value='3';r.dispatchEvent(new Event('input'));});
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect.poll(()=>v.evaluate(v=>v.ended)).toBe(true);
 await range.dispatchEvent('change');
 await page.evaluate(()=>window.finishSecond());
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>3&&v.currentTime<5)).toBe(true);
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.track-transport')).toBeEnabled();
});

test('camera track waits for a covered file to be released before preparing a third clip',async({page},info)=>{
 await delaySecondAngle(page);
 await page.evaluate(ids=>{
  const original=card.ha.fetchWithAuth;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='DELETE' && path.includes(ids[1])){
    await new Promise(resolve=>{window.allowDelete=resolve;});
    const response=await original(path,init);
    window.deleted=true;
    return response;
   }
   if(init?.method==='POST' && path.includes(ids[2]))window.preparedAfterDelete=!!window.deleted;
   return original(path,init);
  };
 },rows.slice(0,3).map(r=>r.id));
 const v=await stampTrack(page,info,{nested:true,third:true});
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect.poll(()=>v.evaluate(v=>v.ended)).toBe(true);
 await page.evaluate(()=>window.finishSecond());
 await page.waitForFunction(()=>window.allowDelete!==undefined);
 await page.evaluate(()=>window.allowDelete());
 await expect(page.locator('.player-title')).toContainText('3/3');
 expect(await page.evaluate(()=>window.preparedAfterDelete)).toBe(true);
});

test('camera track reports a failed retry without more transfers',async({page},info)=>{
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  window.attempts=0;
  card.ha.fetchWithAuth=(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden')){
    ++window.attempts;
    return Promise.resolve(new Response('{"error":"recording_busy"}',{status:409}));
   }
   return original(path,init);
  };
 });
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.attempts===1);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect(page.locator('.player-status')).toContainText('Another recording is being prepared');
 expect(await page.evaluate(()=>window.attempts)).toBe(2);
});

test('camera track frees the previous file before retrying a storage failure',async({page},info)=>{
 await page.evaluate(id=>{
  const original=card.ha.fetchWithAuth;
  window.attempts=0;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='DELETE' && path.includes(id)){
    const result=await original(path,init);
    window.freed=true;
    return result;
   }
   if(init?.method==='POST' && path.includes('camera.garden')){
    ++window.attempts;
    if(!window.freed)return new Response('{"error":"recording_storage_unavailable"}',{status:503});
   }
   return original(path,init);
  };
 },rows[0].id);
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.attempts===1);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=5.95&&v.currentTime<6.45)).toBe(true);
 expect(await page.evaluate(()=>window.attempts)).toBe(2);
});

test('camera track drops a stale error when seeking back during on-demand preparation',async({page},info)=>{
 await page.evaluate(()=>{
  const original=card.ha.fetchWithAuth;
  window.attempts=0;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='POST' && path.includes('camera.garden') && ++window.attempts===1)
    return new Promise(resolve=>{window.fail=()=>resolve(new Response('{}',{status:503}));});
   return original(path,init);
  };
 });
 const v=await stampTrack(page,info);
 // Keep the slider down to suppress speculative preparation.
 await page.locator('.track-seek').evaluate(r=>{r.value='3';r.dispatchEvent(new Event('input'));});
 await expect.poll(()=>v.evaluate(v=>v.currentTime>0)).toBe(true);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await page.waitForFunction(()=>window.fail&&card.shadowRoot.querySelector('video').ended);
 await page.locator('.track-seek').dispatchEvent('change');
 await expect.poll(()=>v.evaluate(v=>v.currentTime>=3&&!v.paused)).toBe(true);
 await page.evaluate(()=>window.fail());
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect(page.locator('.player-title')).toContainText('Garden');
 expect(await page.evaluate(()=>window.attempts)).toBe(2);
});

for (const action of ['play','seek'])
test('camera track handles native '+action+' while the next file is loading',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info,{frozen:action==='seek'});
 await page.locator('.track-options').click();
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await expect.poll(()=>v.evaluate(v=>v.ended)).toBe(true);
 await expect(page.locator('.track-transport')).toBeDisabled();
 await v.evaluate((v,action)=>{
  if(action==='play')void v.play().catch(()=>{});
  else v.currentTime=3;
 },action);
 if(action==='play'){
  await expect.poll(()=>v.evaluate(v=>v.paused&&v.currentTime>5.9)).toBe(true);
  await page.evaluate(()=>window.finishSecond());
  await expect(page.locator('.player-title')).toContainText('Garden');
  await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=5.95&&v.currentTime<6.45)).toBe(true);
 }else{
  await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.currentTime)).toBeCloseTo(3,2);
  await page.evaluate(()=>window.finishSecond());
  await expect(page.locator('.track-transport')).toBeEnabled();
  await page.locator('.track-transport').click();
  await expect.poll(()=>v.evaluate(v=>!v.paused&&v.currentTime>=3&&v.currentTime<5)).toBe(true);
  await expect(page.locator('.player-title')).toContainText('Front');
 }
});

test('camera track respects a native seek before the browser dispatches seeking',async({page},info)=>{
 await delaySecondAngle(page);
 const v=await stampTrack(page,info);
 await page.waitForFunction(()=>window.finishSecond!==undefined);
 await v.evaluate(v=>new Promise(resolve=>{
  v.addEventListener('ended',()=>resolve(),{once:true});
  v.currentTime=v.duration-.2;
 }));
 // Start a real seek in the same task as the last read of the second video.
 await v.evaluate(v=>{
  const original=Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer=async function(){
   const data=await original.call(this);
   if(this.url.includes('/playback/')&&this.status===206&&v.ended){
    Response.prototype.arrayBuffer=original;
    v.pause();
    v.currentTime=3;
   }
   return data;
  };
  window.finishSecond();
 });
 await expect(page.locator('.track-seek')).toHaveAttribute('max','9');
 await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.currentTime)).toBeCloseTo(3,2);
 await expect(page.locator('.player-title')).toContainText('Front');
 await expect(page.locator('.track-clock')).toHaveText('11:11:13');
 await expect(page.locator('.track-transport')).toBeEnabled();
});

for(const measured of [false,true])
test('camera track preserves '+(measured?'trailing audio':'the HomeBase instant')+' during a native seek after storage recovery',async({page},info)=>{
 await page.evaluate(measured=>{
  const original=card.ha.fetchWithAuth;
  window.front=window.garden=0;
  card.ha.fetchWithAuth=async(path,init)=>{
   if(init?.method==='POST'){
    const front=path.includes('camera.front');
    const count=front?++window.front:++window.garden;
    if(!front && count===1)return new Response('{"error":"recording_storage_unavailable"}',{status:503});
    if(count===2 && (!front || !measured))return new Promise((resolve,reject)=>{
     init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));
    });
   }
   return original(path,init);
  };
 },measured);
 const v=await stampTrack(page,info,{frozen:!measured,tail:1.5,secondStart:13});
 await page.waitForFunction(()=>window.garden===1);
 await v.evaluate(v=>{v.currentTime=v.duration-.2;});
 await page.waitForFunction(()=>window.garden===2);
 // Without a stamp, five of 7.5 media seconds represent four of six HomeBase
 // seconds. With one, audio second seven follows the last picture at second six.
 await v.evaluate((v,measured)=>{v.pause();v.currentTime=measured?7:5;},measured);
 await page.waitForFunction(()=>window.front===2);
 const time=measured?'11:11:16':'11:11:14';
 if(measured)await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.readyState>=2&&v.currentTime||0)).toBeCloseTo(7,2);
 await expect(page.locator('.track-clock')).toHaveText(time);
 await page.locator('.next').click();
 await expect.poll(()=>v.evaluate(v=>v.paused&&!v.seeking&&v.readyState>=2&&v.currentTime||0)).toBeCloseTo(measured?6:1,1);
 await expect(page.locator('.player-title')).toContainText('Garden');
 await expect(page.locator('.track-clock')).toHaveText(time);
});
