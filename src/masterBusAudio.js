export const MASTER_PRESETS = {
  OFF:   { bypass: true,  threshold: 0,   knee: 0,  ratio: 1,  attack: 0.01,  release: 0.12, makeup: 0   },
  GLUE:  { bypass: false, threshold: -14, knee: 12, ratio: 4,  attack: 0.012, release: 0.14, makeup: 2   },
  PUNCH: { bypass: false, threshold: -18, knee: 6,  ratio: 6,  attack: 0.02,  release: 0.10, makeup: 3.5 },
  LIMIT: { bypass: false, threshold: -3,  knee: 0,  ratio: 20, attack: 0.001, release: 0.06, makeup: 0   },
};

const dbToGain = (db) => Math.pow(10, db / 20);
const gainToDb = (lin) => 20 * Math.log10(Math.max(lin, 1e-5));

function createMasterBusAudio() {
  const state = {
    ...MASTER_PRESETS.GLUE,
    activePreset: 'GLUE',
    limiterOn: true,
    volume: 0.8,
  };

  let ctx = null;
  let input = null;
  let dryGain = null;
  let wetGain = null;
  let compressor = null;
  let makeupGain = null;
  let masterVolume = null;
  let safetyLimiter = null;
  let analyserL = null;
  let analyserR = null;
  let bufL = null;
  let bufR = null;
  const recordingTaps = new Set();

  function applyParams() {
    if (!ctx) return;
    const now = ctx.currentTime;
    const tc = 0.015;

    compressor.threshold.setTargetAtTime(state.threshold, now, tc);
    compressor.knee.setTargetAtTime(state.knee, now, tc);
    compressor.ratio.setTargetAtTime(state.ratio, now, tc);
    compressor.attack.setTargetAtTime(state.attack, now, tc);
    compressor.release.setTargetAtTime(state.release, now, tc);
    makeupGain.gain.setTargetAtTime(dbToGain(state.makeup), now, tc);

    dryGain.gain.setTargetAtTime(state.bypass ? 1 : 0, now, 0.006);
    wetGain.gain.setTargetAtTime(state.bypass ? 0 : 1, now, 0.006);

    masterVolume.gain.setTargetAtTime(state.volume, now, tc);

    safetyLimiter.threshold.setTargetAtTime(state.limiterOn ? -1 : 0, now, tc);
    safetyLimiter.knee.setTargetAtTime(0, now, tc);
    safetyLimiter.ratio.setTargetAtTime(state.limiterOn ? 20 : 1, now, tc);
    safetyLimiter.attack.setTargetAtTime(0.001, now, tc);
    safetyLimiter.release.setTargetAtTime(0.06, now, tc);
  }

  function attach(audioCtx) {
    if (!audioCtx) return null;
    if (ctx === audioCtx && input) return input;

    Array.from(recordingTaps).forEach((tap) => tap.disconnect());
    [input, dryGain, wetGain, compressor, makeupGain, masterVolume, safetyLimiter, analyserL, analyserR]
      .forEach((node) => {
        try {
          node?.disconnect();
        } catch {}
      });

    ctx = audioCtx;

    input = ctx.createGain();
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    input.channelInterpretation = 'speakers';

    dryGain = ctx.createGain();
    wetGain = ctx.createGain();
    compressor = ctx.createDynamicsCompressor();
    makeupGain = ctx.createGain();

    masterVolume = ctx.createGain();
    masterVolume.channelCount = 2;
    masterVolume.channelCountMode = 'explicit';
    masterVolume.channelInterpretation = 'speakers';

    safetyLimiter = ctx.createDynamicsCompressor();
    const splitter = ctx.createChannelSplitter(2);
    analyserL = ctx.createAnalyser();
    analyserR = ctx.createAnalyser();
    analyserL.fftSize = 1024;
    analyserR.fftSize = 1024;
    bufL = new Float32Array(analyserL.fftSize);
    bufR = new Float32Array(analyserR.fftSize);

    input.connect(dryGain);
    dryGain.connect(masterVolume);

    input.connect(compressor);
    compressor.connect(makeupGain);
    makeupGain.connect(wetGain);
    wetGain.connect(masterVolume);

    masterVolume.connect(safetyLimiter);
    safetyLimiter.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);
    safetyLimiter.connect(ctx.destination);

    applyParams();
    return input;
  }

  function createRecordingStream() {
    if (!ctx || !safetyLimiter) {
      throw new Error('Le Master Bus doit être initialisé avant de commencer un enregistrement.');
    }

    const destination = ctx.createMediaStreamDestination();
    safetyLimiter.connect(destination);
    const tap = {
      stream: destination.stream,
      disconnect() {
        if (!recordingTaps.delete(tap)) return;
        try {
          safetyLimiter?.disconnect(destination);
        } catch {
          // Le nœud peut déjà avoir été détaché.
        }
        destination.stream.getTracks().forEach((track) => track.stop());
      },
    };
    recordingTaps.add(tap);
    return tap;
  }

  function detach() {
    Array.from(recordingTaps).forEach((tap) => tap.disconnect());
    [input, dryGain, wetGain, compressor, makeupGain, masterVolume, safetyLimiter, analyserL, analyserR]
      .forEach((node) => {
        try {
          node?.disconnect();
        } catch {}
      });
    ctx = null;
    input = null;
    analyserL = null;
    analyserR = null;
  }

  function measure(analyser, buf) {
    analyser.getFloatTimeDomainData(buf);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < buf.length; i++) {
      const s = Math.abs(buf[i]);
      if (s > peak) peak = s;
      sumSq += s * s;
    }
    return {
      peakDb: gainToDb(peak),
      rmsDb: gainToDb(Math.sqrt(sumSq / buf.length)),
    };
  }

  return {
    attach,
    detach,
    createRecordingStream,
    get input() {
      return input;
    },
    getState() {
      return { ...state };
    },
    update(patch) {
      Object.assign(state, patch);
      applyParams();
      return { ...state };
    },
    setPreset(name) {
      const preset = MASTER_PRESETS[name];
      if (!preset) return { ...state };
      Object.assign(state, preset, { activePreset: name });
      applyParams();
      return { ...state };
    },
    readMeters() {
      if (!analyserL || !analyserR) return null;
      const mL = measure(analyserL, bufL);
      const mR = measure(analyserR, bufR);
      const rawGr =
        (state.bypass ? 0 : Math.min(0, compressor.reduction || 0)) +
        (state.limiterOn ? Math.min(0, safetyLimiter.reduction || 0) : 0);
      return { mL, mR, rawGr };
    },
  };
}

export const masterBus = createMasterBusAudio();