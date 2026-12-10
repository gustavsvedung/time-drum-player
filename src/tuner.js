// Tuning panel for the acoustic kit: live sliders over acoustic-mix.json.
// Local development only: main.js loads it on localhost when T is pressed,
// and Save goes through serve.py, which writes src/acoustic-mix.json.

const CSS = `
.tuner {
  position: fixed; top: 12px; right: 12px; bottom: 12px; z-index: 10;
  width: min(330px, calc(100vw - 24px));
  display: flex; flex-direction: column;
  background: var(--panel); color: var(--ink);
  border-radius: 16px;
  box-shadow: 0 0 0 1px var(--line), 0 30px 60px -30px rgba(40, 36, 24, 0.45);
  font-size: 12px; user-select: none; -webkit-user-select: none;
}
.tuner[hidden] { display: none; }
.tuner header, .tuner footer {
  display: flex; align-items: center; gap: 8px; padding: 14px 16px;
}
.tuner header { justify-content: space-between; border-bottom: 1px solid var(--line); }
.tuner header b { font-size: 13px; letter-spacing: -0.01em; }
.tuner .scroll { overflow-y: auto; padding: 4px 16px 12px; flex: 1; }
.tuner h3 {
  margin: 16px 0 6px; font-size: 10px; font-weight: 600; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--mute);
}
.tuner .row { display: grid; grid-template-columns: 74px 1fr 58px; align-items: center; gap: 8px; }
.tuner .row span { color: var(--mute); white-space: nowrap; }
.tuner .row output { text-align: right; font-variant-numeric: tabular-nums; }
.tuner .row.baked span::after { content: " ·"; color: var(--accent); }
.tuner input[type="range"] { height: 22px; --thumb: 12px; }
.tuner input[type="range"]::-webkit-slider-thumb { box-shadow: 0 0 0 3px var(--panel); }
.tuner select, .tuner button {
  font: inherit; color: var(--ink); background: none;
  border: 1px solid var(--line); border-radius: 8px; padding: 5px 9px; cursor: pointer;
}
.tuner select { flex: 1; }
.tuner button:disabled { opacity: 0.4; cursor: default; }
.tuner button.primary { background: var(--ink); color: var(--panel); border-color: var(--ink); }
.tuner .pick { display: flex; gap: 6px; margin-bottom: 6px; }
.tuner .note { color: var(--mute); font-size: 11px; line-height: 1.4; margin: 8px 0 0; }
.tuner footer { border-top: 1px solid var(--line); }
.tuner footer .status { flex: 1; color: var(--mute); font-size: 11px; }
.tuner footer .status.dirty { color: var(--accent); }
.tuner .close { border: none; font-size: 16px; line-height: 1; padding: 2px 6px; color: var(--mute); }
`;

const round = (v, step) => {
  const decimals = (String(step).split('.')[1] ?? '').length;
  return Number(Number(v).toFixed(decimals));
};
const db = (gain) => (gain > 0 ? `${(20 * Math.log10(gain)).toFixed(1)} dB` : '−∞');
const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} k` : `${Math.round(v)}`);
const sec = (v) => `${v.toFixed(2)} s`;
const num = (v) => v.toFixed(2);
const signedDb = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;

// Kit-wide controls: [label, section, key, min, max, step, format, baked]
const KIT = [
  ['Mics, all drums', [
    ['close', 'mics', 'close', 0, 2, 0.01, db, true],
    ['overheads', 'mics', 'oh', 0, 2, 0.01, db, true],
  ]],
  ['Room', [
    ['amount', 'room', 'level', 0, 2, 0.01, num],
    ['size', 'room', 'size', 0.15, 1.5, 0.01, sec],
    ['tone', 'room', 'tone', 1000, 12000, 50, hz],
  ]],
  ['Bus', [
    ['input', 'bus', 'input', 0.1, 1, 0.01, db],
    ['warmth', 'bus', 'warmth', -6, 9, 0.5, signedDb],
    ['box', 'bus', 'box', -9, 6, 0.5, signedDb],
    ['top', 'bus', 'top', -15, 6, 0.5, signedDb],
    ['tape drive', 'bus', 'drive', 0.1, 5, 0.05, num],
    ['comp thresh', 'bus', 'threshold', -40, 0, 1, (v) => `${v} dB`],
    ['comp ratio', 'bus', 'ratio', 1, 12, 0.1, (v) => `${v.toFixed(1)}:1`],
    ['output', 'bus', 'output', 0.3, 3, 0.01, db],
  ]],
];

const LOWPASS_OFF = 20000;
const SUSTAIN_OFF = [0.25, 0, 0];

// Per-drum controls: [label, get, set, min, max, step, format, baked]
const VOICE = [
  ['level', (s) => s.level, (s, v) => { s.level = v; }, 0, 4, 0.01, db],
  ['close mic', (s) => s.close, (s, v) => { s.close = v; }, 0, 2, 0.01, num, true],
  ['overheads', (s) => s.oh, (s, v) => { s.oh = v; }, 0, 2, 0.01, num, true],
  ['room send', (s) => s.room, (s, v) => { s.room = v; }, 0, 1, 0.01, num],
  ['pan', (s) => s.pan ?? 0, (s, v) => { s.pan = v; }, -1, 1, 0.05,
    (v) => (v === 0 ? 'C' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? 'L' : 'R'}`), true],
  ['treble cut', (s) => s.lowpass ?? LOWPASS_OFF, (s, v) => {
    if (v >= LOWPASS_OFF) delete s.lowpass; else s.lowpass = v;
  }, 1000, LOWPASS_OFF, 100, (v) => (v >= LOWPASS_OFF ? 'off' : hz(v))],
  ['damp hold', (s) => s.damp?.[0] ?? 0, (s, v) => { s.damp = [v, s.damp?.[1] ?? 0.2]; }, 0.01, 5, 0.01, sec],
  ['damp decay', (s) => s.damp?.[1] ?? 0, (s, v) => { s.damp = [s.damp?.[0] ?? 0.1, v]; }, 0.01, 3, 0.01, sec],
  ['length', (s) => s.maxLen, (s, v) => { s.maxLen = v; }, 0.2, 10, 0.1, sec, true],
  ['pitch', (s) => s.rate ?? 1, (s, v) => { if (v === 1) delete s.rate; else s.rate = v; }, 0.4, 1.6, 0.01,
    (v) => `${(12 * Math.log2(v)).toFixed(1)} st`],
  ['tail from', (s) => (s.sustain ?? SUSTAIN_OFF)[0], (s, v) => setSustain(s, 0, v), 0, 2, 0.05, sec, true],
  ['tail lift', (s) => (s.sustain ?? SUSTAIN_OFF)[1], (s, v) => setSustain(s, 1, v), 0, 20, 0.5,
    (v) => `${v} dB/s`, true],
  ['tail max', (s) => (s.sustain ?? SUSTAIN_OFF)[2], (s, v) => setSustain(s, 2, v), 0, 20, 0.5,
    (v) => (v === 0 ? 'off' : `${v} dB`), true],
];

function setSustain(spec, i, v) {
  const sus = [...(spec.sustain ?? SUSTAIN_OFF)];
  sus[i] = v;
  if (sus[1] === 0 && sus[2] === 0) delete spec.sustain; // no lift at all
  else spec.sustain = sus;
}

/**
 * @param {{ acoustic: object, ctx: AudioContext }} audio
 * @param {() => string} getKit  which kit the main switch is on
 */
export function createTuner(audio, getKit) {
  const kit = audio.acoustic;
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);

  let mix = kit.getMix();
  let saved = JSON.stringify(mix);
  let voice = 'snare';
  let rebuildTimer = null;

  const root = document.createElement('aside');
  root.className = 'tuner';
  root.hidden = true;
  root.setAttribute('aria-label', 'Acoustic kit tuning');
  root.innerHTML = `
    <header><b>tune · acoustic kit</b><button class="close" type="button" aria-label="Close">×</button></header>
    <div class="scroll"></div>
    <footer>
      <span class="status"></span>
      <button type="button" data-act="revert">Revert</button>
      <button type="button" class="primary" data-act="save">Save</button>
    </footer>`;
  document.body.append(root);
  const scroll = root.querySelector('.scroll');
  const status = root.querySelector('.status');
  const saveBtn = root.querySelector('[data-act="save"]');
  const revertBtn = root.querySelector('[data-act="revert"]');

  function setStatus(text) {
    const dirty = JSON.stringify(mix) !== saved;
    status.textContent = text ?? (dirty ? 'unsaved changes' : 'saved');
    status.classList.toggle('dirty', dirty && !text);
    saveBtn.disabled = !dirty;
    revertBtn.disabled = !dirty;
  }

  function apply(baked) {
    if (!baked) {
      kit.setMix(mix);
      setStatus();
      return;
    }
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(async () => {
      setStatus('rebuilding…');
      await kit.setMix(mix);
      setStatus();
    }, 180);
  }

  function slider(label, value, min, max, step, format, onChange, baked = false) {
    const row = document.createElement('label');
    row.className = 'row' + (baked ? ' baked' : '');
    row.innerHTML = `<span>${label}</span><input type="range"><output></output>`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    Object.assign(input, { min, max, step, value });
    const show = () => {
      input.style.setProperty('--v', (input.value - min) / (max - min));
      out.textContent = format(Number(input.value));
    };
    input.addEventListener('input', () => {
      onChange(round(input.value, step));
      show();
      apply(baked);
    });
    show();
    return row;
  }

  function hit(vel) {
    audio.ctx.resume();
    kit.trigger(voice, audio.ctx.currentTime + 0.03, vel);
  }

  function render() {
    scroll.replaceChildren();
    const h = (text) => Object.assign(document.createElement('h3'), { textContent: text });

    for (const [title, controls] of KIT) {
      scroll.append(h(title));
      for (const [label, section, key, min, max, step, format, baked] of controls) {
        scroll.append(slider(label, mix[section][key], min, max, step, format, (v) => { mix[section][key] = v; }, baked));
      }
    }

    scroll.append(h('Drum'));
    const pick = document.createElement('div');
    pick.className = 'pick';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Drum');
    for (const name of Object.keys(mix.voices)) select.add(new Option(name, name, false, name === voice));
    select.addEventListener('change', () => { voice = select.value; render(); });
    const soft = Object.assign(document.createElement('button'), { type: 'button', textContent: 'soft' });
    const hard = Object.assign(document.createElement('button'), { type: 'button', textContent: 'hard' });
    soft.addEventListener('click', () => hit(0.4));
    hard.addEventListener('click', () => hit(0.95));
    pick.append(select, soft, hard);
    scroll.append(pick);

    const spec = mix.voices[voice];
    for (const [label, get, set, min, max, step, format, baked] of VOICE) {
      scroll.append(slider(label, get(spec), min, max, step, format, (v) => set(spec, v), baked));
    }

    const samples = document.createElement('label');
    samples.className = 'row baked';
    samples.innerHTML = '<span>recording</span>';
    const sampleSelect = document.createElement('select');
    for (const set of kit.sampleSets()) {
      sampleSelect.add(new Option(set, set, false, set === (spec.samples ?? voice)));
    }
    sampleSelect.addEventListener('change', () => {
      if (sampleSelect.value === voice) delete spec.samples;
      else spec.samples = sampleSelect.value;
      apply(true);
    });
    samples.append(sampleSelect);
    scroll.append(samples);

    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'Settings marked · rebuild the drum\'s sound, which takes a moment. '
      + (getKit() === 'acoustic' ? '' : 'The main switch is on electronic: switch to acoustic to hear the groove change.');
    scroll.append(note);
    setStatus();
  }

  saveBtn.addEventListener('click', async () => {
    setStatus('saving…');
    try {
      const res = await fetch('/api/mix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mix),
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      saved = JSON.stringify(mix);
      setStatus();
    } catch (err) {
      setStatus(`not saved: ${err.message}`);
    }
  });

  revertBtn.addEventListener('click', async () => {
    mix = JSON.parse(saved);
    setStatus('rebuilding…');
    render();
    await kit.setMix(mix);
    setStatus();
  });

  root.querySelector('.close').addEventListener('click', () => { root.hidden = true; });

  return {
    toggle() {
      root.hidden = !root.hidden;
      if (!root.hidden) render();
    },
    close() { root.hidden = true; },
  };
}
