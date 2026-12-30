import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { EufyError, type Device, type EufyMegaClient } from '@keesmod/eufy-mega-client';
import { MegaRecordings } from '../src/mega-recordings.js';

const day = '2026-09-11', signal = new AbortController().signal;
const row = (deviceId: string,stationId: string) => ({
  id: 'private-preview', deviceId, stationId, start: day+'T11:00:00', end: day+'T11:00:05',
  thumbnail: true, ring: false, bytes: 42,
});
function fixture(deletion=false) {
  const calls:string[] = [];
  const devices = [
    { id:'ONE',kind:'camera',stationId:'A' },
    { id:'TWO',kind:'camera',stationId:'B' },
  ] as Device[];
  const state = { playback: false, complete: true, returned: 20, truncated: true,
    previews: [{...row('ONE','A'), playbackId:'private-video',deletionId:'private-delete'}] };
  const client = {
    connected:true,
    recordingCalendar:async (owner:string) => {calls.push('calendar-'+owner);return [day];},
    listRecordings:async (owner:string,_day:string,cameras:string[])=>{
      calls.push('list-'+owner); assert.deepEqual(cameras,['TWO']);
      return { complete:state.complete, recordings:[{...row('TWO','B'),id:'private-full'}],returned:1 };
    },
    listRecordingPreviews:async (owner:string,_day:string,cameras:string[])=>{
      calls.push('preview-'+owner);assert.deepEqual(cameras,['ONE']);
      return {recordings:state.previews,truncated:state.truncated,returned:state.returned};
    },
    recordingThumbnail:async (id:string)=>{calls.push('image-'+id);return Buffer.from('fake');},
    downloadRecording:async (id:string):Promise<unknown>=>{calls.push('video-'+id);throw Error('unexpected download');},
    deleteHomeBase2Recording:async(id:string)=>{calls.push('single-'+id);return {outcome:'confirmed',reason:'confirmed',sends:1,resultCode:0};},
    deleteRecordings:async ()=>{calls.push('delete');return {deleted:1};},
  };
  const api=new MegaRecordings(()=>client as unknown as EufyMegaClient,()=>devices,()=>false,
    async serial=>serial==='TWO'?'full':state.playback?'playback':'preview',undefined,undefined,deletion);
  return {api,client,calls,state,devices};
}

test('mixed station scopes keep bounded pages separate and complete history mandatory',async()=>{
  const {api,calls,state}=fixture();
  const ids=['ONE','TWO'];
  assert.deepEqual(await api.calendar(ids,'2026-09',signal),{days:[day]});
  const page=await api.timeline(ids,day,signal);
  assert.deepEqual(calls,['calendar-A','calendar-B','list-B','preview-A']);
  assert.equal(page.complete,false);
  assert.deepEqual(page.preview_cameras,['ONE']);
  assert.equal(page.truncated,true);
  assert.equal(page.returned,2);
  assert.ok(!JSON.stringify(page).includes('private-'));
  const preview=page.recordings.find(r=>r.serial==='ONE')!;
  assert.equal(preview.playback_id,undefined);
  await api.thumbnail('ONE',preview.id,signal);
  assert.equal(calls.at(-1),'image-private-preview');
  await assert.rejects(api.video('ONE',preview.id,signal,async()=>{}),{code:'capability_unavailable'});
  const full=page.recordings.find(r=>r.serial==='TWO')!;
  await assert.rejects(api.delete([{serial:'TWO',id:full.id},{serial:'ONE',id:preview.id}],signal),{code:'capability_unavailable'});
  assert.equal(calls.includes('delete'),false);
  state.complete=false;
  await assert.rejects(api.timeline(ids,day,signal),{code:'history_incomplete'});
  state.previews=[];
  const empty=await api.list('ONE',day,signal);
  assert.deepEqual(empty,{recordings:[],complete:false,preview_cameras:['ONE'],returned:0,truncated:true,previews_ended:false});
  state.returned=21;
  await assert.rejects(api.list('ONE',day,signal),{code:'history_incomplete'});
});

test('preview handles cannot play, delete, cross an owner, survive lost consent or escape from summaries',async()=>{
  const {api,calls,state,devices}=fixture();
  state.playback=true;state.returned=1;state.truncated=false;
  const summary=await api.timeline(['ONE'],day,signal,true);
  assert.equal(summary.recordings[0]!.playback_id,undefined);
  await assert.rejects(api.thumbnail('ONE',summary.recordings[0]!.id,signal),{code:'recording_expired'});
  const page=await api.list('ONE',day,signal),clip=page.recordings[0]!;
  assert.match(clip.playback_id!,/^[a-f0-9]{32}$/);
  assert.notEqual(clip.playback_id,clip.id);
  assert.ok(!JSON.stringify(page).includes('private-'));
  await assert.rejects(api.video('ONE',clip.id,signal,async()=>{}),{code:'capability_unavailable'});
  await assert.rejects(api.thumbnail('ONE',clip.playback_id!,signal),{code:'recording_expired'});
  await assert.rejects(api.delete([{serial:'ONE',id:clip.playback_id!}],signal),{code:'capability_unavailable'});
  await assert.rejects(api.video('TWO',clip.playback_id!,signal,async()=>{}),{code:'recording_expired'});
  state.playback=false;
  await assert.rejects(api.video('ONE',clip.playback_id!,signal,async()=>{}),{code:'capability_unavailable'});
  state.playback=true;
  devices[0]!.stationId='B';
  await assert.rejects(api.thumbnail('ONE',clip.id,signal),{code:'recording_expired'});
  await assert.rejects(api.video('ONE',clip.playback_id!,signal,async()=>{}),{code:'recording_expired'});
  assert.deepEqual(calls,['preview-A','preview-A']);
  await assert.rejects(api.list('ONE',day,signal),{code:'history_incomplete'});
});

test('selected preview uses only the playback handle, private memory workspace and existing MP4 conversion',async()=>{
  const {api,client,state,calls}=fixture();
  state.playback=true;
  const clip=(await api.list('ONE',day,signal)).recordings[0]!;
  const context = api.context('ONE','A');
  assert.match(context,/^[a-f0-9]{32}$/);
  assert.equal(api.context('ONE','A'),context);
  await assert.rejects(api.video('ONE',clip.playback_id!,signal,async()=>{}),{code:'recording_expired'});
  await assert.rejects(api.video('ONE',clip.playback_id!,signal,async()=>{},'h264',false,undefined,api.context('TWO','B')),{code:'recording_expired'});
  assert.deepEqual(calls,['preview-A']);
  if (process.platform!=='linux') {
    await assert.rejects(api.video('ONE',clip.playback_id!,signal,async()=>{},'h264',false,undefined,context),{code:'recording_storage_unavailable'});
    assert.deepEqual(calls,['preview-A']);
    return;
  }
  client.downloadRecording=async id=>{
    calls.push('video-'+id);
    const input=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15','-t','1','-c:v','libx264','-threads','1','-f','h264','pipe:1']);
    assert.equal(input.status,0);
    return {video:Readable.from([input.stdout]),audio:Readable.from([]),metadata:{videoCodec:'h264',fps:15,audioCodec:'none'},
      completed:Promise.resolve({complete:true}),cancel:async()=>{}};
  };
  let output='';
  await api.video('ONE',clip.playback_id!,signal,async (result,_signal,binding)=>{
    assert.equal(binding,context);
    output=result.path;
    assert.ok(output.startsWith('/dev/shm/'));
    assert.ok(existsSync(output));
    assert.ok(result.size>0);
  },'h264',false,undefined,context);
  assert.equal(existsSync(output),false);
  assert.deepEqual(calls,['preview-A','video-private-video']);
});

test('client expiry is a 410 and recording context changes with the station and session', async () => {
  const {api,client}=fixture();
  const context=api.context('ONE','A');
  assert.notEqual(api.context('ONE','B'),context);
  const returned=api.context('ONE','A');
  assert.notEqual(returned,context);
  const preview=(await api.list('ONE',day,signal)).recordings[0]!;
  client.recordingThumbnail=async()=>{throw new EufyError('recording_expired');};
  await assert.rejects(api.thumbnail('ONE',preview.id,signal),{code:'recording_expired',status:410});
  api.forgetCamera('ONE');
  const reconnected=api.context('ONE','A');
  assert.notEqual(reconnected,returned);
  api.close();
  assert.notEqual(api.context('ONE','A'),reconnected);
});

test('late preview replies cannot repopulate retired handles or return content from the previous session', async () => {
  const { api, client, state } = fixture();
  state.playback = true;
  const full = (await api.list('TWO', day, signal)).recordings[0]!;
  const preview = (await api.list('ONE', day, signal)).recordings[0]!;
  const old = api.context('ONE', 'A');
  const expired = { code: 'recording_expired', status: 410 };
  const thumbnail = client.recordingThumbnail;
  client.recordingThumbnail = async id => { api.revokePreviews(); return thumbnail(id); };
  await assert.rejects(api.thumbnail('ONE', preview.id, signal), expired);
  await assert.rejects(api.video('ONE', preview.playback_id!, signal, async () => {}, 'h264', false, undefined, old), expired);
  assert.notEqual(api.context('ONE', 'A'), old);
  assert.deepEqual(await api.thumbnail('TWO', full.id, signal), Buffer.from('fake'));
  const calendar = client.recordingCalendar;
  client.recordingCalendar = async owner => { api.revokePreviews(); return calendar(owner); };
  await assert.rejects(api.calendar(['ONE'], '2026-09', signal), expired);
  assert.deepEqual(await api.calendar(['TWO'], '2026-09', signal), { days: [day] });
  const list = client.listRecordingPreviews;
  client.listRecordingPreviews = async (...args) => { api.revokePreviews(); return list(...args); };
  await assert.rejects(api.list('ONE', day, signal), expired);
  client.listRecordingPreviews = list;
  client.recordingThumbnail = thumbnail;
  const fresh = (await api.list('ONE', day, signal)).recordings[0]!;
  assert.deepEqual(await api.thumbnail('ONE', fresh.id, signal), Buffer.from('fake'));
});

test('partial paging keeps preview rights in mixed history and only reports bounded counts',async()=>{
  const {client,api,state,calls}=fixture();
  const previews=Array.from({length:25},(_,i)=>({...row('ONE','A'),id:'private-'+i}));
  const paging={rows:[20,7],advances:1,end:'end_reached',private:'excluded'};
  const result={complete:false,truncated:true,returned:25,recordings:previews,paging};
  client.listRecordingPreviews=async()=>result;
  const page=await api.timeline(['ONE','TWO'],day,signal);
  assert.equal(page.complete,false);
  assert.equal(page.returned,26);
  assert.deepEqual(page.preview_cameras,['ONE']);
  assert.equal(page.truncated,true);
  const clip=page.recordings.find(r=>r.serial==='ONE')!;
  assert.equal(clip.playback_id,undefined);
  await assert.rejects(api.delete([{serial:'ONE',id:clip.id}],signal),{code:'capability_unavailable'});
  assert.deepEqual(await api.previewPaging('ONE',day,signal),{pages:2,rows:[20,7],advances:1,end:'end_reached'});
  assert.deepEqual(calls,['list-B']);
  await assert.rejects(api.previewPaging('TWO',day,signal),{code:'capability_unavailable'});
  paging.end='private';
  await assert.rejects(api.previewPaging('ONE',day,signal),{code:'history_incomplete'});
  result.complete=true;
  await assert.rejects(api.list('ONE',day,signal),{code:'history_incomplete'});
  result.complete=false;result.returned=1281;
  await assert.rejects(api.list('ONE',day,signal),{code:'history_incomplete'});
  result.returned=25;state.complete=false;
  await assert.rejects(api.timeline(['ONE','TWO'],day,signal),{code:'history_incomplete'});
});

test('the paging check names why station rows are not listed, without identifiers',async()=>{
  const {client,api}=fixture();
  const page={complete:false,truncated:true,returned:2,recordings:[],paging:{rows:[2],advances:0,end:'end_reached'}};
  const report={pages:1,rows:[2],advances:0,end:'end_reached'};
  let rowClasses:unknown={own:0,otherDevice:1,stationMismatch:1,invalidTime:2,otherDay:0,cipherId:0,private:'excluded'};
  client.listRecordingPreviews=(async(_owner:string,_day:string,_ids:string[],options:{onObservation(o:unknown):void})=>{
    options.onObservation({owner:'station',code:null,rowClasses});return page;
  }) as never;
  assert.deepEqual(await api.previewPaging('ONE',day,signal),
    {...report,classes:{own:0,other_device:1,station_mismatch:1,invalid_time:2,other_day:0}});
  for(rowClasses of [null,undefined,{own:1},{own:21,otherDevice:0,stationMismatch:0,invalidTime:0,otherDay:0},
    {own:'private',otherDevice:0,stationMismatch:0,invalidTime:0,otherDay:0}])
    assert.deepEqual(await api.previewPaging('ONE',day,signal),report);
  // A refused reply is counted but not listed. A listed page with a bad row keeps its counts.
  page.paging={rows:[20],advances:0,end:'rejected'};
  rowClasses={own:0,otherDevice:0,stationMismatch:0,invalidTime:0,otherDay:0};
  assert.deepEqual(await api.previewPaging('ONE',day,signal),{pages:1,...page.paging});
  page.paging={rows:[20,8],advances:1,end:'rejected'};
  rowClasses={own:7,otherDevice:0,stationMismatch:1,invalidTime:0,otherDay:0};
  assert.deepEqual(await api.previewPaging('ONE',day,signal),
    {pages:2,...page.paging,classes:{own:7,other_device:0,station_mismatch:1,invalid_time:0,other_day:0}});
});

test('a day page says whether every HomeBase 2 read ended normally',async()=>{
  const {client,api}=fixture();
  const page={complete:false,truncated:true,returned:0,recordings:[] as unknown[]};
  const ended=async(ids=['ONE'])=>(await api.timeline(ids,day,signal) as {previews_ended?:boolean}).previews_ended;
  for(const end of ['end_reached','timeout','rejected','changed','limit']){
    client.listRecordingPreviews=async()=>({...page,paging:{rows:[20],advances:0,end}}) as never;
    assert.equal(await ended(),end==='end_reached',end);
  }
  // A client before paging does not say how the read ended.
  client.listRecordingPreviews=async()=>page as never;
  assert.equal(await ended(),false);
  assert.equal(await ended(['TWO']),undefined);
});

test('owner replacement while loading a later station revokes a paged result',async()=>{
  const {client,api}=fixture();
  const original=client.listRecordings;
  client.listRecordings=async(...args)=>{api.forgetCamera('ONE');return original(...args);};
  await assert.rejects(api.timeline(['ONE','TWO'],day,signal),{code:'recording_expired'});
});

test('calendar summaries request only one HomeBase 2 page and leave full history unchanged',async()=>{
  const {client,api,calls}=fixture();
  const original=client.listRecordingPreviews;
  client.listRecordingPreviews=async(owner,date,ids,settings)=>{
    assert.equal(settings.previewFirstPageOnly,true);
    assert.ok(settings.previewDeadline>performance.now());
    return original(owner,date,ids);
  };
  const page=await api.timeline(['ONE','TWO'],day,signal,true);
  assert.deepEqual(calls,['list-B','preview-A']);
  assert.equal(page.complete,false);
  const full=await api.timeline(['TWO'],day,signal);
  assert.equal(full.complete,true);
  assert.equal(full.returned,1);
});

test('one-page summaries do not report errors and a partial disconnect retains its cause',async()=>{
  const {client,devices}=fixture();
  const reports=[];
  const api=new MegaRecordings(()=>client as unknown as EufyMegaClient,()=>devices,()=>false,
    async()=> 'preview',undefined,(_owner,report)=>reports.push(report));
  client.listRecordingPreviews=async(_owner,_date,_ids,options)=>{
    options.onObservation({owner:'station',code:options.previewFirstPageOnly?null:'device_disconnected'});
    return {complete:false,truncated:true,returned:20,recordings:[]};
  };
  await api.timeline(['ONE'],day,signal,true);
  assert.equal(reports.length,0);
  await api.list('ONE',day,signal);
  assert.equal(reports.length,1);
  assert.equal(reports[0].observation.code,'device_disconnected');
  assert.equal(reports[0].returned,200);
});

test('a one-page calendar filter cannot report false preview-only counts for a playable day',async()=>{
  const {client,devices}=fixture();
  const reports=[];
  const api=new MegaRecordings(()=>client as unknown as EufyMegaClient,()=>devices,()=>false,
    async()=> 'playback',undefined,(_owner,report)=>reports.push(report));
  let failed=false;
  client.listRecordingPreviews=async(_owner,_date,_ids,options)=>{
    const summary=options.previewFirstPageOnly;
    const returned=summary?20:21;
    const previewOnly=summary?{path:19,account:0,storage:1,locked:0,key:0}:undefined;
    options.onObservation({owner:'station',code:failed?'device_disconnected':null,previewOnly});
    if (failed) throw new EufyError('device_disconnected');
    const recordings=Array.from({length:returned},(_,i)=>({
      ...row('ONE','A'),id:'preview-'+i,...(summary?{}:{playbackId:'play-'+i}),
    }));
    return {complete:false,truncated:true,returned,recordings};
  };
  const filter=await api.timeline(['ONE'],day,signal,true);
  assert.equal(filter.recordings.length,20);
  assert.ok(filter.recordings.every(r=>!r.playback_id));
  const dayList=await api.list('ONE',day,signal);
  assert.equal(dayList.recordings.length,21);
  assert.ok(dayList.recordings.every(r=>r.playback_id));
  assert.equal(reports.length,0);
  failed=true;
  await assert.rejects(api.timeline(['ONE'],day,signal,true));
  assert.equal(reports.length,1);
  assert.equal(reports[0].observation.code,'device_disconnected');
  assert.equal(reports[0].observation.previewOnly,undefined);
});

test('a successful list is recorded only when it has preview-only recordings',async()=>{
  const {client,devices}=fixture();
  const reports=[];
  const api=new MegaRecordings(()=>client as unknown as EufyMegaClient,()=>devices,()=>false,
    async()=> 'preview',undefined,(_owner,report)=>reports.push(report));
  let previewOnly;
  client.listRecordingPreviews=async(_owner,_date,_ids,options)=>{
    options.onObservation({owner:'station',code:null,...(previewOnly?{previewOnly}:{})});
    return {complete:false,truncated:true,returned:0,recordings:[]};
  };
  await api.list('ONE',day,signal);
  previewOnly={path:0,account:0,storage:0,locked:0,key:0};
  await api.list('ONE',day,signal);
  for (const invalid of [{extra:3},{locked:'1'},{key:10001},{get account(){throw new Error('PRIVATE')}}]) {
    previewOnly=invalid;
    await api.list('ONE',day,signal);
  }
  assert.equal(reports.length,0);
  previewOnly={path:0,account:0,storage:0,locked:0,key:3};
  await api.list('ONE',day,signal);
  assert.equal(reports.length,1);
  assert.equal(reports[0].returned,200);
});
test('only one scoped HomeBase 2 handle authorizes deletion, independent of playback',async()=>{
 const off=fixture();
 assert.equal((await off.api.timeline(['ONE'],day,signal)).recordings[0]!.deletion_id,undefined);
 const {api,calls,state}=fixture(true);
 state.playback=true;
 const page=await api.timeline(['ONE','TWO'],day,signal);
 const row=page.recordings.find(r=>r.serial==='ONE')!;
 const id=row.deletion_id!;
 assert.match(id,/^[a-f0-9]{32}$/);
 assert.ok(!JSON.stringify(page).includes('private-delete'));
 for (const item of [{serial:'ONE',id:row.id},{serial:'ONE',id:row.playback_id!},{serial:'TWO',id}])
   assert.equal((await api.deleteSelected(item,signal)).outcome,'rejected');
 await assert.rejects(api.thumbnail('ONE',id,signal));
 await assert.rejects(api.delete([{serial:'ONE',id}],signal));
 assert.equal((await api.deleteSelected({serial:'ONE',id},signal)).outcome,'confirmed');
 assert.equal((await api.deleteSelected({serial:'ONE',id},signal)).reason,'expired');
 assert.deepEqual(calls.filter(x=>x.startsWith('single-')),['single-private-delete']);
});

test('a lost client report cannot invent a send count or imply a refusal',async()=>{
 const {api,client}=fixture(true);
 const [row]=(await api.timeline(['ONE'],day,signal)).recordings;
 client.deleteHomeBase2Recording=async()=>{throw new Error('lost result');};
 assert.deepEqual(await api.deleteSelected({serial:'ONE',id:row!.deletion_id!},signal),
   {outcome:'unknown',reason:'uncertain',sends:null,resultCode:null});
});

test('session revocation aborts a pending single deletion and invalidates the handle',async()=>{
  const {client,api}=fixture(true);
  const [row]=(await api.timeline(['ONE'],day,signal)).recordings;
  const item={serial:'ONE',id:row!.deletion_id!};
  const started=Promise.withResolvers<AbortSignal>();
  client.deleteHomeBase2Recording=async (_id:string,abort:AbortSignal)=>{
    started.resolve(abort);
    await new Promise(resolve=>abort.addEventListener('abort',resolve,{once:true}));
    return {outcome:'unknown',reason:'uncertain',sends:1,resultCode:null};
  };
  const pending=api.deleteSelected(item,signal);
  const active=await started.promise;
  assert.equal(active.aborted,false);
  api.revokePreviews();
  assert.equal(active.aborted,true);
  assert.equal((await pending).outcome,'unknown');
  assert.equal((await api.deleteSelected(item,signal)).reason,'expired');
});

test('a disconnected client cannot start single deletion',async()=>{
  const {client,api,calls}=fixture(true);
  const [row]=(await api.timeline(['ONE'],day,signal)).recordings;
  client.connected=false;
  assert.deepEqual(await api.deleteSelected({serial:'ONE',id:row!.deletion_id!},signal),
    {outcome:'rejected',reason:'disconnected',sends:0,resultCode:null});
  assert.equal(calls.some(x=>x.startsWith('single-')),false);
});
