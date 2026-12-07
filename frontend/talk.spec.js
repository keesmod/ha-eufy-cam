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
  await expect(page.locator('.live-status')).toHaveText('Talking needs the microphone, which the browser allows only over HTTPS or in the Home Assistant app.');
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
