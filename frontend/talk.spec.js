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
  // The camera's sound waits while the microphone is open.
  await expect(page.locator('.sound')).toHaveAttribute('aria-disabled', 'true');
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
  await expect(page.locator('.sound')).toHaveAttribute('aria-disabled', 'false');
  const sent = (await talkAudio(page)).length;
  await page.waitForTimeout(300);
  expect((await talkAudio(page)).length).toBe(sent);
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

test('#431 answer layout and top lens validate config, show only Talk and Hang up, unmute on Talk and hang up cleanly', async ({ page }) => {
  const rejected = config => page.evaluate(cfg => {
    try { card.setConfig(cfg); return null; } catch (error) { return error.message; }
  }, config);
  expect(await rejected({ entity: 'camera.front', layout: 'compact' })).toBe('layout must be "default" or "answer"');
  expect(await rejected({ entity: 'camera.front', lens: 'bottom' })).toBe('lens must be "full" or "top"');

  await withTalk(page);
  await page.evaluate(() => {
    // Enable WebRTC path with a stubbed video play so we can verify muted state on Talk.
    window.playCalls = 0;
    card._video.play = async () => { window.playCalls++; };
    card._video.requestVideoFrameCallback = cb => { window.videoFrameCb = cb; return 1; };
    card._video.cancelVideoFrameCallback = () => {};
    window.RealRTC = window.RTCPeerConnection;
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
    card.hass = { ...card._hass, states, entities, callService: async () => {} };
  });

  // Top lens crops to 4:3 from the top; Recordings button is hidden in answer layout.
  const lensStyle = await page.evaluate(() => {
    const style = getComputedStyle(card._snapshot);
    return { fit: style.objectFit, pos: style.objectPosition, cardHasClass: card.shadowRoot.querySelector('ha-card').classList.contains('lens-top'), stageHasClass: card._stage.classList.contains('lens-top') };
  });
  expect(lensStyle).toEqual({ fit: 'cover', pos: '50% 0%', cardHasClass: true, stageHasClass: true });
  await expect(page.getByRole('button', { name: 'Recordings' })).toBeHidden();

  // live_autostart starts the inline answer view automatically once in view.
  await expect.poll(() => page.evaluate(() => calls.length)).toBe(1);
  await page.evaluate(() => { receive({ type: 'ready', subscription: 11, fallback: true }); });
  await expect.poll(() => page.evaluate(() => typeof window.videoFrameCb)).toBe('function');
  await page.evaluate(() => { window.videoFrameCb(); });
  await expect(page.locator('.loader')).toBeHidden();

  // Only Talk and Hang up are visible; Pause, Stop, Enable sound and PTZ arrows are hidden.
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  const hangUp = page.getByRole('button', { name: 'Hang up', exact: true });
  await expect(talk).toBeVisible();
  await expect(hangUp).toBeVisible();
  await expect(page.locator('.stage .pause')).toBeHidden();
  await expect(page.locator('.stage .halt')).toBeHidden();
  await expect(page.locator('.sound')).toBeHidden();
  await expect(page.locator('.ptz')).toBeHidden();
  expect(await page.evaluate(() => card._video.muted)).toBe(true);

  // One tap on Talk unmutes live audio immediately and keeps it unmuted during and after talk.
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(1);
  expect(await page.evaluate(() => ({ muted: card._video.muted, playCalls: window.playCalls }))).toEqual({ muted: false, playCalls: 1 });
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 12 }));
  await expect(page.getByRole('button', { name: 'Stop talking', exact: true })).toBeVisible();
  expect(await page.evaluate(() => card._video.muted)).toBe(false);
  await page.getByRole('button', { name: 'Stop talking', exact: true }).click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(1);
  expect(await page.evaluate(() => card._video.muted)).toBe(false);

  // Start talking again, then Hang up ends talk and closes live view without re-autostarting on visibility wake.
  await talk.click();
  await expect.poll(() => page.evaluate(() => talkCalls.length)).toBe(2);
  await page.evaluate(() => talkReceive({ type: 'ready', subscription: 13 }));
  await hangUp.click();
  await expect.poll(() => page.evaluate(() => talkUnsubscribed)).toBe(2);
  await expect(page.locator('.stage')).toBeHidden();
  await expect(page.locator('.preview')).toBeVisible();
  expect(await page.evaluate(() => card._autostartBlocked)).toBe(true);

  // Dutch labels and fallback to Enable sound when camera has no talkback.
  await page.evaluate(() => {
    const states = { ...card._hass.states };
    states['camera.front'] = { ...states['camera.front'], attributes: { ...states['camera.front'].attributes, viewer_talkback: false } };
    card.hass = { ...card._hass, language: 'nl', states };
  });
  await page.getByRole('button', { name: 'Live bekijken' }).click();
  await expect(page.getByRole('button', { name: 'Ophangen', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Geluid aan', exact: true })).toBeVisible();
  await expect(page.locator('.talk')).toBeHidden();
  await page.getByRole('button', { name: 'Ophangen', exact: true }).click();
});

test('#431 card editor stores layout and lens only when non-default', async ({ page }) => {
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
    change({ live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' });
    change({ live_mode: 'inline', live_autostart: true, layout: 'default', lens: 'top' });
    change({ live_mode: 'inline', live_autostart: true, layout: 'default', lens: 'full' });
    return events;
  });
  expect(result).toEqual([
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true, layout: 'answer', lens: 'top' },
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true, lens: 'top' },
    { entity: 'camera.front', live_mode: 'inline', live_autostart: true },
  ]);
});
