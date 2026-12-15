// "make it cool": a flavour on the whole drum mix, new every time it's switched on.
//
// Each switch-on picks one character (never the same twice in a row), rolls its
// settings within a tasteful range and sometimes adds a second spice:
//
//   cassette    4-track crunch: saturation, narrow band, wow & flutter, hiss, dropouts
//   echo        tempo-synced tape echo (1/8, dotted 1/8, triplets, 1/4) with dirty, warbly repeats
//   phased      slow stereo flanger or phaser over the whole kit
//   closet      a tiny room squashed hard and blended in under the kit
//   room        a room with character: tiled bathroom, plate, spring or cardboard box
//
// A flavour is an optional insert (replaces the dry signal, crossfaded) plus any
// number of sends (added on top). Switching off brings the dry sound straight
// back and lets echo and room tails ring out.

const FADE = 0.03; // seconds, time constant of the on/off crossfade

/**
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} input   the drum mix
 * @param {AudioNode} output
 * @param {() => number} [rnd]
 */
export function createCoolRack(ctx, input, output, rnd = Math.random) {
  const between = (a, b) => a + rnd() * (b - a);
  const chance = (p) => rnd() < p;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

  const dry = ctx.createGain();
  input.connect(dry).connect(output);

  let bpm = 110;
  let mounted = null;
  let lastName = null;

  // --- building blocks ---------------------------------------------------------------

  const gain = (v = 1) => {
    const g = ctx.createGain();
    g.gain.value = v;
    return g;
  };

  function filter(type, freq, q = 0.707, db = 0) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.gain.value = db;
    return f;
  }

  /**
   * Tape-style saturation, slightly asymmetric for even harmonics.
   * unity: slope 1 at zero (safe inside feedback loops); otherwise full scale stays full scale.
   */
  function saturator(drive, { asym = 0.08, unity = false } = {}) {
    const n = 2048;
    const curve = new Float32Array(n);
    const offset = Math.tanh(drive * asym);
    const norm = unity ? drive : Math.tanh(drive * (1 + asym)) - offset;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = (Math.tanh(drive * (x + asym)) - offset) / norm;
    }
    const s = ctx.createWaveShaper();
    s.curve = curve;
    s.oversample = '2x';
    return s;
  }

  let noiseBuf = null;
  function noiseSource() {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(2, ctx.sampleRate * 2, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = noiseBuf.getChannelData(ch);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    return src;
  }

  /** Sine LFO driving one or more AudioParams by ±depth. Returns the oscillator to stop. */
  function lfo(rate, depth, params, phaseFlip = []) {
    const osc = ctx.createOscillator();
    osc.frequency.value = rate;
    params.forEach((param, i) => {
      const g = gain(phaseFlip[i] ? -depth : depth);
      osc.connect(g).connect(param);
    });
    osc.start();
    return osc;
  }

  /** Stereo width: 0 = mono, 1 = unchanged, above 1 = wider. */
  function width(w) {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const a = (1 + w) / 2;
    const b = (1 - w) / 2;
    split.connect(gain(a)).connect(merge, 0, 0);
    split.connect(gain(b), 1).connect(merge, 0, 0);
    split.connect(gain(b), 0).connect(merge, 0, 1);
    split.connect(gain(a), 1).connect(merge, 0, 1);
    return { in: split, out: merge };
  }

  /** Mono sum, for sends into effects that should not care about panning. */
  function monoSum() {
    const g = ctx.createGain();
    g.channelCount = 1;
    g.channelCountMode = 'explicit';
    g.channelInterpretation = 'speakers';
    return g;
  }

  // --- impulse responses --------------------------------------------------------------

  function impulse(seconds, fill) {
    const sr = ctx.sampleRate;
    const len = Math.max(1, Math.floor(seconds * sr));
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      fill(d, sr, ch);
      let energy = 0;
      for (let i = 0; i < len; i++) energy += d[i] * d[i];
      const norm = 1 / Math.sqrt(energy || 1);
      for (let i = 0; i < len; i++) d[i] *= norm;
    }
    return buf;
  }

  /** Decaying noise, smoothed by a one-pole lowpass (bright = 1 means none). */
  function noiseTail(d, sr, rt60, bright, start = 0) {
    let lp = 0;
    for (let i = Math.floor(start * sr); i < d.length; i++) {
      lp += (Math.random() * 2 - 1 - lp) * bright;
      d[i] += lp * Math.exp((-6.9 * i) / sr / rt60);
    }
  }

  const IRS = {
    small(rt60) {
      return impulse(rt60 * 1.4, (d, sr) => {
        noiseTail(d, sr, rt60, 0.55, 0.002);
        for (let k = 0; k < 10; k++) {
          const t = between(0.0015, 0.02);
          d[Math.floor(t * sr)] += (chance(0.5) ? 1 : -1) * between(0.3, 0.8) * Math.exp(-t / rt60);
        }
      });
    },
    bathroom(rt60) {
      // Hard parallel walls: a flutter echo on top of a bright tail
      const gap = between(0.004, 0.007);
      return impulse(rt60 * 1.3, (d, sr, ch) => {
        noiseTail(d, sr, rt60, 0.8, 0.003);
        for (let t = gap * (1 + ch * 0.07); t < rt60; t += gap) {
          d[Math.floor(t * sr)] += 4 * Math.exp((-6.9 * t) / (rt60 * 0.8)) * (Math.floor(t / gap) % 2 ? -1 : 1);
        }
      });
    },
    plate(rt60) {
      return impulse(rt60 * 1.2, (d, sr) => noiseTail(d, sr, rt60, 0.9));
    },
    spring(rt60) {
      // A dispersive "boing": a falling chirp that comes back every round trip
      const trip = between(0.028, 0.045);
      return impulse(rt60 * 1.2, (d, sr) => {
        noiseTail(d, sr, rt60, 0.35);
        for (let k = 0; k * trip < rt60; k++) {
          const t0 = k * trip;
          const amp = 3 * Math.exp((-6.9 * t0) / rt60);
          let phase = 0;
          for (let i = 0; i < trip * sr; i++) {
            const t = i / sr;
            const f = 3200 * Math.exp((-t / trip) * 2.3) + 250;
            phase += (2 * Math.PI * f) / sr;
            const idx = Math.floor(t0 * sr) + i;
            if (idx < d.length) d[idx] += amp * Math.sin(phase) * Math.exp(-t / (trip * 0.6));
          }
        }
      });
    },
    cardboard(rt60) {
      return impulse(rt60 * 2, (d, sr) => noiseTail(d, sr, rt60, 0.25));
    },
  };

  // --- components: { in, out, stop(), tail, setBpm? } --------------------------------

  function component(inNode, outNode, extra = {}) {
    return { in: inNode, out: outNode, stop() {}, tail: 0.2, ...extra };
  }

  /** Light tape: a gentle spice for characters that leave the dry signal alone. */
  function lightTape() {
    const inp = gain(1);
    const drive = between(1.4, 2.4);
    const sat = saturator(drive);
    const top = filter('highshelf', 7000, 0.7, between(-6, -2));
    const out = gain(0.58 * 10 ** ((-1.5 * (drive - 1.9)) / 20)); // level-matched across drive
    inp.connect(sat).connect(top).connect(out);
    return component(inp, out, { label: 'tape' });
  }

  function cassette() {
    const p = {
      drive: between(2.5, 5),
      lowcut: between(70, 140),
      hicut: between(4200, 7500),
      wow: between(0.0006, 0.0018),
      flutter: between(0.00006, 0.0002),
      hiss: between(0.0015, 0.005),
      dropouts: chance(0.75) ? between(0.08, 0.35) : 0, // per second
      width: between(0.25, 0.7),
    };
    const inp = gain(1);
    const hp = filter('highpass', p.lowcut, 0.8);
    const sat = saturator(p.drive);
    const lp = filter('lowpass', p.hicut, 0.9);
    const mid = filter('peaking', between(900, 1600), 0.9, between(1, 4));
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.12;
    const wobble = ctx.createDelay(0.05);
    wobble.delayTime.value = 0.008;
    const drop = gain(1);
    const narrow = width(p.width);
    // More drive is denser and louder: about 1.7 dB per step, measured against the dry kit
    const out = gain(0.34 * 10 ** ((-1.7 * (p.drive - 3.3)) / 20)); // matched on snare and hats, not the kick
    inp.connect(hp).connect(sat).connect(lp).connect(mid).connect(comp).connect(wobble).connect(drop).connect(narrow.in);
    narrow.out.connect(out);

    const oscs = [
      lfo(between(0.4, 1.1), p.wow, [wobble.delayTime]),
      lfo(between(5.5, 9), p.flutter, [wobble.delayTime]),
    ];
    const hiss = noiseSource();
    hiss.connect(filter('highpass', 2500)).connect(filter('lowpass', 9000)).connect(gain(p.hiss)).connect(out);
    hiss.start();

    // Dropouts: the tape loses contact with the head for a moment
    let timer = null;
    if (p.dropouts > 0) {
      const tick = 0.12;
      timer = setInterval(() => {
        if (!chance(p.dropouts * tick)) return;
        const t = ctx.currentTime + 0.05;
        const len = between(0.04, 0.18);
        drop.gain.setTargetAtTime(between(0.05, 0.4), t, 0.012);
        drop.gain.setTargetAtTime(1, t + len, 0.03);
      }, tick * 1000);
    }

    return component(inp, out, {
      label: `cassette drive ${p.drive.toFixed(1)}, ${Math.round(p.lowcut)}-${Math.round(p.hicut)} Hz, dropouts ${p.dropouts.toFixed(2)}/s`,
      stop() {
        clearInterval(timer);
        for (const o of oscs) o.stop();
        hiss.stop();
      },
    });
  }

  const DIVISIONS = [['1/8', 0.5], ['dotted 1/8', 0.75], ['1/8 triplet', 1 / 3], ['1/4', 1], ['1/4 triplet', 2 / 3]];

  function tapeEcho({ light = false } = {}) {
    const [divName, beats] = pick(DIVISIONS);
    const p = {
      feedback: light ? between(0.15, 0.3) : between(0.3, 0.55),
      send: light ? between(0.12, 0.2) : between(0.28, 0.45),
      tone: between(2200, 4500),
      pingpong: chance(0.5),
      warble: between(0.0004, 0.0018),
    };
    const time = () => Math.min(2.5, (beats * 60) / bpm);
    const inp = monoSum();
    const hp = filter('highpass', between(250, 450), 0.7); // keep the kick out of the repeats
    const out = gain(p.send);
    inp.connect(hp);

    const makeTap = () => {
      const d = ctx.createDelay(3);
      d.delayTime.value = time();
      const lp = filter('lowpass', p.tone, 0.7);
      const sat = saturator(1.6, { unity: true });
      const fb = gain(p.feedback);
      d.connect(lp).connect(sat).connect(fb);
      return { d, tail: fb, wet: sat };
    };
    const a = makeTap();
    hp.connect(a.d);
    let taps = [a];
    if (p.pingpong) {
      const b = makeTap();
      a.tail.connect(b.d);
      b.tail.connect(a.d);
      const merge = ctx.createChannelMerger(2);
      a.wet.connect(merge, 0, 0);
      b.wet.connect(merge, 0, 1);
      merge.connect(out);
      taps = [a, b];
    } else {
      a.tail.connect(a.d);
      a.wet.connect(out);
    }
    const warble = lfo(between(0.3, 0.8), p.warble, taps.map((t) => t.d.delayTime));
    const repeats = Math.log(0.001) / Math.log(p.feedback);

    return component(inp, out, {
      label: `echo ${divName}${p.pingpong ? ' ping-pong' : ''}, feedback ${p.feedback.toFixed(2)}`,
      tail: Math.min(12, repeats * time() + 0.5),
      setBpm() {
        // Tape-style: the repeats glide to the new time
        for (const t of taps) t.d.delayTime.setTargetAtTime(time(), ctx.currentTime, 0.12);
      },
      stop() { warble.stop(); },
    });
  }

  function phased() {
    const flanger = chance(0.6);
    const rate = between(0.05, 0.22);
    const inp = gain(1);
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const out = gain(0.98);
    inp.connect(split);
    merge.connect(out);
    const params = [];

    for (let ch = 0; ch < 2; ch++) {
      const x = gain(1);
      split.connect(x, ch);
      const sum = gain(1);
      x.connect(gain(0.7)).connect(sum);
      if (flanger) {
        // Cycles need at least one render quantum of delay, so the sweep stays above ~3 ms
        const d = ctx.createDelay(0.05);
        d.delayTime.value = 0.005;
        const fb = gain(between(0.25, 0.6));
        x.connect(d);
        d.connect(fb).connect(d);
        d.connect(gain(0.7)).connect(sum);
        params.push(d.delayTime);
      } else {
        let node = x;
        for (let i = 0; i < 6; i++) {
          const ap = filter('allpass', 700, between(0.5, 1));
          node.connect(ap);
          node = ap;
          params.push(ap.frequency);
        }
        node.connect(gain(0.7)).connect(sum);
      }
      sum.connect(merge, 0, ch);
    }
    // Left and right sweep in opposite directions
    const half = params.length / 2;
    const depth = flanger ? between(0.0012, 0.0019) : between(350, 550);
    const osc = lfo(rate, depth, params, params.map((_, i) => i >= half));

    return component(inp, out, {
      label: `${flanger ? 'flanger' : 'phaser'}, ${(1 / rate).toFixed(1)} s sweep`,
      stop() { osc.stop(); },
    });
  }

  function closet() {
    const rt60 = between(0.18, 0.4);
    const inp = gain(1);
    const conv = ctx.createConvolver();
    conv.normalize = false; // the impulses are already energy-normalized
    conv.buffer = IRS.small(rt60);
    const comp = ctx.createDynamicsCompressor();
    const threshold = between(-42, -30);
    comp.threshold.value = threshold;
    comp.knee.value = 0;
    comp.ratio.value = 20;
    comp.attack.value = 0.002;
    comp.release.value = between(0.05, 0.16);
    // A lower threshold squashes the room further down; make most of that back up
    const out = gain(between(0.5, 0.8) * 10 ** ((-0.8 * (threshold + 36)) / 20));
    const narrow = width(between(0, 0.4));
    inp.connect(filter('highpass', 110)).connect(conv).connect(comp)
      .connect(saturator(between(1.5, 3))).connect(filter('lowpass', between(5000, 9000)))
      .connect(narrow.in);
    narrow.out.connect(gain(0.42)).connect(out);
    return component(inp, out, { label: `closet ${rt60.toFixed(2)} s`, tail: rt60 * 1.5 + 0.3, trim: -1.3 });
  }

  const ROOM_KINDS = {
    // trim: dB on the dry kit while the room is on, so the total stays level
    bathroom: { rt60: [0.8, 1.3], hp: 150, lp: 11000, level: [0.5, 0.8], trim: -2.4 },
    plate: { rt60: [1.4, 2.4], hp: 300, lp: 8000, level: [0.3, 0.5], trim: -1 },
    spring: { rt60: [1.4, 2.2], hp: 250, lp: 4500, level: [0.17, 0.28], trim: -0.2 },
    cardboard: { rt60: [0.08, 0.16], hp: 80, lp: 3500, level: [0.18, 0.27], trim: -4.5 },
  };

  function characterRoom() {
    const kind = pick(Object.keys(ROOM_KINDS));
    const k = ROOM_KINDS[kind];
    const rt60 = between(...k.rt60);
    const inp = gain(1);
    const pre = ctx.createDelay(0.1);
    pre.delayTime.value = between(0, 0.025);
    const conv = ctx.createConvolver();
    conv.normalize = false; // the impulses are already energy-normalized
    conv.buffer = IRS[kind](rt60);
    const out = gain(between(...k.level));
    let chain = inp.connect(filter('highpass', k.hp)).connect(pre).connect(conv).connect(filter('lowpass', k.lp));
    if (kind === 'cardboard') chain = chain.connect(filter('peaking', between(350, 650), 2, 8));
    chain.connect(out);
    return component(inp, out, { label: `${kind} ${rt60.toFixed(2)} s`, tail: rt60 * 1.4 + 0.3, trim: k.trim });
  }

  // --- characters: { insert?, sends[] } ------------------------------------------------

  const CHARACTERS = {
    cassette: () => ({ insert: cassette(), sends: chance(0.3) ? [tapeEcho({ light: true })] : [] }),
    echo: () => ({ insert: chance(0.4) ? lightTape() : null, sends: [tapeEcho()] }),
    phased: () => ({ insert: phased(), sends: chance(0.3) ? [tapeEcho({ light: true })] : [] }),
    closet: () => ({ insert: chance(0.35) ? lightTape() : null, sends: [closet()] }),
    room: () => ({ insert: chance(0.35) ? lightTape() : null, sends: [characterRoom()] }),
  };

  // --- switching -------------------------------------------------------------------------

  function mount(name, flavour) {
    const now = ctx.currentTime;
    const m = { name, flavour, level: null, feeds: [] };
    // Sends that add a lot of level turn the kit itself down a little (trim, dB)
    const trimDb = flavour.sends.reduce((sum, s) => sum + (s.trim ?? 0), 0);
    const trim = 10 ** (trimDb / 20);
    let post = input;
    if (flavour.insert) {
      input.connect(flavour.insert.in);
      m.level = gain(0);
      flavour.insert.out.connect(m.level).connect(output);
      m.level.gain.setTargetAtTime(trim, now, FADE);
      dry.gain.setTargetAtTime(0, now, FADE);
      post = flavour.insert.out;
    } else {
      dry.gain.setTargetAtTime(trim, now, FADE);
    }
    m.post = post;
    for (const send of flavour.sends) {
      const feed = gain(0);
      post.connect(feed).connect(send.in);
      send.out.connect(output);
      feed.gain.setTargetAtTime(1, now, FADE);
      m.feeds.push(feed);
    }
    return m;
  }

  function unmount(m) {
    const now = ctx.currentTime;
    const { insert, sends } = m.flavour;
    dry.gain.setTargetAtTime(1, now, FADE);
    m.level?.gain.setTargetAtTime(0, now, FADE);
    for (const feed of m.feeds) feed.gain.setTargetAtTime(0, now, FADE);
    // Let echoes and rooms ring out, then take everything down
    const tail = Math.max(FADE * 8, ...sends.map((s) => s.tail));
    setTimeout(() => {
      // Sends first: they hang off the insert's output
      for (const [i, send] of sends.entries()) {
        m.post.disconnect(m.feeds[i]);
        send.out.disconnect();
        send.stop();
      }
      if (insert) {
        input.disconnect(insert.in);
        insert.out.disconnect();
        insert.stop();
      }
      m.level?.disconnect();
    }, (tail + 0.3) * 1000);
  }

  return {
    /** Switch on with a freshly rolled flavour. Returns a description of it. */
    enable(name) {
      if (mounted) unmount(mounted);
      const names = Object.keys(CHARACTERS).filter((n) => n !== lastName);
      name ??= pick(names);
      lastName = name;
      const flavour = CHARACTERS[name]();
      mounted = mount(name, flavour);
      for (const c of [flavour.insert, ...flavour.sends]) c?.setBpm?.();
      return [name, flavour.insert?.label, ...flavour.sends.map((s) => s.label)].filter(Boolean).join(' · ');
    },
    disable() {
      if (mounted) unmount(mounted);
      mounted = null;
    },
    setBpm(value) {
      bpm = value;
      if (!mounted) return;
      const { insert, sends } = mounted.flavour;
      for (const c of [insert, ...sends]) c?.setBpm?.();
    },
    get on() { return !!mounted; },
  };
}
