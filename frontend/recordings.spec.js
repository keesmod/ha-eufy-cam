import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const source = await readFile(new URL('../custom_components/eufy_viewer/frontend/eufy-viewer-card.js', import.meta.url), 'utf8');
// The card sends its own version, so the expected requests follow the manifest.
const cardVersion=JSON.parse(await readFile(new URL('../custom_components/eufy_viewer/manifest.json',import.meta.url),'utf8')).version;
const mp4 = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15','-t','2','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
const jpeg = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=c=teal:s=320x180','-frames:v','1','-f','image2pipe','pipe:1']);
const id = 'a'.repeat(32), second = 'c'.repeat(32);
const row = (recording, start) => ({ entity_id:'camera.front', id:recording, start, end:start.replace(/:\d\d$/, ':59'), thumbnail:true, detections:['person'], persons:['Peter'] });
// #371: the camera card's Recordings dialog shows the Events card for its camera, which lists through the events endpoint.
let rows;
test.beforeEach(async ({ page }) => {
  rows = [row(id, '2026-09-05T12:06:33')];
  await page.route('http://eufy-test.invalid/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/eufy_viewer/events') return route.fulfill({json:url.searchParams.has('month')?{days:[],scope:'homebase'}:{recordings:rows,complete:true}});
    if (url.pathname.endsWith('/thumbnail')) return route.fulfill({contentType:'image/jpeg',body:jpeg});
    if (url.pathname.endsWith('/playback')) { const recording = url.pathname.split('/').at(-2); return route.fulfill({json:{path:'/api/eufy_viewer/playback/'+recording,url:'/api/eufy_viewer/playback/'+recording+'?authSig=test',download_url:'/api/eufy_viewer/playback/'+recording+'/download?authSig=save',expires_in:300}}); }
    if (url.pathname.startsWith('/api/eufy_viewer/playback/')) return route.request().method()==='DELETE' ? route.fulfill({status:204}) : route.fulfill({contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(url.pathname.endsWith('/download')?{'Content-Disposition':'attachment'}:{})},body:mp4});
    return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'});
  });
  await page.goto('http://eufy-test.invalid');
  await page.addScriptTag({ content: source.replace('export class EufyViewerCard','class EufyViewerCard'), type:'module' });
  await page.evaluate(async () => {
    HTMLVideoElement.prototype.canPlayType=()=>'';
    await customElements.whenDefined('eufy-viewer-card'); window.starts = 0; window.urls = []; window.released=[];
    const create=URL.createObjectURL;URL.createObjectURL=blob=>{if(blob.type==='video/mp4')throw new Error('Native recording playback must not use blobs');return create(blob);};
    const connection = new EventTarget(); connection.subscribeMessage = async () => { starts++; return async () => {}; };
    const card = window.card = document.createElement('eufy-viewer-card');document.body.append(card);card.setConfig({entity:'camera.front'});
    card.hass={language:'en',connection,states:{'camera.front':{state:'idle',attributes:{viewer_card:true,friendly_name:'Front'}},'camera.garden':{state:'idle',attributes:{viewer_card:true,friendly_name:'Garden'}}},fetchWithAuth:(path,init)=>{urls.push(path);if(init?.method==='DELETE')released.push(path);return fetch(path,init);}};
  });
});
const events = page => page.locator('eufy-events-card');
const video = page => events(page).locator('video');
const playerStatus = page => events(page).locator('.player-status');
const listStatus = page => events(page).locator('.status');
const lists = page => page.evaluate(() => urls.filter(path => path.startsWith('/api/eufy_viewer/events?') && path.includes('&date=')));
const today = page => page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; });
const openRecordings = async page => { await page.getByRole('button',{name:'Recordings',exact:true}).click(); await expect(page.locator('.event')).toHaveCount(rows.length); };
// The player is a dialog on top of Recordings, so it closes first.
const closeAll = async page => { await page.getByRole('button',{name:'Close',exact:true}).click(); await page.getByRole('button',{name:'Close recordings',exact:true}).click(); };

test('Recordings shows the Events layout for this camera, plays a clip and closing ends its work without a live start', async ({ page }) => {
  expect(await page.evaluate(()=>urls.length)).toBe(0);
  await openRecordings(page);
  // It loads today for this camera only, without a tap on Show recordings.
  expect(await lists(page)).toEqual([`/api/eufy_viewer/events?entities=camera.front&date=${await today(page)}`]);
  await expect(page.locator('#record-title')).toHaveText('Front · Recordings');
  await expect(events(page).locator('.show')).toBeHidden();
  // The dialog names the camera, so the Events card shows no heading of its own and no camera filter.
  await expect(events(page).locator('h2')).toBeHidden();
  await expect(events(page).locator('.camera')).toBeHidden();
  for (const selector of ['.type','.date','.day-prev','.day-next','summary']) await expect(events(page).locator(selector)).toBeVisible();
  await expect(page.locator('.event .preview img')).toHaveCount(1);
  await expect(page.locator('.event-type')).toHaveText('Person: Peter');
  expect(await events(page).evaluate(card => card.config)).toEqual({entities:['camera.front'],auto_load:true});
  // A date change loads that day.
  await events(page).locator('.date').fill('2026-09-05');await events(page).locator('.date').dispatchEvent('change');
  await expect.poll(async()=>(await lists(page)).at(-1)).toBe('/api/eufy_viewer/events?entities=camera.front&date=2026-09-05');
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.videoWidth)).toBe(320);
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await expect(events(page).locator('.player-title')).toHaveText('Front · 2026-09-05 12:06:33 · Person: Peter');
  await page.evaluate(()=>{window.oldVideo=card._events.shadowRoot.querySelector('video');});
  await closeAll(page);
  await expect(page.locator('.record-dialog')).toBeHidden();
  await expect(events(page)).toHaveCount(0);
  expect(await page.evaluate(()=>oldVideo.getAttribute('src'))).toBeNull();
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  expect(await page.evaluate(()=>starts)).toBe(0);
});

test('leaving during media preparation aborts the request and cannot reopen a late player', async ({ page }) => {
  await openRecordings(page);
  await page.evaluate(()=>{
    window.aborts=0;
    card._hass.fetchWithAuth=(_path,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{aborts++;reject(new DOMException('Aborted','AbortError'));}));
  });
  await page.locator('.event').click();
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await expect.poll(()=>page.evaluate(()=>aborts)).toBe(1);
  await expect(page.locator('.record-dialog')).toBeHidden();
  await expect(events(page)).toHaveCount(0);
  expect(await page.evaluate(()=>starts)).toBe(0);
});

// #387: Playwright routes do not serve a download from a link, so it ends cancelled. Its download event still names the URL. The integration names the file, see tests/test_playback.py.
test('Recordings offers Download for the playing recording and sends its HomeBase time for the name', async ({ page }) => {
  await openRecordings(page);
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  const [file] = await Promise.all([page.waitForEvent('download'), events(page).getByRole('button',{name:'Download',exact:true}).click()]);
  expect(new URL(file.url()).pathname).toBe(`/api/eufy_viewer/playback/${id}/download`);
  await expect(playerStatus(page)).toHaveText('');
  expect(await page.evaluate(()=>urls.filter(path=>path.includes('/playback?')))).toEqual([`/api/eufy_viewer/recordings/camera.front/${id}/playback?format=auto&hevc_supported=false&card_version=${cardVersion}&start=2026-09-05T12%3A06%3A33`]);
  await closeAll(page);
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
});

test('each opening starts at today, and a chosen date lasts until Recordings closes', async ({ page }) => {
  await page.evaluate(() => {
    const Real = Date; window.now = new Real(2026, 8, 5, 23, 59).valueOf();
    window.Date = class extends Real { constructor(...args) { super(...(args.length ? args : [window.now])); } static now() { return window.now; } };
    // A card built on the earlier day, as on a page left open overnight.
    const fresh = document.createElement('eufy-viewer-card'); fresh.setConfig({ entity: 'camera.front' }); card.replaceWith(fresh); fresh.hass = card._hass; window.card = fresh;
    window.now = new Date(2026, 8, 6, 8, 0).valueOf();
  });
  await openRecordings(page);
  expect(await lists(page)).toEqual(['/api/eufy_viewer/events?entities=camera.front&date=2026-09-06']);
  await expect(events(page).locator('.date')).toHaveValue('2026-09-06');
  // The previous day button loads the day before. The next day button stops at today.
  await expect(events(page).locator('.day-next')).toBeDisabled();
  await events(page).locator('.day-prev').click();
  await expect.poll(async()=>(await lists(page)).at(-1)).toBe('/api/eufy_viewer/events?entities=camera.front&date=2026-09-05');
  await page.getByRole('button', { name: 'Close recordings', exact: true }).click();
  await page.evaluate(() => { window.now = new Date(2026, 8, 7, 8, 0).valueOf(); });
  await openRecordings(page);
  await expect.poll(async()=>(await lists(page)).at(-1)).toBe('/api/eufy_viewer/events?entities=camera.front&date=2026-09-07');
  await expect(events(page).locator('.date')).toHaveValue('2026-09-07');
  expect((await lists(page)).length).toBe(3);
  expect(await page.evaluate(() => starts)).toBe(0);
});

test('a failed or empty day says so in English and Dutch, and Show recordings tries again', async ({ page }) => {
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({status:409,json:{error:'live_stopping'}}));
  await page.getByRole('button',{name:'Recordings',exact:true}).click();
  await expect(listStatus(page)).toHaveText('The previous live session is still stopping. Try again shortly.');
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({json:{recordings:[],complete:true}}));
  await events(page).getByRole('button',{name:'Show recordings',exact:true}).click();
  await expect(listStatus(page)).toHaveText('No recordings for this camera and day.');
  await expect(events(page).locator('.show')).toBeVisible();
  expect(await lists(page)).toHaveLength(2);
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({json:{recordings:rows,complete:true}}));
  await events(page).getByRole('button',{name:'Show recordings',exact:true}).click();
  await expect(events(page).locator('.event-type')).toHaveText('Person: Peter');
  await expect(events(page).locator('.show')).toBeHidden();
  expect(await lists(page)).toHaveLength(3);
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({status:503,json:{error:'secret token'}}));
  await page.evaluate(()=>{ card.hass={...card._hass,language:'nl'}; });
  await expect(page.getByRole('button',{name:'Opnames sluiten',exact:true})).toBeVisible();
  await events(page).locator('.day-prev').click();
  await expect(listStatus(page)).toHaveText('Opnames niet beschikbaar. Probeer de datum opnieuw.');
  await expect(events(page).getByRole('button',{name:'Opnames tonen',exact:true})).toBeVisible();
});

test('the Recordings dialog closes with the camera, its recordings capability or a hidden card, not when the page scrolls under it', async ({ page }) => {
  const set = (state, recordings) => page.evaluate(([state, recordings]) => { card.hass = { ...card._hass, states: { ...card._hass.states, 'camera.front': { state, attributes: { viewer_card:true, friendly_name:'Front', ...(recordings ? { capabilities: { recordings } } : {}) } } } }; }, [state, recordings]);
  await openRecordings(page);
  await set('unavailable');
  await expect(page.locator('.record-dialog')).toBeHidden();await expect(events(page)).toHaveCount(0);
  await set('idle');
  await openRecordings(page);
  await set('idle', { available:false, status:'unsupported', reason:'standalone_recordings_unverified' });
  await expect(page.locator('.record-dialog')).toBeHidden();await expect(events(page)).toHaveCount(0);
  await set('idle', { available:true, status:'experimental', reason:null });
  await openRecordings(page);
  // A Home Assistant update reaches the Events card, which then shows Dutch.
  await page.evaluate(()=>{ card.hass={...card._hass,language:'nl'}; });
  await expect(events(page).locator('.types label').first()).toHaveText('Alle typen');await expect(events(page).locator('.type')).toHaveText('Alle typen');
  // The modal stays on screen while the page scrolls the card out of view, and keeps playing.
  await page.evaluate(()=>{ card.style.marginTop='3000px'; });
  await expect.poll(()=>page.evaluate(()=>card._visible)).toBe(false);
  await expect(page.locator('.record-dialog')).toBeVisible();
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  await expect(events(page).locator('dialog:not(.confirm)')).toBeVisible();
  // A card that is no longer rendered, here after it already left the view, closes Recordings, so no hidden modal blocks the page.
  await page.evaluate(()=>{ card.style.display='none'; });
  await expect(page.locator('.record-dialog')).toBeHidden();await expect(events(page)).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  await page.evaluate(()=>{ card.style.display='';card.style.marginTop='';card.hass={...card._hass,language:'en'}; });
  // The same from in view.
  await openRecordings(page);
  await page.evaluate(()=>{ card.style.display='none'; });
  await expect(page.locator('.record-dialog')).toBeHidden();await expect(events(page)).toHaveCount(0);
  expect(await page.evaluate(()=>starts)).toBe(0);
});

test('Escape closes the type list first, then the player, then Recordings, and the focus returns to the Recordings button', async ({ page }) => {
  await openRecordings(page);
  // #463: an open type list closes first and hands the focus back to its button.
  await events(page).locator('.type').click();await expect(events(page).locator('.types')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(events(page).locator('.types')).toBeHidden();await expect(page.locator('.record-dialog')).toBeVisible();
  expect(await events(page).evaluate(e=>e.shadowRoot.activeElement?.className)).toBe('choice type');
  // Also when a press in the list left the focus outside it, as a tap in Safari does.
  await events(page).locator('.type').click();await events(page).locator('.types').click({position:{x:2,y:2}});
  await events(page).evaluate(e=>e.shadowRoot.activeElement?.blur());
  await page.keyboard.press('Escape');
  await expect(events(page).locator('.types')).toBeHidden();await expect(page.locator('.record-dialog')).toBeVisible();
  expect(await events(page).evaluate(e=>e.shadowRoot.activeElement?.className)).toBe('choice type');
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(events(page).locator('dialog:not(.confirm)')).toBeHidden();
  await expect(page.locator('.record-dialog')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.record-dialog')).toBeHidden();
  await expect(events(page)).toHaveCount(0);
  expect(await page.evaluate(()=>card.shadowRoot.activeElement?.className)).toBe('close record-open');
  expect(await page.evaluate(()=>starts)).toBe(0);
});

test('scrolling past the end of a long Recordings list keeps the page, so Recordings stays open', async ({ page }) => {
  rows = Array.from({length:12},(_, n)=>row((n+1).toString(16).padStart(32,'0'), `2026-09-05T12:${10+n}:00`));
  await page.setViewportSize({width:375,height:667});
  await page.evaluate(()=>{const spacer=document.createElement('div');spacer.style.height='5000px';document.body.append(spacer);});
  await openRecordings(page);
  await page.locator('.record-dialog').hover();
  for (let n=0;n<6;n++) await page.mouse.wheel(0,2000);
  await expect.poll(()=>page.locator('.record-dialog').evaluate(d=>d.scrollTop)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(()=>scrollY)).toBe(0);
  await expect(page.locator('.record-dialog')).toBeVisible();
  // The same for the player on top of it.
  await page.locator('.event').last().click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await events(page).locator('dialog:not(.confirm)').hover();
  for (let n=0;n<6;n++) await page.mouse.wheel(0,2000);
  await page.waitForTimeout(300);
  expect(await page.evaluate(()=>scrollY)).toBe(0);
  await expect(events(page).locator('dialog:not(.confirm)')).toBeVisible();
  await expect(page.locator('.record-dialog')).toBeVisible();
});

test('a day that fails to load offers Download diagnostics to an administrator until the next load', async ({ page }) => {
  const download = events(page).locator('.list-diagnostics .diagnostic-download');
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({status:503,json:{error:'history_incomplete'}}));
  await page.getByRole('button',{name:'Recordings',exact:true}).click();
  await expect(listStatus(page)).toHaveText('The complete day could not be confirmed. Try again.');
  // A user who is not an administrator gets no button.
  await expect(download).toBeHidden();
  await page.getByRole('button',{name:'Close recordings',exact:true}).click();
  await page.evaluate(()=>{ card.hass={...card._hass,user:{is_admin:true}}; });
  await page.getByRole('button',{name:'Recordings',exact:true}).click();
  await expect(download).toBeVisible();
  await expect(download).toHaveText('Download diagnostics');
  // A failed download explains itself on lines that stay together, with room below, also when it wraps on a phone.
  await page.setViewportSize({width:375,height:667});
  await page.evaluate(()=>{ card._hass.callWS=async()=>{throw new Error('denied');}; });
  await download.click();
  const message = events(page).locator('.list-diagnostics .diagnostic-status');
  await expect(message).toContainText('Download failed.');
  const layout = await message.evaluate(span=>{const range=document.createRange();range.selectNodeContents(span);const lines=[...range.getClientRects()],root=span.parentElement;return {lines:lines.length,gaps:lines.slice(1).map((line,n)=>line.top-lines[n].bottom),below:parseFloat(getComputedStyle(root).paddingBottom)};});
  expect(layout.lines).toBeGreaterThan(1);
  for (const gap of layout.gaps) expect(gap).toBeLessThan(4);
  expect(layout.below).toBe(12);
  await page.route('**/api/eufy_viewer/events?**', route => route.fulfill({json:{recordings:rows,complete:true}}));
  await events(page).getByRole('button',{name:'Show recordings',exact:true}).click();
  await expect(page.locator('.event')).toHaveCount(1);
  await expect(download).toBeHidden();
  // A playback error shows the player's own button, not the list's.
  await page.route('**/api/eufy_viewer/playback/*?authSig=*',r=>r.fulfill({status:404}));
  await page.locator('.event').click();
  await expect(playerStatus(page)).toHaveText('Recordings unavailable. Load the date again.');
  await expect(events(page).locator('dialog .diagnostic-download')).toBeVisible();
  await expect(download).toBeHidden();
});

test('failed native video reports an error and releases the prepared recording', async ({page})=>{
  await page.route('**/api/eufy_viewer/playback/*?authSig=*',r=>r.fulfill({status:404}));
  await openRecordings(page);
  await page.locator('.event').click();
  await expect(playerStatus(page)).toHaveText('Recordings unavailable. Load the date again.');
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  expect(await video(page).getAttribute('src')).toBeNull();
});

test('a late prepared response after closing is released and cannot attach media',async({page})=>{
  await openRecordings(page);
  await page.evaluate(()=>{
    const original=card._hass.fetchWithAuth;
    card._hass.fetchWithAuth=(path,init)=>path.includes('/playback?')?new Promise(resolve=>{window.complete=()=>resolve(new Response(JSON.stringify({path:'/api/eufy_viewer/playback/'+'a'.repeat(32),url:'/api/eufy_viewer/playback/'+'a'.repeat(32)+'?authSig=test'})));}):original(path,init);
  });
  await page.locator('.event').click();await expect.poll(()=>page.evaluate(()=>!!window.complete)).toBe(true);
  await page.evaluate(()=>{window.oldVideo=card._events.shadowRoot.querySelector('video');});
  await closeAll(page);
  await page.evaluate(()=>complete());await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  expect(await page.evaluate(()=>oldVideo.getAttribute('src'))).toBeNull();
});

test('a stalled native load times out and releases its media',async({page})=>{
  await page.route('**/api/eufy_viewer/playback/*?authSig=*',()=>{});
  await page.evaluate(()=>{const timer=window.setTimeout;window.setTimeout=(fn,delay,...args)=>timer(fn,delay===20000?50:delay,...args);});
  await openRecordings(page);
  await page.locator('.event').click();
  await expect(playerStatus(page)).toHaveText('Recordings unavailable. Load the date again.');
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
  expect(await video(page).getAttribute('src')).toBeNull();
});

test('a capable native player requests the original codec and releases it on close',async({page})=>{
  await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
  await openRecordings(page);
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  expect(await page.evaluate(()=>urls.filter(p=>p.includes('/playback?format=auto&hevc_supported=true')).length)).toBe(1);
  await closeAll(page);
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(1);
});

for(const code of [2,3,4]) test(`native media error ${code}: retry only decoding or unsupported codec`,async({page})=>{
  await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
  await openRecordings(page);
  await page.evaluate(code=>{
    const playback=card._events.playback,original=playback.load.bind(playback);
    let count=0;
    playback.load=(video,url,signal)=>{
      if(count++>0)return original(video,url,signal);
      Object.defineProperty(video,'error',{configurable:true,value:{code}});
      const promise=original(video,url,signal);
      video.dispatchEvent(new Event('error'));
      delete video.error;
      return promise;
    };
  },code);
  await page.locator('.event').click();
  if(code===2) await expect(playerStatus(page)).toHaveText('Recordings unavailable. Load the date again.');
  else await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  const requests=await page.evaluate(()=>urls.filter(p=>p.includes('/playback')&&!p.includes('/api/eufy_viewer/playback/')));
  expect(requests.length).toBe(code===2?1:2);
  expect(requests[0]).toContain('?format=auto&hevc_supported=true');
  if(code!==2)expect(requests[1]).not.toContain('?format=');
  expect(await page.evaluate(()=>released.length)).toBe(1);
  expect(await page.evaluate(()=>starts)).toBe(0);
});

for (const code of [2,3,4]) test(`late media error ${code} handles recovery once and preserves pause and position`,async({page})=>{
  await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
  await openRecordings(page);
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0.7);
  await video(page).evaluate((v,code)=>{
    v.pause();window.resumePosition=v.currentTime;
    Object.defineProperty(v,'error',{configurable:true,value:{code}});
    v.dispatchEvent(new Event('error'));v.dispatchEvent(new Event('error'));delete v.error;
  },code);
  if(code===2) {
    await expect(playerStatus(page)).toContainText('unavailable');
    expect(await page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(1);
  } else {
    await expect.poll(()=>page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(2);
    await expect(playerStatus(page)).toHaveText('');
    await expect.poll(()=>video(page).evaluate(v=>v.paused&&Math.abs(v.currentTime-window.resumePosition)<0.1)).toBe(true);
    await video(page).evaluate(v=>{
      Object.defineProperty(v,'error',{configurable:true,value:{code:3}});
      v.dispatchEvent(new Event('error'));delete v.error;
    });
    await expect(playerStatus(page)).toContainText('unavailable');
    expect(await page.evaluate(()=>urls.filter(p=>p.includes('/recordings/')&&p.includes('/playback')).length)).toBe(2);
  }
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(code===2?1:2);
  expect(await video(page).getAttribute('src')).toBeNull();
});

test('closing during late recovery releases a late response without reopening playback',async({page})=>{
  await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
  await openRecordings(page);
  await page.locator('.event').click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await page.evaluate(()=>{
    const original=card._hass.fetchWithAuth;
    card._hass.fetchWithAuth=(path,init)=>path.includes('/playback?')?new Promise(resolve=>{window.complete=()=>resolve(new Response(JSON.stringify({path:'/api/eufy_viewer/playback/'+'a'.repeat(32),url:'/api/eufy_viewer/playback/'+'a'.repeat(32)+'?authSig=test'})));}):original(path,init);
    const v=window.oldVideo=card._events.shadowRoot.querySelector('video');Object.defineProperty(v,'error',{configurable:true,value:{code:3}});
    v.dispatchEvent(new Event('error'));delete v.error;
  });
  await expect.poll(()=>page.evaluate(()=>!!window.complete)).toBe(true);
  await expect(playerStatus(page)).toContainText('Preparing');
  await closeAll(page);
  await page.evaluate(()=>complete());
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(2);
  expect(await page.evaluate(()=>oldVideo.getAttribute('src'))).toBeNull();
  await expect(page.locator('.record-dialog')).toBeHidden();
});

test('a new recording survives an old recovery response arriving late',async({page})=>{
  rows = [row(id, '2026-09-05T12:06:33'), row(second, '2026-09-05T12:05:10')];
  await page.evaluate(()=>{HTMLVideoElement.prototype.canPlayType=()=>'probably';});
  await openRecordings(page);
  await page.locator('.event').first().click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await page.evaluate(()=>{
    const original=card._hass.fetchWithAuth;let delayed=false;
    card._hass.fetchWithAuth=(path,init)=>path.includes('/playback?')&&!delayed?(delayed=true,new Promise(resolve=>{window.complete=()=>resolve(new Response(JSON.stringify({path:'/api/eufy_viewer/playback/'+'b'.repeat(32),url:'/api/eufy_viewer/playback/'+'b'.repeat(32)+'?authSig=test'})));})):original(path,init);
    const v=card._events.shadowRoot.querySelector('video');Object.defineProperty(v,'error',{configurable:true,value:{code:3}});v.dispatchEvent(new Event('error'));delete v.error;
  });
  await expect.poll(()=>page.evaluate(()=>!!window.complete)).toBe(true);
  await page.getByRole('button',{name:'Next recording',exact:true}).click();
  await expect.poll(()=>video(page).evaluate(v=>v.currentTime)).toBeGreaterThan(0);
  await page.evaluate(()=>complete());
  await expect.poll(()=>page.evaluate(()=>released.some(p=>p.endsWith('b'.repeat(32))))).toBe(true);
  await expect(playerStatus(page)).toHaveText('');
  expect(await video(page).getAttribute('src')).toContain(second);
  await closeAll(page);
  await expect.poll(()=>page.evaluate(()=>released.length)).toBe(3);
});

test('HomeBase 2 offers Recordings with previews only and closes when access is revoked',async({page})=>{
  await page.route('**/api/eufy_viewer/events?**',r=>r.fulfill({json:{complete:false,preview_entities:['camera.front'],recordings:[]}}));
  const previews=on=>page.evaluate(allowed=>{
    const front=card._hass.states['camera.front'];
    card.hass={...card._hass,states:{...card._hass.states,'camera.front':{...front,attributes:{...front.attributes,capabilities:{
      recordings:{available:false},recordingPreviews:{available:allowed},
    }}}}};
  },on);
  await previews(true);
  await page.getByRole('button',{name:'Recordings',exact:true}).click();
  await expect(events(page).locator('.status')).toContainText('may be missing');
  await previews(false);
  await expect(page.locator('.record-dialog')).toBeHidden();
  await expect(page.getByRole('button',{name:'Recordings',exact:true})).toBeHidden();
});
