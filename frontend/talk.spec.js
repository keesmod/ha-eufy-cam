import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../custom_components/eufy_viewer/frontend/eufy-viewer-card.js', import.meta.url), 'utf8');

// #434: Talk needs a secure context for the microphone and the AudioWorklet, so
// these specs load the card on localhost, which browsers treat as secure.
test.beforeEach(async ({ page }) => {
  await page.route('http://localhost:9434/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
  await page.goto('http://localhost:9434/');
  await page.addScriptTag({ content: source.replace('export class EufyViewerCard', 'class EufyViewerCard'), type: 'module' });
  await page.evaluate(async () => {
    await customElements.whenDefined('eufy-viewer-card');
    window.calls = []; window.closeCount = 0; window.acks = [];
    const connection = new EventTarget();
    connection.subscribeMessage = async (callback, message, options) => {
      calls.push({ message, options }); window.receive = callback;
      return async () => { window.closeCount++; };
    };
    window.connection = connection;
    window.card = document.createElement('eufy-viewer-card');
    document.body.append(card);
    card.setConfig({ entity: 'camera.front' });
    card.hass = { language: 'en', connection, states: { 'camera.front': { state: 'idle', attributes: { friendly_name: 'Front', viewer_card: true } } }, callWS: async msg => { window.acks.push(msg); return { accepted: true }; } };
  });
});

/** Delivers the next JPEG frame of the live view and waits until the card acknowledged it. */
async function frame(page) {
  const before = await page.evaluate(() => acks.filter(message => message.type === 'eufy_viewer/ack').length);
  await page.evaluate(() => {
    window.sequence = (window.sequence ?? 0) + 1;
    const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16;
    receive({ type: 'frame', subscription: 9, sequence, jpeg: canvas.toDataURL('image/jpeg').split(',')[1] });
  });
  await expect.poll(() => page.evaluate(() => acks.filter(message => message.type === 'eufy_viewer/ack').length)).toBe(before + 1);
}
/** Opens live view and delivers its first JPEG frame, after which Talk works. */
async function watchLive(page, name = 'Watch live') {
  await page.getByRole('button', { name }).click();
  await frame(page);
  await expect(page.locator('.loader')).toBeHidden();
}

/** A camera with talkback, a secure page, a synthetic microphone and a recording talk subscription. */
async function withTalk(page, { talkback = true, capability = { available: true }, secure = true, microphone = 'ok' } = {}) {
  await page.evaluate(({ talkback, capability, secure, microphone }) => {
    window.talkCalls = []; window.talkUnsubscribed = 0; window.microphoneCalls = 0; window.stoppedTracks = 0;
    Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async constraints => {
      microphoneCalls++; window.microphoneConstraints = constraints;
      if (microphone !== 'ok') throw new DOMException('denied', 'NotAllowedError');
      const context = new AudioContext();
      const tone = context.createOscillator(); tone.frequency.value = 440;
      const destination = context.createMediaStreamDestination();
      tone.connect(destination); tone.start();
      const stream = destination.stream;
      for (const track of stream.getTracks()) { const stop = track.stop.bind(track); track.stop = () => { stoppedTracks++; stop(); }; }
      return stream;
    } } });
    const original = connection.subscribeMessage;
    connection.subscribeMessage = async (callback, message, options) => {
      if (message.type !== 'eufy_viewer/talk') return original(callback, message, options);
      talkCalls.push({ message, options }); window.talkReceive = callback;
      return async () => { talkUnsubscribed++; };
    };
    const states = { ...card._hass.states };
    const { capabilities: _previous, ...attributes } = states['camera.front'].attributes;
    states['camera.front'] = { ...states['camera.front'], attributes: { ...attributes, viewer_webrtc: false, viewer_talkback: talkback, ...(capability ? { capabilities: { talkback: capability } } : {}) } };
    card.hass = { ...card._hass, states };
  }, { talkback, capability, secure, microphone });
}
const talkAudio = page => page.evaluate(() => acks.filter(message => message.type === 'eufy_viewer/talk_audio'));

test('#434 Talk sends 16 kHz PCM only after the camera talks, mutes nothing it should not and stops cleanly', async ({ page }) => {
  await withTalk(page);
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeHidden();
  await watchLive(page);
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  await expect(talk).toBeEnabled();
  await expect(talk).not.toHaveAttribute('aria-pressed');
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  expect(await page.evaluate(() => talkCalls[0])).toEqual({ message: { type: 'eufy_viewer/talk', entity_id: 'camera.front' }, options: { resubscribe: false } });
  expect(await page.evaluate(() => microphoneConstraints)).toEqual({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const stop = page.getByRole('button', { name: 'Stop talking', exact: true });
  await expect(stop).toBeVisible();
  // Nothing is sent before the camera talks, and the card says it is starting.
  await expect(page.locator('.live-status')).toHaveText('Starting to talk…');
  // Live frames keep coming and leave the message in place.
  await frame(page);
  await expect(page.locator('.live-status')).toHaveText('Starting to talk…');
  // #431: the sound button stays usable while the microphone is open.
  await expect(page.locator('.sound')).not.toHaveAttribute('aria-disabled', 'true');
  // A step message from meanwhile stays when the camera starts talking.
  await page.evaluate(() => card._showNotice('The HomeBase refused the step'));
  await page.waitForTimeout(300);
  expect(await talkAudio(page)).toEqual([]);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 7 }));
  await page.waitForTimeout(200);
  await expect(page.locator('.live-status')).toHaveText('The HomeBase refused the step');
  // Without such a message the starting message gives way to what the JPEG live view shows.
  await page.evaluate(() => card._clearNotice());
  await expect(page.locator('.live-status')).toHaveText('Live video without sound');
  await expect.poll(async () => (await talkAudio(page)).length, { timeout: 5000 }).toBeGreaterThan(2);
  const chunks = await talkAudio(page);
  for (const chunk of chunks) {
    expect(chunk.subscription).toBe(7);
    // 100 ms of signed 16-bit mono PCM at 16 kHz.
    expect(Buffer.from(chunk.audio, 'base64').length).toBe(3200);
  }
  // The tone reaches the chunks, not silence.
  expect(Buffer.from(chunks.at(-1).audio, 'base64').some(byte => byte !== 0)).toBe(true);
  await stop.click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  await expect.poll(() => page.evaluate(() => stoppedTracks)).toBe(1);
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeEnabled();
  await expect(page.locator('.sound')).not.toHaveAttribute('aria-disabled', 'true');
  const sent = (await talkAudio(page)).length;
  await page.waitForTimeout(300);
  expect((await talkAudio(page)).length).toBe(sent);
});

test('#431 Talk in the standard layout turns live sound on for two-way talk, and the sound button stays usable', async ({ page }) => {
  await withTalk(page);
  await page.evaluate(() => {
    window.playCalls = 0;
    card._video.play = async () => { window.playCalls++; };
    card._video.requestVideoFrameCallback = cb => { window.videoFrameCb = cb; return 1; };
    card._video.cancelVideoFrameCallback = () => { window.videoFrameCb = undefined; };
    window.RTCPeerConnection = class {
      connectionState = 'connected'; iceConnectionState = 'connected'; iceGatheringState = 'complete';
      localDescription = null; remoteDescription = null;
      addTransceiver() {}
      getReceivers() { return []; }
      async createOffer() { return { sdp: 'v=0', type: 'offer' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription(d) { this.remoteDescription = d; }
      async addIceCandidate() {}
      close() {}
    };
    const states = { ...card._hass.states };
    states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_webrtc: true } };
    card.setConfig({ entity: 'camera.front', live_mode: 'inline' });
    card.hass = { ...card._hass, states };
  });
  await page.getByRole('button', { name: 'Watch live' }).click();
  await expect.poll(() => page.evaluate(() => calls.length)).toBe(1);
  await page.evaluate(() => { receive({ type: 'ready', subscription: 11, fallback: true }); });
  await expect.poll(() => page.evaluate(() => typeof window.videoFrameCb)).toBe('function');
  await page.evaluate(() => { window.videoFrameCb(); });
  await expect(page.locator('.loader')).toBeHidden();
  // The standard layout starts muted.
  const sound = page.locator('.sound');
  await expect(sound).toHaveText('Enable sound');
  expect(await page.evaluate(() => card._video.muted)).toBe(true);
  // One tap on Talk opens the microphone and turns live sound on within the same gesture.
  const playsBefore = await page.evaluate(() => window.playCalls);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  expect(await page.evaluate(() => window.playCalls)).toBeGreaterThan(playsBefore);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 13 }));
  await expect(sound).toHaveText('Mute sound');
  await expect(sound).not.toHaveAttribute('aria-disabled', 'true');
  // The sound button mutes and unmutes the camera while the talk keeps running.
  await sound.click();
  expect(await page.evaluate(() => card._video.muted)).toBe(true);
  await expect(sound).toHaveText('Enable sound');
  await sound.click();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  expect(await page.evaluate(() => talkUnsubscribed)).toBe(0);
  // Stop talking leaves the sound as it is.
  await page.getByRole('button', { name: 'Stop talking', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await expect(sound).toHaveText('Mute sound');
  // A talk that starts with the sound on keeps it on.
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(2);
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
});

test('#434 the bridge end of a talk shows why, and closing live view ends a talk', async ({ page }) => {
  await withTalk(page);
  await watchLive(page);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 7 }));
  await page.evaluate(() => talkReceive({ type: 'ended', reason: 'max_duration' }));
  await expect(page.locator('.live-status')).toHaveText('Talking stopped after 60 seconds.');
  await frame(page);
  await expect(page.locator('.live-status')).toHaveText('Talking stopped after 60 seconds.');
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  await expect.poll(() => page.evaluate(() => stoppedTracks)).toBe(1);
  // The next talk replaces the message.
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('Starting to talk…');
  await page.getByRole('button', { name: 'Stop talking', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('Live video without sound');
  for (const [reason, text] of [['station_busy', 'The camera is busy. Try again shortly.'], ['talkback_rejected', 'The camera refused talking.'], ['PRIVATE', 'Talking failed. Try again.'], [undefined, 'Talking failed. Try again.']]) {
    await page.getByRole('button', { name: 'Talk', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop talking', exact: true })).toBeVisible();
    await page.evaluate(reason => talkReceive({ type: 'ended', ...(reason ? { reason } : {}) }), reason);
    await expect(page.locator('.live-status')).toHaveText(text);
  }
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop talking', exact: true })).toBeVisible();
  const before = await page.evaluate(() => talkUnsubscribed);
  await page.evaluate(() => talkReceive({ type: 'ended', reason: 'idle' }));
  await expect(page.locator('.live-status')).toHaveText('Talking stopped because no audio arrived for 3 seconds.');
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(before + 1);
  // The end of live view takes the talk message with it.
  await page.getByRole('button', { name: 'Close live view' }).click();
  await expect(page.locator('.status')).toHaveText('');
  // Closing live view ends a running talk.
  await watchLive(page);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop talking', exact: true })).toBeVisible();
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 8 }));
  const tracks = await page.evaluate(() => stoppedTracks);
  await page.getByRole('button', { name: 'Close live view' }).click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(before + 2);
  await expect.poll(() => page.evaluate(() => stoppedTracks)).toBe(tracks + 1);
});

test('#434 Talk explains a missing secure context or microphone and sends nothing', async ({ page }) => {
  await withTalk(page, { secure: false });
  await watchLive(page);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('Talking needs the microphone, which browsers and the Home Assistant app allow only over HTTPS.');
  expect(await page.evaluate(() => [microphoneCalls, talkCalls.length])).toEqual([0, 0]);
  await page.getByRole('button', { name: 'Close live view' }).click();
  await expect(page.locator('.status')).toHaveText('');
  // An audio context that cannot start ends the press the same way.
  await page.evaluate(() => { window.RealAudioContext = window.AudioContext; window.AudioContext = function () { throw new Error('no audio'); }; });
  await withTalk(page);
  await watchLive(page);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('Talking failed. Try again.');
  expect(await page.evaluate(() => talkCalls.length)).toBe(0);
  await page.getByRole('button', { name: 'Close live view' }).click();
  await expect(page.locator('.status')).toHaveText('');
  await page.evaluate(() => { window.AudioContext = window.RealAudioContext; });
  await watchLive(page);
  await withTalk(page, { microphone: 'denied' });
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('The microphone is not available or access was refused.');
  expect(await page.evaluate(() => [microphoneCalls, talkCalls.length])).toEqual([1, 0]);
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeEnabled();
  // The message goes with the live view.
  await page.getByRole('button', { name: 'Close live view' }).click();
  await expect(page.locator('.status')).toHaveText('');
});

test('#434 no Talk without the bridge route or the capability, and none before the video plays', async ({ page }) => {
  for (const options of [{ talkback: false }, { capability: null }, { capability: { available: false } }]) {
    await withTalk(page, options);
    await watchLive(page);
    await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'Close live view' }).click();
  }
  await withTalk(page);
  await page.getByRole('button', { name: 'Watch live' }).click();
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  await expect(talk).toHaveAttribute('aria-disabled', 'true');
  await talk.click({ force: true });
  expect(await page.evaluate(() => [microphoneCalls, talkCalls.length])).toEqual([0, 0]);
});

test('#431 answer layout and top lens validate config, start with live sound on, show only Talk and Hang up and hang up cleanly', async ({ page }) => {
  const rejected = config => page.evaluate(cfg => {
    try { card.setConfig(cfg); return null; } catch (error) { return error.message; }
  }, config);
  expect(await rejected({ entity: 'camera.front', layout: 'compact' })).toBe('layout must be "default" or "answer"');
  expect(await rejected({ entity: 'camera.front', lens: 'middle' })).toBe('lens must be "full", "top" or "bottom"');
  for (const hangup_action of ['/lovelace/door', null, [], { navigation_path: '/lovelace/door' }]) {
    expect(await rejected({ entity: 'camera.front', layout: 'answer', hangup_action })).toBe('hangup_action must be an action with an action key, such as action: navigate');
  }
  expect(await rejected({ entity: 'camera.front', hangup_action: { action: 'navigate', navigation_path: '/lovelace/door' } })).toBe('hangup_action requires layout "answer"');
  expect(await rejected({ entity: 'camera.front', layout: 'answer', hangup_action: { action: 'navigate', navigation_path: '/lovelace/door' } })).toBe(null);
  await page.evaluate(() => card.setConfig({ entity: 'camera.front' }));

  await withTalk(page);
  await page.evaluate(() => {
    // Re-attach the card after setting autostart so IntersectionObserver fires deterministically.
    const hass = card._hass;
    card.remove();
    window.card = document.createElement('eufy-viewer-card');
    window.playCalls = 0;
    card._video.play = async () => { window.playCalls++; };
    card._video.requestVideoFrameCallback = cb => { window.videoFrameCb = cb; return 1; };
    card._video.cancelVideoFrameCallback = () => { window.videoFrameCb = undefined; };
    window.RTCPeerConnection = class {
      connectionState = 'connected'; iceConnectionState = 'connected'; iceGatheringState = 'complete';
      localDescription = null; remoteDescription = null;
      addTransceiver() {}
      getReceivers() { return []; }
      async createOffer() { return { sdp: 'v=0', type: 'offer' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription(d) { this.remoteDescription = d; }
      async addIceCandidate() {}
      close() {}
    };
    const states = { ...hass.states };
    states['camera.front'] = {
      ...states['camera.front'],
      attributes: {
        ...states['camera.front'].attributes,
        viewer_webrtc: true,
        capabilities: { talkback: { available: true }, panTilt: { available: true }, recordings: { available: true } },
      },
    };
    const entities = {
      'camera.front': { entity_id: 'camera.front', device_id: 'dev1', platform: 'eufy_viewer' },
      'button.pan_left': { entity_id: 'button.pan_left', device_id: 'dev1', platform: 'eufy_viewer', translation_key: 'pan_left' },
    };
    card.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' });
    card.hass = { ...hass, states, entities, callService: async () => {} };
    document.body.append(card);
  });

  // Top lens crops to 4:3 from the top on snapshot, video and live image; Recordings is hidden in answer layout.
  const lensStyle = await page.evaluate(() => {
    const snap = getComputedStyle(card._snapshot), vid = getComputedStyle(card._video), img = getComputedStyle(card._live);
    return {
      snap: { ratio: snap.aspectRatio, fit: snap.objectFit, pos: snap.objectPosition },
      vid: { ratio: vid.aspectRatio, fit: vid.objectFit, pos: vid.objectPosition },
      img: { ratio: img.aspectRatio, fit: img.objectFit, pos: img.objectPosition },
      cardHasClass: card.shadowRoot.querySelector('ha-card').classList.contains('lens-top'),
      stageHasClass: card._stage.classList.contains('lens-top'),
    };
  });
  expect(lensStyle).toEqual({
    snap: { ratio: '4 / 3', fit: 'cover', pos: '50% 0%' },
    vid: { ratio: '4 / 3', fit: 'cover', pos: '50% 0%' },
    img: { ratio: '4 / 3', fit: 'cover', pos: '50% 0%' },
    cardHasClass: true, stageHasClass: true,
  });
  await expect(page.getByRole('button', { name: 'Recordings' })).toBeHidden();

  // live_autostart starts the inline answer view automatically once in view.
  await expect.poll(() => page.evaluate(() => calls.length)).toBe(1);
  await page.evaluate(() => { receive({ type: 'ready', subscription: 11, fallback: true }); });
  await expect.poll(() => page.evaluate(() => typeof window.videoFrameCb)).toBe('function');
  await page.evaluate(() => { window.videoFrameCb(); });
  await expect(page.locator('.loader')).toBeHidden();

  // Only Talk and Hang up are visible; Pause, Stop, Enable sound and PTZ arrows are hidden, and live sound starts on.
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  const hangUp = page.getByRole('button', { name: 'Hang up', exact: true });
  await expect(talk).toBeVisible();
  await expect(hangUp).toBeVisible();
  await expect(page.locator('.stage .pause')).toBeHidden();
  await expect(page.locator('.stage .halt')).toBeHidden();
  await expect(page.locator('.sound')).toBeHidden();
  await expect(page.locator('.ptz')).toBeHidden();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);

  // Talk keeps live audio unmuted during and after talk for a two-way conversation. While talking it keeps its label
  // next to Hang up and shows itself pressed, without a Stop talking button, and a second tap stops talking.
  await expect(talk).toHaveAttribute('aria-pressed', 'false');
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  expect(await page.evaluate(() => ({ muted: card._video.muted, playCalls: window.playCalls }))).toEqual({ muted: false, playCalls: 0 });
  await expect(talk).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 12 }));
  await expect(talk).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Stop talking', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => [...card._stage.querySelectorAll('.bar button')].filter(button => !button.hidden).map(button => button.textContent))).toEqual(['Talk', 'Hang up']);
  expect(await page.evaluate(() => getComputedStyle(card._talkButton).backgroundColor)).not.toBe(await page.evaluate(() => getComputedStyle(card._stopButton).backgroundColor));
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  await expect(talk).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.stage')).toBeVisible();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);

  // Start talking again, then Hang up ends talk, closes live view and blocks autostart on visibility wake.
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(2);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 13 }));
  await hangUp.click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(2);
  await expect(page.locator('.stage')).toBeHidden();
  await expect(page.locator('.preview')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => calls.length)).toBe(1);

  // Escape in inline answer layout also hangs up and blocks autostart, while manual tap starts live again.
  await page.getByRole('button', { name: 'Watch live' }).click();
  await expect.poll(() => page.evaluate(() => calls.length)).toBe(2);
  await page.evaluate(() => { card._stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await expect(page.locator('.stage')).toBeHidden();
  expect(await page.evaluate(() => card._autostartBlocked)).toBe(true);

  // Dynamic layout switch while talking stops the active talk cleanly.
  await page.getByRole('button', { name: 'Watch live' }).click();
  await expect.poll(() => page.evaluate(() => calls.length)).toBe(3);
  await page.evaluate(() => { receive({ type: 'ready', subscription: 14, fallback: true }); });
  await expect.poll(() => page.evaluate(() => typeof window.videoFrameCb)).toBe('function');
  await page.evaluate(() => { window.videoFrameCb(); });
  await expect(page.locator('.loader')).toBeHidden();
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(3);
  await page.evaluate(() => { card.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'default', lens: 'top' }); });
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(3);
  await page.evaluate(() => { card.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' }); });

  // Switching layout while getUserMedia is pending aborts talking and stops the microphone track.
  await page.evaluate(() => {
    const originalGetUserMedia = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async constraints => {
      navigator.mediaDevices.getUserMedia = originalGetUserMedia;
      const stream = await originalGetUserMedia(constraints);
      return await new Promise(resolve => { window.resolveMic = () => { delete window.resolveMic; resolve(stream); }; });
    };
  });
  const tracksBefore = await page.evaluate(() => stoppedTracks);
  await talk.click();
  await expect.poll(() => page.evaluate(() => typeof window.resolveMic)).toBe('function');
  await page.evaluate(() => {
    card.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'default', lens: 'top' });
    window.resolveMic();
  });
  await expect.poll(() => page.evaluate(() => stoppedTracks)).toBe(tracksBefore + 1);
  expect(await page.evaluate(() => talkCalls.length)).toBe(3);
  await page.evaluate(() => { card.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' }); });
  await hangUp.click();

  // Dutch labels and sound toggle when camera has no talkback (live sound starts on).
  await page.evaluate(() => {
    const states = { ...card._hass.states };
    states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_talkback: false } };
    card.hass = { ...card._hass, language: 'nl', states };
  });
  await page.getByRole('button', { name: 'Live bekijken' }).click();
  await expect(page.getByRole('button', { name: 'Ophangen', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Geluid uit', exact: true })).toBeVisible();
  await expect(page.locator('.talk')).toBeHidden();
  await page.getByRole('button', { name: 'Ophangen', exact: true }).click();
});

test('#431 answer layout falls back to muted WebRTC and shows Enable sound when autoplay blocks unmuted playback', async ({ page }) => {
  await withTalk(page, { talkback: true, microphone: 'ok' });
  await page.evaluate(() => {
    window.peers = [];
    window.fallbacks = [];
    window.audioStops = 0;
    const origCallWS = card._hass.callWS;
    card._hass.callWS = async message => {
      if (message.type === 'eufy_viewer/fallback') { window.fallbacks.push(message.reason); return { accepted: true }; }
      if (message.type === 'eufy_viewer/signal' && message.audio && message.stop) { window.audioStops++; return { accepted: true }; }
      if (message.type === 'eufy_viewer/signal') return { accepted: true };
      return origCallWS(message);
    };
    window.playAttempts = [];
    window.blockUnmuted = true;
    card._video.play = async () => {
      window.playAttempts.push(card._video.muted);
      if (window.blockUnmuted && !card._video.muted) throw new DOMException('Not allowed', 'NotAllowedError');
    };
    card._video.requestVideoFrameCallback = cb => { window.videoFrameCb = cb; return 1; };
    card._video.cancelVideoFrameCallback = () => { window.videoFrameCb = undefined; };
    window.RTCPeerConnection = class {
      connectionState = 'connected'; iceConnectionState = 'connected'; iceGatheringState = 'complete';
      localDescription = null; remoteDescription = null;
      constructor() { window.peers.push(this); }
      addTransceiver() {}
      getReceivers() { return []; }
      async createOffer() { return { sdp: 'v=0', type: 'offer' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription(d) { this.remoteDescription = d; }
      async addIceCandidate() {}
      close() {}
    };
    const states = { ...card._hass.states };
    states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_webrtc: true, viewer_late_audio: true } };
    card.setConfig({ entity: 'camera.front', live_mode: 'inline', layout: 'answer', lens: 'top' });
    card.hass = { ...card._hass, states };
  });

  // Two concurrent main-peer ontrack events under blocked unmuted autoplay retry muted without falling back to JPEG.
  await page.getByRole('button', { name: 'Watch live' }).click();
  await page.evaluate(() => { receive({ type: 'ready', subscription: 31, fallback: true }); });
  await expect.poll(() => page.evaluate(() => window.peers.length)).toBe(1);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    canvas.getContext('2d').fillRect(0, 0, 16, 16);
    const v1 = canvas.captureStream(5).getVideoTracks()[0];
    const v2 = canvas.captureStream(5).getVideoTracks()[0];
    window.peers[0].ontrack({ track: v1 });
    window.peers[0].ontrack({ track: v2 });
  });
  await expect.poll(() => page.evaluate(() => card._video.muted)).toBe(true);
  expect(await page.evaluate(() => ({ attempts: window.playAttempts, fallbacks: window.fallbacks }))).toEqual({ attempts: [false, false, true, true], fallbacks: [] });
  await expect(page.getByRole('button', { name: 'Enable sound', exact: true })).toBeVisible();

  // Tapping Enable sound unmutes and hides Enable sound again in answer layout.
  await page.evaluate(() => { window.blockUnmuted = false; window.videoFrameCb(); });
  await expect(page.locator('.loader')).toBeHidden();
  await page.getByRole('button', { name: 'Enable sound', exact: true }).click();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await expect(page.locator('.sound')).toBeHidden();

  // Late-audio autoplay rejection while talking in answer layout retries muted without closing audio and leaves Enable sound clickable.
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 32 }));
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => {
    window.blockUnmuted = true;
    window.playAttempts = [];
    receive({ type: 'audio_ready' });
  });
  await expect.poll(() => page.evaluate(() => window.peers.length)).toBe(2);
  await page.evaluate(() => {
    const ctx = new AudioContext();
    const audioTrack = ctx.createMediaStreamDestination().stream.getAudioTracks()[0];
    window.peers[1].ontrack({ track: audioTrack });
  });
  await expect.poll(() => page.evaluate(() => card._video.muted)).toBe(true);
  expect(await page.evaluate(() => ({ attempts: window.playAttempts, audioStops: window.audioStops }))).toEqual({ attempts: [false, true], audioStops: 0 });
  const enableSound = page.getByRole('button', { name: 'Enable sound', exact: true });
  await expect(enableSound).toBeVisible();
  await expect(enableSound).not.toHaveAttribute('aria-disabled', 'true');

  await page.evaluate(() => { window.blockUnmuted = false; });
  await enableSound.click();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await expect(page.locator('.sound')).toBeHidden();
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();
});

test('#431 answer layout handles JPEG fallback, denied mic and dialog mode cleanly', async ({ page }) => {
  // JPEG fallback: Talk works without touching video playback, and sound button stays hidden even without talkback.
  await withTalk(page, { talkback: true, microphone: 'ok' });
  await page.evaluate(() => {
    window.playCalls = 0;
    card._video.play = async () => { window.playCalls++; };
    card.setConfig({ entity: 'camera.front', live_mode: 'dialog', layout: 'answer', lens: 'top' });
  });
  expect(await page.evaluate(() => ({
    cardClass: card.shadowRoot.querySelector('ha-card').classList.contains('lens-top'),
    stageClass: card._stage.classList.contains('lens-top'),
    answerClass: card._stage.classList.contains('answer'),
  }))).toEqual({ cardClass: true, stageClass: true, answerClass: true });
  await watchLive(page);
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hang up', exact: true })).toBeVisible();
  await expect(page.locator('.sound')).toBeHidden();
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  expect(await page.evaluate(() => ({ muted: card._video.muted, playCalls: window.playCalls }))).toEqual({ muted: true, playCalls: 0 });
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => card._video.muted)).toBe(true);
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();

  // In JPEG fallback without talkback, sound button stays hidden.
  await withTalk(page, { talkback: false });
  await watchLive(page);
  await expect(page.locator('.sound')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Hang up', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();

  // Denied mic in WebRTC answer layout after muted autoplay fallback still unmutes live audio, hides Enable sound and shows the notice.
  await withTalk(page, { talkback: true, microphone: 'denied' });
  await page.evaluate(() => {
    window.playCalls = 0;
    card._video.play = async () => { window.playCalls++; };
    card._video.requestVideoFrameCallback = cb => { window.videoFrameCb = cb; return 1; };
    card._video.cancelVideoFrameCallback = () => { window.videoFrameCb = undefined; };
    window.RTCPeerConnection = class {
      connectionState = 'connected'; iceConnectionState = 'connected'; iceGatheringState = 'complete';
      localDescription = null; remoteDescription = null;
      addTransceiver() {}
      getReceivers() { return []; }
      async createOffer() { return { sdp: 'v=0', type: 'offer' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription(d) { this.remoteDescription = d; }
      async addIceCandidate() {}
      close() {}
    };
    const states = { ...card._hass.states };
    states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_webrtc: true } };
    card.hass = { ...card._hass, states };
  });
  await page.getByRole('button', { name: 'Watch live' }).click();
  await page.evaluate(() => { receive({ type: 'ready', subscription: 21, fallback: true }); });
  await expect.poll(() => page.evaluate(() => typeof window.videoFrameCb)).toBe('function');
  await page.evaluate(() => { window.videoFrameCb(); card._video.muted = true; card._controls(); });
  await expect(page.locator('.loader')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Enable sound', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(page.locator('.live-status')).toHaveText('The microphone is not available or access was refused.');
  await expect(page.locator('.sound')).toBeHidden();
  expect(await page.evaluate(() => ({ muted: card._video.muted, playCalls: window.playCalls, talkCalls: talkCalls.length }))).toEqual({ muted: false, playCalls: 1, talkCalls: 0 });
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();
});

test('#431 card editor stores layout and lens only when non-default and preserves untouched keys on partial updates', async ({ page }) => {
  const result = await page.evaluate(async () => {
    await customElements.whenDefined('eufy-viewer-card-editor');
    const editor = document.createElement('eufy-viewer-card-editor');
    const events = [];
    editor.addEventListener('config-changed', event => events.push(event.detail.config));
    document.body.append(editor);
    editor.setConfig({ entity: 'camera.front', live_mode: 'inline', live_autostart: true });
    editor.hass = card._hass;
    const form = editor.querySelector('ha-form');
    const change = value => form.dispatchEvent(new CustomEvent('value-changed', { detail: { value } }));
    change({ layout: 'answer' });
    change({ lens: 'top' });
    change({ layout: 'default' });
    change({ lens: 'full' });
    return events;
  });
  expect(result).toEqual([
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer' },
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' },
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true, lens: 'top' },
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true },
  ]);
});

// #430: a frame with two equal lenses stacked, as a SoloCam S340 in double view sends it, the wide-angle lens on top and
// the telephoto lens below. The top lens is red. The bottom lens is blue with a yellow first and a green last tenth, so
// the colours down the middle of a box show where its crop starts and ends.
const installStacked = page => page.evaluate(() => {
  window.stackedCanvas = (width, height, canvas = document.createElement('canvas')) => {
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'), half = height / 2, band = half / 10;
    context.fillStyle = '#ff0000'; context.fillRect(0, 0, width, half);
    context.fillStyle = '#0000ff'; context.fillRect(0, half, width, half);
    context.fillStyle = '#ffff00'; context.fillRect(0, half, width, band);
    context.fillStyle = '#00ff00'; context.fillRect(0, height - band, width, band);
    context.fillStyle = '#ffffff'; context.font = `bold ${Math.round(half / 6)}px sans-serif`; context.textBaseline = 'middle';
    context.fillText('WIDE', width * 0.04, half / 2); context.fillText('TELE', width * 0.04, half * 1.5);
    return canvas;
  };
});
/** Delivers a stacked JPEG live frame and waits until the card acknowledged it. */
async function stackedFrame(page, width, height) {
  const before = await page.evaluate(() => acks.filter(message => message.type === 'eufy_viewer/ack').length);
  await page.evaluate(({ width, height }) => {
    window.sequence = (window.sequence ?? 0) + 1;
    receive({ type: 'frame', subscription: 9, sequence, jpeg: stackedCanvas(width, height).toDataURL('image/jpeg', 0.92).split(',')[1] });
  }, { width, height });
  await expect.poll(() => page.evaluate(() => acks.filter(message => message.type === 'eufy_viewer/ack').length)).toBe(before + 1);
}
/** The colours down the middle of an element as the page shows it, at fractions of its height. */
async function colours(page, locator, rows) {
  const png = (await locator.screenshot()).toString('base64');
  return page.evaluate(async ({ png, rows }) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const named = { red: [255, 0, 0], blue: [0, 0, 255], yellow: [255, 255, 0], green: [0, 255, 0], none: [16, 22, 30] };
    return rows.map(row => {
      const [r, g, b] = context.getImageData(Math.floor(bitmap.width / 2), Math.min(bitmap.height - 1, Math.floor(bitmap.height * row)), 1, 1).data;
      const distance = ([x, y, z]) => Math.hypot(x - r, y - g, z - b);
      return Object.keys(named).reduce((best, name) => distance(named[name]) < distance(named[best]) ? name : best);
    });
  }, { png, rows });
}
const LENS_ROWS = [0.03, 0.3, 0.7, 0.97];
const LENS_VIEW = {
  // The whole frame, letterboxed into 16:9.
  full: { fit: 'contain', position: '50% 50%', shape: 9 / 16, colours: ['red', 'red', 'blue', 'green'] },
  // The doorbell's 4:3 box from the top, which on this frame shows the top lens and the top of the bottom lens.
  top: { fit: 'cover', position: '50% 0%', shape: 3 / 4, colours: ['red', 'red', 'red', 'blue'] },
  // Exactly the bottom lens, from its yellow first to its green last tenth.
  bottom: { fit: 'cover', position: '50% 100%', shape: 9 / 16, colours: ['yellow', 'blue', 'blue', 'green'] },
};
/** Checks the box of a snapshot, live image or video against a lens: its CSS, its shape on the page and what it shows. */
async function expectLens(page, selector, lens, half) {
  const view = LENS_VIEW[lens];
  const element = page.locator(`eufy-viewer-card ${selector}`);
  const box = await element.evaluate(element => {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    return { ratio: style.aspectRatio, fit: style.objectFit, position: style.objectPosition, shape: rect.height / rect.width };
  });
  expect({ ...box, shape: undefined }).toEqual({ ratio: { full: '16 / 9', top: '4 / 3', bottom: half }[lens], fit: view.fit, position: view.position, shape: undefined });
  expect(box.shape).toBeCloseTo(view.shape, 2);
  expect(await colours(page, element, LENS_ROWS)).toEqual(view.colours);
  // Nothing of the top lens shows in the bottom lens box.
  if (lens === 'bottom') expect(await colours(page, element, Array.from({ length: 50 }, (_, i) => 0.01 + i * 0.02))).not.toContain('red');
}
/** A WebRTC fixture whose video track shows a stacked frame. */
const installStackedWebRTC = (page, width, height) => page.evaluate(({ width, height }) => {
  window.peers = [];
  window.RTCPeerConnection = class {
    connectionState = 'connected'; iceConnectionState = 'connected'; iceGatheringState = 'complete';
    localDescription = null; remoteDescription = null;
    constructor() { peers.push(this); }
    addTransceiver() {}
    getReceivers() { return []; }
    async createOffer() { return { sdp: 'v=0', type: 'offer' }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription(d) { this.remoteDescription = d; }
    async addIceCandidate() {}
    close() {}
  };
  const canvas = stackedCanvas(width, height);
  clearInterval(window.redraw); window.redraw = setInterval(() => stackedCanvas(width, height, canvas), 100);
  // Closing live view stops the element's tracks, so each session gets its own.
  window.stackedTrack = () => canvas.captureStream(10).getVideoTracks()[0];
  const states = { ...card._hass.states };
  states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_webrtc: true } };
  card.hass = { ...card._hass, states };
}, { width, height });
async function watchStackedWebRTC(page) {
  const count = await page.evaluate(() => peers.length);
  await page.getByRole('button', { name: 'Watch live' }).click();
  await page.evaluate(() => receive({ type: 'ready', subscription: 30, fallback: true }));
  await expect.poll(() => page.evaluate(() => peers.length)).toBe(count + 1);
  await page.evaluate(() => peers.at(-1).ontrack({ track: stackedTrack() }));
  await expect(page.locator('.loader')).toBeHidden();
}
const showSnapshot = (page, width, height) => page.evaluate(async ({ width, height }) => {
  window.snapshotPng = stackedCanvas(width, height).toDataURL('image/png').split(',')[1];
  const states = { ...card._hass.states };
  states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, entity_picture: '/api/camera_proxy/camera.front?token=fixture', snapshot_received_at: `2026-12-19T15:00:${String(width % 60).padStart(2, '0')}Z` } };
  card.hass = { ...card._hass, states };
}, { width, height });
const routeSnapshot = page => page.route('**/api/camera_proxy/**', async route => route.fulfill({ contentType: 'image/png', body: Buffer.from(await page.evaluate(() => snapshotPng), 'base64') }));

test('#430 lens: bottom shows only the lower of two stacked lenses on the snapshot and in live view, while full and top keep their view', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  await installStacked(page);
  await routeSnapshot(page);
  await page.evaluate(() => { card.style.width = '480px'; });
  // The S340's double view: snapshot 960×1080, live 1280×1440, each lens 16:9.
  await showSnapshot(page, 960, 1080);
  await expect(page.locator('.snapshot')).toBeVisible();
  for (const lens of ['full', 'top', 'bottom']) {
    await page.evaluate(lens => card.setConfig({ entity: 'camera.front', lens }), lens);
    await expectLens(page, '.snapshot', lens, '960 / 540');
    // JPEG live view in the popup.
    await page.getByRole('button', { name: 'Watch live' }).click();
    await stackedFrame(page, 1280, 1440);
    await expect(page.locator('.loader')).toBeHidden();
    await expectLens(page, 'img.live', lens, '1280 / 720');
    await page.getByRole('button', { name: 'Close live view' }).click();
    await expect(page.locator('dialog:not(.record-dialog)')).toBeHidden();
  }
  // WebRTC video, inside the card and in the popup.
  await installStackedWebRTC(page, 1280, 1440);
  for (const live_mode of ['inline', 'dialog']) {
    for (const lens of ['full', 'top', 'bottom']) {
      await page.evaluate(config => card.setConfig({ entity: 'camera.front', ...config }), { live_mode, lens });
      await watchStackedWebRTC(page);
      await expectLens(page, 'video.live', lens, '1280 / 720');
      await page.getByRole('button', { name: 'Close live view' }).click();
      await expect(page.locator('.stage .stop')).toBeHidden();
    }
  }
});

test('#430 a bottom lens box is 16:9 until a frame size is known, then follows the snapshot, so it does not jump', async ({ page }) => {
  await installStacked(page);
  await routeSnapshot(page);
  await page.evaluate(() => { card.style.width = '480px'; card.setConfig({ entity: 'camera.front', live_mode: 'inline', lens: 'bottom' }); });
  const box = selector => page.evaluate(selector => {
    const element = card.shadowRoot.querySelector(selector);
    return { ratio: getComputedStyle(element).aspectRatio, height: Math.round(element.getBoundingClientRect().height) };
  }, selector);
  // No snapshot and no frame yet: the placeholder and the live boxes keep the 16:9 shape of one S340 lens.
  expect(await box('.empty')).toEqual({ ratio: '16 / 9', height: 270 });
  await page.getByRole('button', { name: 'Watch live' }).click();
  expect(await box('img.live')).toEqual({ ratio: '16 / 9', height: 270 });
  expect(await page.evaluate(() => getComputedStyle(card._video).aspectRatio)).toBe('16 / 9');
  // The first S340 frame keeps that height.
  await stackedFrame(page, 1280, 1440);
  expect(await box('img.live')).toEqual({ ratio: '1280 / 720', height: 270 });
  await page.getByRole('button', { name: 'Close live view' }).click();

  // A camera whose stacked lenses are 8:5: the live view takes the snapshot's shape before its own first frame.
  await page.evaluate(() => {
    const hass = card._hass; card.remove();
    window.card = document.createElement('eufy-viewer-card');
    card.style.width = '480px';
    card.setConfig({ entity: 'camera.front', live_mode: 'inline', lens: 'bottom' });
    card.hass = hass;
    document.body.append(card);
  });
  await showSnapshot(page, 960, 1200);
  await expect(page.locator('.snapshot')).toBeVisible();
  expect(await box('.snapshot')).toEqual({ ratio: '960 / 600', height: 300 });
  await page.getByRole('button', { name: 'Watch live' }).click();
  expect(await box('img.live')).toEqual({ ratio: '960 / 600', height: 300 });
  expect(await page.evaluate(() => getComputedStyle(card._video).aspectRatio)).toBe('960 / 600');
  await stackedFrame(page, 640, 800);
  expect(await box('img.live')).toEqual({ ratio: '640 / 400', height: 300 });
  await page.getByRole('button', { name: 'Close live view' }).click();
  // The next live view of the same camera starts in the shape of its last frame.
  await page.getByRole('button', { name: 'Watch live' }).click();
  expect(await box('img.live')).toEqual({ ratio: '640 / 400', height: 300 });
  await page.getByRole('button', { name: 'Close live view' }).click();

  // Another camera without a snapshot does not take the shapes of the previous one.
  await page.evaluate(() => {
    card.hass = { ...card._hass, states: { ...card._hass.states, 'camera.back': { state: 'idle', attributes: { friendly_name: 'Back', viewer_card: true } } } };
    card.setConfig({ entity: 'camera.back', live_mode: 'inline', lens: 'bottom' });
  });
  await page.getByRole('button', { name: 'Watch live' }).click();
  expect(await box('img.live')).toEqual({ ratio: '16 / 9', height: 270 });
  expect(await page.evaluate(() => getComputedStyle(card._video).aspectRatio)).toBe('16 / 9');
  await page.getByRole('button', { name: 'Close live view' }).click();
});

test('#430 the card accepts lens: bottom, and the card editor offers it and stores it', async ({ page }) => {
  const rejected = config => page.evaluate(cfg => {
    try { card.setConfig(cfg); return null; } catch (error) { return error.message; }
  }, config);
  expect(await rejected({ entity: 'camera.front', lens: 'middle' })).toBe('lens must be "full", "top" or "bottom"');
  expect(await rejected({ entity: 'camera.front', lens: 'bottom' })).toBe(null);
  expect(await page.evaluate(() => ({
    card: [...card.shadowRoot.querySelector('ha-card').classList].filter(name => name.startsWith('lens-')),
    stage: [...card._stage.classList].filter(name => name.startsWith('lens-')),
  }))).toEqual({ card: ['lens-bottom'], stage: ['lens-bottom'] });
  const result = await page.evaluate(async () => {
    await customElements.whenDefined('eufy-viewer-card-editor');
    const editor = document.createElement('eufy-viewer-card-editor');
    const events = [];
    editor.addEventListener('config-changed', event => events.push(event.detail.config));
    document.body.append(editor);
    editor.setConfig({ entity: 'camera.front', lens: 'bottom' });
    editor.hass = card._hass;
    const form = editor.querySelector('ha-form');
    const lensField = () => form.schema.find(field => field.name === 'lens').selector.select.options;
    const english = { options: lensField(), data: form.data.lens };
    const change = value => form.dispatchEvent(new CustomEvent('value-changed', { detail: { value } }));
    change({ lens: 'top' });
    change({ lens: 'bottom' });
    const stored = form.data.lens;
    change({ lens: 'full' });
    change({ lens: 'bottom' });
    editor.hass = { ...card._hass, language: 'nl' };
    return { english, stored, events, dutch: lensField().map(option => option.label) };
  });
  expect(result.english).toEqual({
    options: [{ value: 'full', label: 'Full image (default)' }, { value: 'top', label: 'Top lens only (dual-camera doorbell)' }, { value: 'bottom', label: 'Bottom lens only (SoloCam S340 double view)' }],
    data: 'bottom',
  });
  expect(result.stored).toBe('bottom');
  expect(result.events).toEqual([
    { entity: 'camera.front', lens: 'top' },
    { entity: 'camera.front', lens: 'bottom' },
    { entity: 'camera.front' },
    { entity: 'camera.front', lens: 'bottom' },
  ]);
  expect(result.dutch).toEqual(['Volledig beeld (standaard)', "Alleen bovenste lens (deurbel met twee camera's)", 'Alleen onderste lens (SoloCam S340 dubbel beeld)']);
});

test('#431 hangup_action runs after Hang up through Home Assistant, ends talk and live view first, and runs for nothing else', async ({ page }) => {
  await withTalk(page);
  await page.evaluate(() => {
    window.actions = [];
    document.addEventListener('hass-action', event => {
      actions.push({ detail: event.detail, composed: event.composed, stage: !card._stage.hidden, open: card._open, talking: card._talk !== undefined, unsubscribed: talkUnsubscribed });
    });
    card.setConfig({ entity: 'camera.front', live_mode: 'inline', layout: 'answer', hangup_action: { action: 'navigate', navigation_path: '/eufy-security/front-door' } });
  });
  await watchLive(page);
  // A keyboard press on Talk keeps a visible focus ring on its pressed fill, also in forced colours.
  await page.getByRole('button', { name: 'Talk', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 41 }));
  // A text colour unlike the browser's HighlightText, so the forced-colours check sees which colour the ring takes.
  await page.evaluate(() => card.style.setProperty('--text-primary-color', 'rgb(1, 2, 3)'));
  const ring = () => page.evaluate(() => { const style = getComputedStyle(card._talkButton); return { focus: card._talkButton.matches(':focus-visible'), pressed: card._talkButton.getAttribute('aria-pressed'), outline: style.outlineStyle, ringMatchesText: style.outlineColor === style.color, ringOnFill: style.outlineColor === style.backgroundColor }; });
  expect(await ring()).toEqual({ focus: true, pressed: 'true', outline: 'solid', ringMatchesText: true, ringOnFill: false });
  await page.emulateMedia({ forcedColors: 'active' });
  expect(await ring()).toEqual({ focus: true, pressed: 'true', outline: 'solid', ringMatchesText: true, ringOnFill: false });
  await page.emulateMedia({ forcedColors: 'none' });
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();
  // One action, the way Home Assistant runs a card's tap action, after talk and live view ended.
  expect(await page.evaluate(() => actions)).toEqual([{
    detail: { config: { entity: 'camera.front', tap_action: { action: 'navigate', navigation_path: '/eufy-security/front-door' } }, action: 'tap' },
    composed: true, stage: false, open: false, talking: false, unsubscribed: 1,
  }]);
  // Escape in the inline answer view is the keyboard Hang up and runs it as well.
  await watchLive(page);
  await page.evaluate(() => { card._stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await expect.poll(() => page.evaluate(() => actions.length)).toBe(2);
  // In the popup, Hang up, Escape and a tap outside the popup hang up and run it.
  await page.evaluate(() => card.setConfig({ entity: 'camera.front', layout: 'answer', hangup_action: { action: 'navigate', navigation_path: '/eufy-security/front-door' } }));
  await watchLive(page);
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();
  await expect(page.locator('dialog:not(.record-dialog)')).toBeHidden();
  await watchLive(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog:not(.record-dialog)')).toBeHidden();
  await watchLive(page);
  await page.mouse.click(2, 2);
  await expect(page.locator('dialog:not(.record-dialog)')).toBeHidden();
  expect(await page.evaluate(() => actions.map(action => [action.open, action.detail.config.tap_action.action]))).toEqual([[false, 'navigate'], [false, 'navigate'], [false, 'navigate'], [false, 'navigate'], [false, 'navigate']]);
  // The end of a live view that the user did not hang up runs nothing.
  await watchLive(page);
  await page.evaluate(() => receive({ type: 'ended', reason: 'max_duration' }));
  await expect(page.locator('.stage')).toBeHidden();
  // action: none and an answer layout without hangup_action run nothing, and neither does Close in the default layout.
  for (const config of [{ layout: 'answer', hangup_action: { action: 'none' } }, { layout: 'answer' }, {}]) {
    await page.evaluate(config => card.setConfig({ entity: 'camera.front', live_mode: 'inline', ...config }), config);
    await watchLive(page);
    await page.locator('.stage .stop').click();
    await expect(page.locator('.stage')).toBeHidden();
  }
  expect(await page.evaluate(() => actions.length)).toBe(5);
});

test('#431 the card editor offers the action after Hang up only in answer layout and stores no action as an absent key', async ({ page }) => {
  const result = await page.evaluate(async () => {
    await customElements.whenDefined('eufy-viewer-card-editor');
    const editor = document.createElement('eufy-viewer-card-editor');
    const events = [];
    editor.addEventListener('config-changed', event => events.push(event.detail.config));
    document.body.append(editor);
    editor.setConfig({ entity: 'camera.front', live_mode: 'inline' });
    editor.hass = card._hass;
    const form = editor.querySelector('ha-form');
    const names = () => form.schema.map(field => field.name);
    const change = value => form.dispatchEvent(new CustomEvent('value-changed', { detail: { value } }));
    const before = names();
    change({ layout: 'answer' });
    const answer = { names: names(), field: form.schema.find(field => field.name === 'hangup_action'), label: form.computeLabel({ name: 'hangup_action' }), helper: form.computeHelper({ name: 'hangup_action' }) };
    const navigate = { action: 'navigate', navigation_path: '/eufy-security/front-door' };
    change({ hangup_action: navigate });
    const data = form.data;
    change({ lens: 'top' });
    change({ hangup_action: { action: 'none' } });
    change({ hangup_action: navigate });
    change({ layout: 'default' });
    const after = names();
    editor.hass = { ...card._hass, language: 'nl' };
    return { before, answer, data, events, after, dutch: [form.computeLabel({ name: 'hangup_action' }), form.computeHelper({ name: 'hangup_action' })] };
  });
  expect(result.before).toEqual(['live_mode', 'live_autostart', 'layout', 'lens']);
  expect(result.answer).toEqual({
    names: ['live_mode', 'live_autostart', 'layout', 'hangup_action', 'lens'],
    field: { name: 'hangup_action', selector: { ui_action: { actions: ['navigate', 'url', 'perform-action', 'none'], default_action: 'none' } } },
    label: 'Action after Hang up', helper: 'For example, go back to the door view.',
  });
  expect(result.data).toEqual({ live_mode: 'inline', live_autostart: false, layout: 'answer', hangup_action: { action: 'navigate', navigation_path: '/eufy-security/front-door' }, lens: 'full' });
  const navigate = { action: 'navigate', navigation_path: '/eufy-security/front-door' };
  expect(result.events).toEqual([
    { entity: 'camera.front', live_mode: 'inline', layout: 'answer' },
    { entity: 'camera.front', live_mode: 'inline', layout: 'answer', hangup_action: navigate },
    { entity: 'camera.front', live_mode: 'inline', layout: 'answer', lens: 'top', hangup_action: navigate },
    { entity: 'camera.front', live_mode: 'inline', layout: 'answer', lens: 'top' },
    { entity: 'camera.front', live_mode: 'inline', layout: 'answer', lens: 'top', hangup_action: navigate },
    { entity: 'camera.front', live_mode: 'inline', lens: 'top' },
  ]);
  expect(result.after).toEqual(['live_mode', 'live_autostart', 'layout', 'lens']);
  expect(result.dutch).toEqual(['Actie na Ophangen', 'Bijvoorbeeld terug naar de weergave van de deur.']);
});

async function inlineWithSettings(page, secondCamera = false) {
  await withTalk(page);
  await page.evaluate(second => {
    document.body.style.display = 'flex';
    card.style.width = '360px';
    card.setConfig({ entity: 'camera.front', live_mode: 'inline' });
    const entities = { 'camera.front': { entity_id: 'camera.front', device_id: 'front', platform: 'eufy_viewer' } };
    const states = { ...card._hass.states };
    if (second) {
      entities['camera.back'] = { entity_id: 'camera.back', device_id: 'back', platform: 'eufy_viewer' };
      states['camera.back'] = { state: 'idle', attributes: { friendly_name: 'Back', viewer_card: true } };
    }
    card.hass = { ...card._hass, entities, states };
    if (second) {
      const other = document.createElement('eufy-viewer-card');
      other.style.width = '360px';
      other.setConfig({ entity: 'camera.back' });
      other.hass = card._hass;
      document.body.append(other);
    }
    window.loadCardHelpers = async () => ({});
  }, secondCamera);
  await page.locator('eufy-viewer-card').first().locator('.preview').click();
  await frame(page);
}

test('camera settings release the inline stream and Talk without restarting on close', async ({ page }) => {
  await inlineWithSettings(page);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  await page.locator('.head').click();
  await expect(page.locator('.settings-dialog')).toBeVisible();
  expect(await page.evaluate(() => [stoppedTracks, talkUnsubscribed, closeCount])).toEqual([1, 1, 1]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.preview')).toBeVisible();
  expect(await page.evaluate(() => calls.length)).toBe(1);
});

test('settings cover every Talk button, so a second camera releases the first microphone but leaves its video alone', async ({ page }) => {
  await inlineWithSettings(page, true);
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  await page.getByRole('button', { name: 'Back · Camera settings' }).click();
  await expect(page.locator('.settings-dialog')).toBeVisible();
  expect(await page.evaluate(() => [stoppedTracks, talkUnsubscribed, closeCount])).toEqual([1, 1, 0]);
  await page.keyboard.press('Escape');
  await frame(page);
  await expect(page.getByRole('button', { name: 'Talk', exact: true })).toBeVisible();
});

test('a late microphone grant cannot start Talk after opening and closing another camera’s settings', async ({ page }) => {
  await inlineWithSettings(page, true);
  await page.evaluate(() => {
    const grant = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { window.allow = () => resolve(grant()); });
  });
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await page.getByRole('button', { name: 'Back · Camera settings' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => allow());
  await expect.poll(() => page.evaluate(() => stoppedTracks)).toBe(1);
  expect(await page.evaluate(() => [talkCalls.length, closeCount])).toEqual([0, 0]);
});
