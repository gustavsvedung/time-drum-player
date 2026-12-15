import { createAudio } from './audio.js';
import { createClock } from './clock.js';
import { generatePattern } from './pattern.js';
import { createPerformer } from './performer.js';
import { createRepeatPlanner, repeatEvent } from './repeater.js';

const state = {
  bpm: 110,
  adLib: 0, // 0..1, read live by the performer
  kit: 'acoustic',
  simple: false, // keep it simple: plain, common grooves
  cool: false, // make it cool: a flavour on the drum mix, new each time it's switched on
  pattern: null,
};

const el = {
  start: document.getElementById('start'),
  tempo: document.getElementById('tempo'),
  bpm: document.getElementById('bpm'),
  adLib: document.getElementById('adlib'),
  kit: document.getElementById('kit'),
  simple: document.getElementById('simple'),
  cool: document.getElementById('cool'),
  led: document.getElementById('led'),
};

let audio = null;
let clock = null;
let performer = null;
let beat = null; // the four steps currently being played
let regenerate = false; // new groove at the next loop start
const repeats = createRepeatPlanner();
let repeatPlan = null; // beat repeat planned for the current bar

// --- staying awake ---------------------------------------------------------------
// A web page can't keep generating audio with the phone locked: the browser
// pauses its scripts. So while playing we keep the screen on instead.

let wakeLock = null;

async function keepAwake(on) {
  if (!('wakeLock' in navigator)) return;
  try {
    if (on && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // Refused (low battery mode, page not visible): nothing to do
  }
}

// The browser drops the wake lock whenever the page is hidden; take it back,
// and wake the audio up, when it's visible again.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !clock?.playing) return;
  audio.ctx.resume();
  keepAwake(true);
});

function ensureAudio() {
  if (audio) return;
  // iOS: play like a music app, so the silent switch doesn't mute it
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  audio = createAudio();
  audio.setKit(state.kit);
  audio.setBpm(state.bpm);
  clock = createClock(audio.ctx, {
    getBpm: () => state.bpm,
    getSwing: () => ({ amount: state.pattern?.swing ?? 0, unit: state.pattern?.swingUnit ?? 16 }),
    onStep,
  });
}

function newGroove() {
  state.pattern = generatePattern({ kit: state.kit, bpm: state.bpm, simple: state.simple });
  performer = createPerformer(state.pattern);
  console.info(`time: ${state.kit}${state.simple ? ' (simple)' : ''} / ${state.pattern.style}, swing ${state.pattern.swing.toFixed(2)}`);
}

function onStep(step, time, stepDur) {
  if (regenerate && step % state.pattern.length === 0) {
    regenerate = false;
    newGroove();
    updateMedia();
  }
  if (step % 4 === 0) beat = performer.beat(step, state.adLib, state.bpm);
  if (step % 16 === 0) repeatPlan = repeats.planBar(state.adLib);
  if (repeatPlan && step % 16 === repeatPlan.start) audio.repeat(repeatEvent(repeatPlan, time, stepDur));
  for (const hit of beat[step % 4]) {
    audio.trigger(hit.voice, time + hit.offset * stepDur + hit.shift, hit.vel);
  }
  if (step % 4 === 0) flashLed(time, step % 16 === 0);
}

function flashLed(time, downbeat) {
  const delay = Math.max(0, (time - audio.ctx.currentTime) * 1000);
  setTimeout(() => {
    if (!clock.playing) return;
    el.led.classList.toggle('downbeat', downbeat);
    el.led.classList.add('on');
    setTimeout(() => el.led.classList.remove('on'), 70);
  }, delay);
}

// --- lock screen / Control Center ------------------------------------------------

const media = 'mediaSession' in navigator ? navigator.mediaSession : null;

/** Square cover art drawn in the panel's style: the orange start button on the panel. */
function artwork(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#f4f3ef';
  g.fillRect(0, 0, size, size);
  g.fillStyle = '#ff5a1f';
  g.beginPath();
  g.arc(size / 2, size / 2, size * 0.3, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#191918';
  g.font = `700 ${Math.round(size * 0.09)}px Helvetica Neue, Helvetica, Arial, sans-serif`;
  g.fillText('time', size * 0.08, size * 0.14);
  return { src: c.toDataURL('image/png'), sizes: `${size}x${size}`, type: 'image/png' };
}
let covers = null;

function updateMedia() {
  if (!media) return;
  const playing = !!clock?.playing;
  media.playbackState = playing ? 'playing' : 'paused';
  if (!playing && !media.metadata) return;
  covers ??= [artwork(256), artwork(512)];
  media.metadata = new MediaMetadata({
    title: `time · ${state.bpm} bpm`,
    artist: state.kit + (state.simple ? ', simple' : ''),
    album: state.pattern?.style ?? '',
    artwork: covers,
  });
}

if (media) {
  const play = () => { if (!clock?.playing) toggle(); };
  const stop = () => { if (clock?.playing) toggle(); };
  for (const [action, fn] of [['play', play], ['pause', stop], ['stop', stop]]) {
    try { media.setActionHandler(action, fn); } catch { /* action not supported here */ }
  }
}

async function toggle() {
  ensureAudio();
  if (clock.playing) {
    clock.stop();
    audio.clearRepeat();
    keepAwake(false);
  } else {
    await audio.ctx.resume();
    regenerate = false;
    newGroove();
    clock.start();
    keepAwake(true);
  }
  el.start.setAttribute('aria-pressed', String(clock.playing));
  el.start.setAttribute('aria-label', clock.playing ? 'Stop' : 'Start');
  updateMedia();
}

function syncSlider(input) {
  const v = (input.value - input.min) / (input.max - input.min);
  input.style.setProperty('--v', v);
}

el.start.addEventListener('click', toggle);

el.tempo.addEventListener('input', () => {
  state.bpm = Math.round(el.tempo.value);
  el.bpm.textContent = state.bpm;
  audio?.setBpm(state.bpm);
  syncSlider(el.tempo);
});
el.tempo.addEventListener('change', updateMedia); // when the slider is let go

el.adLib.addEventListener('input', () => {
  state.adLib = el.adLib.value / 100;
  syncSlider(el.adLib);
});

el.kit.addEventListener('click', () => {
  state.kit = state.kit === 'electronic' ? 'acoustic' : 'electronic';
  el.kit.setAttribute('aria-checked', String(state.kit === 'electronic'));
  audio?.setKit(state.kit);
  updateMedia();
});

// Takes effect at the start of the next loop while playing, or on the next start.
el.simple.addEventListener('click', () => {
  state.simple = !state.simple;
  el.simple.setAttribute('aria-checked', String(state.simple));
  if (clock?.playing) regenerate = true;
  updateMedia();
});

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat) return;
  if (e.target instanceof HTMLButtonElement) return; // native button activation handles it
  e.preventDefault();
  toggle();
});

// Every switch-on rolls a new flavour; switching off lets echoes and rooms ring out.
el.cool.addEventListener('click', () => {
  ensureAudio();
  state.cool = !state.cool;
  el.cool.setAttribute('aria-checked', String(state.cool));
  const flavour = audio.setCool(state.cool);
  if (flavour) console.info(`time: cool / ${flavour}`);
});

// T opens the acoustic kit tuning panel. Local development only: saving needs serve.py.
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
let tuner = null;
document.addEventListener('keydown', async (e) => {
  if (!LOCAL || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Escape') tuner?.close();
  if (e.code !== 'KeyT') return;
  await audio.ready;
  tuner ??= (await import('./tuner.js')).createTuner(audio, () => state.kit);
  tuner.toggle();
});

// Created up front (suspended until the first press) so the samples load right away.
ensureAudio();

el.tempo.value = state.bpm;
el.bpm.textContent = state.bpm;
syncSlider(el.tempo);
syncSlider(el.adLib);
