// Sampled acoustic kit (Big Rusty Drums by Karoryfer Samples, CC0) shaped
// towards a damped, warm 70s sound: shortened drum decays, rolled-off top,
// tape-style saturation, bus compression and a short dark room.
//
// Each hit picks a velocity layer and one of several alternating takes, so
// repeated notes never sound identical.

const SAMPLE_ROOT = 'samples/';
const MIX_URL = new URL('./acoustic-mix.json', import.meta.url);

// The mix lives in acoustic-mix.json (press T on localhost for the tuning panel).
//
// voices, one entry per drum:
//   level: mix trim           close/oh: microphone blend (the overheads carry the recorded room)
//   maxLen: seconds kept      damp: [hold, decay time constant] towel-style damping / shortened ring
//   room: reverb send         lowpass: per-voice tone (Hz), leave out for none
//   pan: close-mic position, -1 left .. 1 right, from the drummer's seat (matches the overheads)
//   samples: borrow another voice's recordings, e.g. for hatOpen 'hatQuarter' (quarter open, tight),
//            'hatOpen' (half open, washier) or 'hatWide' (fully open, long)
//   rate: playback speed (below 1 = lower and longer)
//   sustain: [from s, dB per s, max dB] lifts the tail so the cymbal decays more slowly
// mics: master close and oh levels, multiplying every voice's own (rebuilds the kit)
// room: level (send return), size (reverb time, s), tone (lowpass, Hz)
// bus:  input gain, warmth (dB at 170 Hz), box (dB at 420 Hz), top (dB above 8 kHz),
//       drive (tape saturation), threshold (dB) and ratio of the glue compressor, output gain

// Fields that are baked into the mixed sample buffers; changing them rebuilds the voice.
const BAKED = ['samples', 'close', 'oh', 'pan', 'maxLen', 'sustain'];

// Voices the electronic patterns use that a drum kit doesn't have
const ALIAS = { clap: ['snare', 0.9], cowbell: ['rim', 0.9] };

const LAYER_CURVE = 1.2;   // how velocity spreads across the sampled layers
const LEVEL_LIFT = 0.15;   // lifts quiet layers a little so ghost notes stay audible
const FADE_OUT = 0.05;

function softClipCurve(k) {
  const n = 2048;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

/** A short, dark room: a few early reflections and a fast filtered-noise tail. */
function roomImpulse(ctx, rt60 = 0.38) {
  const seconds = Math.max(0.3, rt60 * 1.35);
  const sr = ctx.sampleRate;
  const len = Math.floor(seconds * sr);
  const buf = ctx.createBuffer(2, len, sr);
  const early = [[0.007, 0.5], [0.011, -0.42], [0.017, 0.36], [0.023, -0.3], [0.031, 0.24]];
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    let energy = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      lp += (Math.random() * 2 - 1 - lp) * 0.3;
      d[i] = t < 0.012 ? 0 : lp * Math.exp((-6.9 * t) / rt60);
    }
    for (const [t, amp] of early) d[Math.floor((t + ch * 0.0013) * sr)] += amp * 0.25;
    for (let i = 0; i < len; i++) energy += d[i] * d[i];
    const norm = 1 / Math.sqrt(energy);
    for (let i = 0; i < len; i++) d[i] *= norm;
  }
  return buf;
}

/** Blend the mono close mic and stereo overheads into one trimmed stereo buffer. */
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function mixTake(ctx, close, oh, spec) {
  const sr = close.sampleRate;
  const len = Math.min(close.length, oh.length, Math.floor(spec.maxLen * sr));
  const out = ctx.createBuffer(2, len, sr);
  const c = close.getChannelData(0);
  const fade = Math.floor(FADE_OUT * sr);
  let lift = null;
  if (spec.sustain) {
    const [from, dbPerSec, maxDb] = spec.sustain;
    lift = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const db = Math.min(maxDb, Math.max(0, i / sr - from) * dbPerSec);
      lift[i] = 10 ** (db / 20);
    }
  }
  // Equal-power pan of the mono close mic; unity gain in the centre.
  const angle = ((clamp(spec.pan ?? 0, -1, 1) + 1) * Math.PI) / 4;
  const closeGain = [Math.cos(angle) * Math.SQRT2 * spec.close, Math.sin(angle) * Math.SQRT2 * spec.close];
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const o = oh.getChannelData(Math.min(ch, oh.numberOfChannels - 1));
    const d = out.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const tail = (i > len - fade ? (len - i) / fade : 1) * (lift ? lift[i] : 1);
      d[i] = (c[i] * closeGain[ch] + o[i] * spec.oh) * tail;
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  return { buffer: out, peak };
}

/**
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} out
 */
export function createAcousticKit(ctx, out) {
  /** @type {{ voices: Record<string, object>, room: object, bus: object }} */
  let mix = null;
  const smooth = (param, value) => param.setTargetAtTime(value, ctx.currentTime, 0.02);

  // --- kit bus: tone -> saturation -> glue compression -------------------------
  const bus = ctx.createGain();

  const warmth = ctx.createBiquadFilter();
  warmth.type = 'peaking';
  warmth.frequency.value = 170;
  warmth.Q.value = 0.8;

  const boxCut = ctx.createBiquadFilter();
  boxCut.type = 'peaking';
  boxCut.frequency.value = 420;
  boxCut.Q.value = 1.1;

  const top = ctx.createBiquadFilter();
  top.type = 'highshelf';
  top.frequency.value = 8000;

  const tape = ctx.createWaveShaper();
  tape.oversample = '2x';
  let drive = null;

  const glue = ctx.createDynamicsCompressor();
  glue.knee.value = 6;
  glue.attack.value = 0.012;
  glue.release.value = 0.14;

  const makeup = ctx.createGain();

  bus.connect(warmth).connect(boxCut).connect(top).connect(tape).connect(glue).connect(makeup).connect(out);

  function applyBus(b) {
    smooth(bus.gain, b.input);
    smooth(warmth.gain, b.warmth);
    smooth(boxCut.gain, b.box);
    smooth(top.gain, b.top);
    if (b.drive !== drive) {
      drive = b.drive;
      tape.curve = softClipCurve(Math.max(0.05, drive));
    }
    smooth(glue.threshold, b.threshold);
    smooth(glue.ratio, b.ratio);
    smooth(makeup.gain, b.output);
  }

  // --- room -----------------------------------------------------------------------
  const room = ctx.createConvolver();
  let roomSize = null;
  const roomTone = ctx.createBiquadFilter();
  roomTone.type = 'lowpass';
  const roomLevel = ctx.createGain();
  room.connect(roomTone).connect(roomLevel).connect(bus);

  function applyRoom(r) {
    if (r.size !== roomSize) {
      roomSize = r.size;
      room.buffer = roomImpulse(ctx, roomSize);
    }
    smooth(roomTone.frequency, r.tone);
    smooth(roomLevel.gain, r.level);
  }

  // --- per-voice strips --------------------------------------------------------------
  const strips = {};

  function strip(name) {
    if (strips[name]) return strips[name];
    const input = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.5;
    const send = ctx.createGain();
    input.connect(lp).connect(bus);
    lp.connect(send).connect(room);
    return (strips[name] = { input, lp, send });
  }

  function applyStrip(name, spec) {
    const s = strip(name);
    smooth(s.input.gain, spec.level);
    smooth(s.lp.frequency, spec.lowpass ?? ctx.sampleRate / 2); // none = wide open
    smooth(s.send.gain, spec.room);
  }

  // --- samples ------------------------------------------------------------------------
  /** @type {Record<string, { takes: { buffer: AudioBuffer }[], lift: number, last: number }[]>} */
  const kit = {};
  const built = {}; // voice -> signature of the baked fields it was built with
  const building = {}; // voice -> build counter, so only the latest build lands
  let manifest = null;

  const decode = async (path) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(SAMPLE_ROOT + path);
        if (!res.ok) throw new Error(`sample ${path}: ${res.status}`);
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      }
    }
  };

  const signature = (spec) => JSON.stringify([BAKED.map((k) => spec[k]), mix.mics]);

  async function buildVoice(voice, voiceSpec) {
    const run = (building[voice] = (building[voice] ?? 0) + 1);
    const sig = signature(voiceSpec);
    // The master mic levels scale each voice's own blend
    const spec = { ...voiceSpec, close: voiceSpec.close * mix.mics.close, oh: voiceSpec.oh * mix.mics.oh };
    const layers = manifest[spec.samples ?? voice];
    if (!layers) return;
    const loaded = await Promise.all(layers.map(async (takes) => {
      const mixed = await Promise.all(takes.map(async (take) => {
        const [close, oh] = await Promise.all([decode(take.close), decode(take.oh)]);
        return mixTake(ctx, close, oh, spec);
      }));
      return { takes: mixed, peak: Math.max(...mixed.map((m) => m.peak)), lift: 1, last: -1 };
    }));
    if (run !== building[voice]) return; // a newer build has started
    const loudest = loaded[loaded.length - 1].peak;
    for (const layer of loaded) layer.lift = Math.pow(loudest / layer.peak, LEVEL_LIFT);
    kit[voice] = loaded;
    built[voice] = sig;
  }

  /**
   * Applies a whole mix. Gains, filters, sends, damping and rate change at once;
   * voices whose baked fields changed are rebuilt from their samples.
   * @returns {Promise<void>} resolves when any rebuilds are done
   */
  function setMix(next) {
    mix = next;
    mix.mics ??= { close: 1, oh: 1 };
    applyBus(mix.bus);
    applyRoom(mix.room);
    const builds = [];
    for (const [voice, spec] of Object.entries(mix.voices)) {
      applyStrip(voice, spec);
      if (built[voice] !== signature(spec)) builds.push(buildVoice(voice, spec));
    }
    return Promise.all(builds).then(() => {});
  }

  async function load() {
    const [m, settings] = await Promise.all([
      fetch(SAMPLE_ROOT + 'manifest.json').then((r) => r.json()),
      fetch(MIX_URL, { cache: 'no-store' }).then((r) => r.json()),
    ]);
    manifest = m;
    await setMix(settings);
  }

  let openHat = null;

  function trigger(voice, time, vel) {
    if (ALIAS[voice]) {
      const [target, scale] = ALIAS[voice];
      voice = target;
      vel *= scale;
    }
    const layers = kit[voice];
    if (!layers) return;
    const spec = mix.voices[voice];
    vel = Math.min(1, Math.max(0.02, vel));

    // Velocity layer, with a little dither so neighbouring layers blend
    const n = layers.length;
    const pos = Math.pow(vel, LAYER_CURVE) * (n - 1) + (Math.random() - 0.5) * 0.6;
    const idx = Math.min(n - 1, Math.max(0, Math.round(pos)));
    const layer = layers[idx];

    // Alternate takes, never the same one twice in a row
    let take = Math.floor(Math.random() * layer.takes.length);
    if (take === layer.last && layer.takes.length > 1) take = (take + 1) % layer.takes.length;
    layer.last = take;

    // The layer already carries most of the dynamics; trim the remainder.
    const layerVel = Math.pow(Math.max(idx, 0.35) / (n - 1), 1 / LAYER_CURVE);
    const level = layer.lift * Math.min(1.5, Math.max(0.55, vel / layerVel));

    const src = ctx.createBufferSource();
    src.buffer = layer.takes[take].buffer;
    src.playbackRate.value = (spec.rate ?? 1) * (1 + (Math.random() - 0.5) * 0.008);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, time);
    src.connect(g).connect(strips[voice].input);
    src.start(time);

    if (spec.damp) {
      const [hold, tc] = spec.damp;
      g.gain.setTargetAtTime(0, time + hold, tc);
      src.stop(time + hold + tc * 7);
    }

    if (voice === 'hatClosed' || voice === 'hatOpen') {
      if (openHat) openHat.gain.setTargetAtTime(0, time, 0.012);
      openHat = voice === 'hatOpen' ? g : null;
    }
  }

  return {
    trigger,
    ready: load(),
    setMix,
    /** A copy of the mix in use */
    getMix: () => structuredClone(mix),
    /** Sample sets in the manifest, for voices that borrow recordings */
    sampleSets: () => Object.keys(manifest ?? {}),
  };
}
