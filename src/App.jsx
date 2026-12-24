import { useState, useEffect, useRef } from 'react';
import Pad from './components/Pad.jsx';
import './App.css';
import MasterBus from './MasterBus';
import { masterBus } from './masterBusAudio';
import { deleteRecording, loadRecordings, saveRecording } from './recordingStorage';

const PAD_DEFAULTS = {
  volume: 1,
  semiTune: 0,              // -24 à +24 ST
  fineTune: 0,              // -90 à +90 cents
  warpMode: 'TIME_STRETCH', // 'TIME_STRETCH' | 'PITCH'
  warpSync: 'OFF',          // 'OFF' | 'PCT' | 'SEQ'
  warpPercent: 100,         // 50 à 200 %
  warpBeats: 4,             // longueur en temps pour Warp = SEQ
  trimStart: 0,
  trimEnd: 1,
  playMode: 'ONE_SHOT',     // 'ONE_SHOT' | 'NOTE_ON'
  polyMode: 'MONO',         // 'MONO' | 'POLY'
  channelMode: 'STEREO',    // 'STEREO' | 'MONO'
  pan: 0,                   // -50 (50L) à +50 (50R)
  muteGroup: 'OFF',         // 'OFF' | '1' .. '16'
  offsetPercent: 0,         // 0 à 100 % (retard de déclenchement)
  filterType: 'OFF',        // 'OFF' | 'CLASSIC' | 'LPF2' | 'LPF4' | 'HPF2' | 'HPF4' | 'BPF2' | 'BPF4'
  filterCutoff: 127,        // 0 à 127
  filterReso: 0,            // 0 à 127
};

const createPad = (id, nom, touche, fichierAudio, overrides = {}) => ({
  id,
  nom,
  touche,
  fichierAudio,
  ...PAD_DEFAULTS,
  ...overrides,
});

const initialPads = [
  createPad('pad1', 'Kick', 'a', '/sons/mon-kick-lourd.wav'),
  createPad('pad2', 'Snare', 'z', '/sons/caisse-claire-sec.wav'),
  createPad('pad3', 'Hi-hat', 'e', '/sons/hi-hat.wav'),
  createPad('pad4', 'Open Hat', 'r', '/sons/open-hat.wav'),
  createPad('pad5', 'Perc', 'q', '/sons/perc.wav'),
  createPad('pad6', 'Bass 808', 's', '/sons/808.wav'),
  createPad('pad7', 'FX', 'd', '/sons/fx.wav'),
  createPad('pad8', 'Sample', 'f', '/sons/melody.wav', { muteGroup: '1' }),
  createPad('pad9', 'Pad 9', 'g', ''),
  createPad('pad10', 'Pad 10', 'h', ''),
  createPad('pad11', 'Pad 11', 'j', ''),
  createPad('pad12', 'Pad 12', 'k', ''),
  createPad('pad13', 'Pad 13', 'w', ''),
  createPad('pad14', 'Pad 14', 'x', ''),
  createPad('pad15', 'Pad 15', 'c', ''),
  createPad('pad16', 'Pad 16', 'v', ''),
];

const MAX_HISTORY = 50;
const MAX_STRETCH_CACHE = 24;
const MAX_OFFSET_SEC = 0.25;
const LIVE_SMOOTH_TIME = 0.008;
const UNDO_COALESCE_MS = 700;

const MUTE_GROUPS = ['OFF', ...Array.from({ length: 16 }, (_, i) => String(i + 1))];

const FILTER_TYPES = [
  { id: 'OFF', label: 'OFF' },
  { id: 'CLASSIC', label: 'CLASSIC' },
  { id: 'LPF2', label: 'LPF2' },
  { id: 'LPF4', label: 'LPF4' },
  { id: 'HPF2', label: 'HPF2' },
  { id: 'HPF4', label: 'HPF4' },
  { id: 'BPF2', label: 'BPF2' },
  { id: 'BPF4', label: 'BPF4' },
];

const TC_DIVISIONS = {
  '1/8': { label: '1/8', stepsPerBeat: 2, supportsSwing: true },
  '1/16': { label: '1/16', stepsPerBeat: 4, supportsSwing: true },
  '1/16T': { label: '1/16T', stepsPerBeat: 6, supportsSwing: false },
};

const CLASSIC_DRIVE_CURVE = (() => {
  const n = 256;
  const curve = new Float32Array(n);
  const k = 1.65;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  return curve;
})();

function cutoffToHz(cutoff) {
  return 20 * Math.pow(1000, Math.max(0, Math.min(127, cutoff)) / 127);
}

function formatHz(hz) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`;
}

function formatPan(pan) {
  if (pan === 0) return 'C';
  return pan < 0 ? `${Math.abs(pan)}L` : `${pan}R`;
}

function getWarpSignature(pad) {
  return `${pad.warpMode}|${pad.warpSync}|${pad.warpPercent}|${pad.warpBeats}`;
}

function computeStretchFactor(pad, buffer, bpm) {
  if (!pad || pad.warpSync === 'OFF') return 1;
  if (pad.warpSync === 'SEQ') {
    if (!buffer || buffer.duration <= 0) return 1;
    const trimDur = Math.max(0.01, ((pad.trimEnd ?? 1) - (pad.trimStart ?? 0)) * buffer.duration);
    const targetDur = (pad.warpBeats ?? 4) * (60 / bpm);
    return Math.max(0.5, Math.min(2.0, targetDur / trimDur));
  }
  return Math.max(0.5, Math.min(2.0, (pad.warpPercent ?? 100) / 100));
}

function getPadPitchInfo(pad, buffer, bpm) {
  if (!pad) {
    return {
      rate: 1,
      percent: 100,
      semiRounded: 0,
      centsRounded: 0,
      totalSemitones: 0,
      isWarpLocked: false,
      label: '0 ST · 100%',
      shortTag: '',
    };
  }

  const stretch = computeStretchFactor(pad, buffer, bpm);
  const isWarpPitchActive = pad.warpMode === 'PITCH' && pad.warpSync !== 'OFF';

  let rate;
  let semiRounded;
  let centsRounded;
  let totalSemitones;

  if (isWarpPitchActive) {
    rate = 1 / stretch;
    totalSemitones = 12 * Math.log2(rate);
    semiRounded = Math.round(totalSemitones);
    centsRounded = Math.round((totalSemitones - semiRounded) * 100);
  } else {
    semiRounded = pad.semiTune ?? 0;
    centsRounded = pad.fineTune ?? 0;
    totalSemitones = semiRounded + centsRounded / 100;
    rate = Math.pow(2, totalSemitones / 12);
  }

  const percent = Math.round(rate * 100);
  const semiStr = semiRounded > 0 ? `+${semiRounded}` : `${semiRounded}`;
  const ctStr =
    centsRounded !== 0 ? ` ${centsRounded > 0 ? '+' : ''}${centsRounded}ct` : '';
  const shortTag =
    Math.abs(totalSemitones) >= 0.01
      ? `${totalSemitones > 0 ? '+' : ''}${
          Number.isInteger(totalSemitones) ? totalSemitones : totalSemitones.toFixed(1)
        }ST`
      : '';

  return {
    rate,
    percent,
    semiRounded,
    centsRounded,
    totalSemitones,
    isWarpLocked: isWarpPitchActive,
    label: `${semiStr} ST${ctStr} · ${percent}%`,
    shortTag,
  };
}

function createTimeStretchedBuffer(ctx, baseBuffer, trimStart, trimEnd, stretchFactor) {
  const startSample = Math.floor(trimStart * baseBuffer.length);
  const endSample = Math.min(baseBuffer.length, Math.floor(trimEnd * baseBuffer.length));
  const inputLen = endSample - startSample;
  if (inputLen < 512 || Math.abs(stretchFactor - 1) < 0.01) return null;

  const outputLen = Math.max(256, Math.round(inputLen * stretchFactor));
  const numChannels = baseBuffer.numberOfChannels;
  const sampleRate = baseBuffer.sampleRate;
  const outBuffer = ctx.createBuffer(numChannels, outputLen, sampleRate);

  const grainSize = Math.min(2048, Math.max(256, Math.floor(sampleRate * 0.045) & ~1));
  const hopOut = Math.floor(grainSize / 2);
  const hopIn = hopOut / stretchFactor;
  const searchRadius = Math.min(128, Math.floor(grainSize / 8));

  const windowArr = new Float32Array(grainSize);
  for (let i = 0; i < grainSize; i++) {
    windowArr[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (grainSize - 1)));
  }

  const refIn = baseBuffer.getChannelData(0);
  const inChannels = [];
  const outChannels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    inChannels.push(baseBuffer.getChannelData(ch));
    outChannels.push(outBuffer.getChannelData(ch));
  }

  let readPosFloat = startSample;
  let lastReadPos = startSample;

  for (let writePos = 0; writePos < outputLen; writePos += hopOut) {
    let bestReadPos = Math.round(readPosFloat);

    if (writePos > 0 && lastReadPos + 2 * hopOut < endSample) {
      const targetPos = Math.round(readPosFloat);
      const minP = Math.max(startSample, targetPos - searchRadius);
      const maxP = Math.min(endSample - grainSize, targetPos + searchRadius);
      if (minP <= maxP) {
        let bestScore = -Infinity;
        for (let cand = minP; cand <= maxP; cand += 4) {
          let score = 0;
          for (let i = 0; i < hopOut; i += 4) {
            score += refIn[cand + i] * refIn[lastReadPos + hopOut + i];
          }
          if (score > bestScore) {
            bestScore = score;
            bestReadPos = cand;
          }
        }
      }
    }

    bestReadPos = Math.max(startSample, Math.min(endSample - 1, bestReadPos));
    const maxCopy = Math.min(grainSize, endSample - bestReadPos, outputLen - writePos);

    for (let ch = 0; ch < numChannels; ch++) {
      const inp = inChannels[ch];
      const out = outChannels[ch];
      for (let i = 0; i < maxCopy; i++) {
        out[writePos + i] += inp[bestReadPos + i] * windowArr[i];
      }
    }

    lastReadPos = bestReadPos;
    readPosFloat += hopIn;
    if (readPosFloat >= endSample - 1) break;
  }

  return outBuffer;
}

function buildGridPositions(bars, bpm, divisionKey, swingPercent) {
  const div = TC_DIVISIONS[divisionKey] || TC_DIVISIONS['1/16'];
  const beatDurationMs = 60000 / bpm;
  const stepDurationMs = beatDurationMs / div.stepsPerBeat;
  const stepsPerBar = 4 * div.stepsPerBeat;
  const totalSteps = bars * stepsPerBar;
  const effectiveSwing = div.supportsSwing ? swingPercent : 50;

  const positions = [];
  for (let i = 0; i < totalSteps; i++) {
    if (i % 2 === 1) {
      const pairStart = (i - 1) * stepDurationMs;
      positions.push(pairStart + (2 * stepDurationMs * effectiveSwing) / 100);
    } else {
      positions.push(i * stepDurationMs);
    }
  }

  return {
    positions,
    totalSteps,
    stepsPerBar,
    stepsPerBeat: div.stepsPerBeat,
    beatDurationMs,
    loopDurationMs: bars * 4 * beatDurationMs,
    supportsSwing: div.supportsSwing,
  };
}

function findNearestStep(timeMs, positions, loopDurationMs) {
  const normalized = ((timeMs % loopDurationMs) + loopDurationMs) % loopDurationMs;
  let bestIndex = 0;
  let bestDist = Math.abs(normalized - positions[0]);

  for (let i = 1; i < positions.length; i++) {
    const dist = Math.abs(normalized - positions[i]);
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }

  const wrapDist = Math.abs(loopDurationMs - normalized);
  if (wrapDist < bestDist) return 0;
  return bestIndex;
}

function findPlayheadStep(elapsedMs, positions, loopDurationMs) {
  const normalized = ((elapsedMs % loopDurationMs) + loopDurationMs) % loopDurationMs;
  let current = 0;
  for (let i = 0; i < positions.length; i++) {
    if (positions[i] <= normalized) current = i;
    else break;
  }
  return current;
}

function getNoteRowPadId(note) {
  return note.is16Levels && note.sourcePadId ? note.sourcePadId : note.id;
}

function detectTransientMarkers(audioBuffer, trimStart, trimEnd, sensitivity) {
  if (!audioBuffer) return [];
  const channel = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const startSample = Math.floor(trimStart * channel.length);
  const endSample = Math.min(channel.length, Math.floor(trimEnd * channel.length));
  if (endSample - startSample <= 0) return [];

  const windowSize = Math.max(64, Math.floor(sampleRate * 0.01));
  const minGapSamples = Math.floor(sampleRate * 0.11);
  const rmsList = [];
  let maxRms = 0;

  for (let pos = startSample; pos < endSample; pos += windowSize) {
    const limit = Math.min(endSample, pos + windowSize);
    let sum = 0;
    for (let i = pos; i < limit; i++) sum += channel[i] * channel[i];
    const rms = Math.sqrt(sum / Math.max(1, limit - pos));
    if (rms > maxRms) maxRms = rms;
    rmsList.push({ pos, rms });
  }

  if (maxRms === 0) return [];
  const threshold = maxRms * (1 - (sensitivity / 100) * 0.92);
  const markers = [];
  let lastAcceptedPos = startSample;

  for (let i = 1; i < rmsList.length; i++) {
    const prev = rmsList[i - 1];
    const curr = rmsList[i];
    if (
      curr.rms >= threshold &&
      curr.rms > prev.rms * 1.25 &&
      curr.pos - lastAcceptedPos >= minGapSamples &&
      endSample - curr.pos >= minGapSamples
    ) {
      markers.push(curr.pos / channel.length);
      lastAcceptedPos = curr.pos;
      if (markers.length >= 15) break;
    }
  }

  return markers;
}

function applyFilterParamsToVoice(voice, padInfo, ctxNow, instant = false) {
  const setParam = (param, value) => {
    if (instant) {
      param.setValueAtTime(value, ctxNow);
    } else {
      param.setTargetAtTime(value, ctxNow, LIVE_SMOOTH_TIME);
    }
  };

  const filterType = padInfo?.filterType ?? 'OFF';
  const cutoffHz = cutoffToHz(padInfo?.filterCutoff ?? 127);
  const resoNorm = (padInfo?.filterReso ?? 0) / 127;

  let dryG = 0;
  let f1G = 0;
  let f2G = 0;
  let classicG = 0;

  if (filterType === 'OFF') {
    dryG = 1;
  } else if (filterType === 'CLASSIC') {
    voice.f1.type = 'lowpass';
    setParam(voice.f1.frequency, Math.min(18000, cutoffHz * 0.92));
    setParam(voice.f1.Q, 0.7 + resoNorm * 10);
    if (resoNorm > 0.08) classicG = 1;
    else f1G = 1;
  } else if (filterType === 'LPF2') {
    voice.f1.type = 'lowpass';
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f1.Q, 0.5 + resoNorm * 14);
    f1G = 1;
  } else if (filterType === 'LPF4') {
    voice.f1.type = 'lowpass';
    voice.f2.type = 'lowpass';
    const qEach = 0.5 + resoNorm * 7.5;
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f2.frequency, cutoffHz);
    setParam(voice.f1.Q, qEach);
    setParam(voice.f2.Q, qEach);
    f2G = 1;
  } else if (filterType === 'HPF2') {
    voice.f1.type = 'highpass';
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f1.Q, 0.5 + resoNorm * 14);
    f1G = 1;
  } else if (filterType === 'HPF4') {
    voice.f1.type = 'highpass';
    voice.f2.type = 'highpass';
    const qEach = 0.5 + resoNorm * 7.5;
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f2.frequency, cutoffHz);
    setParam(voice.f1.Q, qEach);
    setParam(voice.f2.Q, qEach);
    f2G = 1;
  } else if (filterType === 'BPF2') {
    voice.f1.type = 'bandpass';
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f1.Q, 0.8 + resoNorm * 14);
    f1G = 1;
  } else if (filterType === 'BPF4') {
    voice.f1.type = 'bandpass';
    voice.f2.type = 'bandpass';
    const qEach = 0.8 + resoNorm * 7;
    setParam(voice.f1.frequency, cutoffHz);
    setParam(voice.f2.frequency, cutoffHz);
    setParam(voice.f1.Q, qEach);
    setParam(voice.f2.Q, qEach);
    f2G = 1;
  }

  setParam(voice.filterDryGain.gain, dryG);
  setParam(voice.f1OutGain.gain, f1G);
  setParam(voice.f2OutGain.gain, f2G);
  setParam(voice.classicOutGain.gain, classicG);
}

export default function App() {
  const [layoutMode, setLayoutMode] = useState('studio');
  const [currentScreen, setCurrentScreen] = useState('screen');
  const [isShiftHeld, setIsShiftHeld] = useState(false);
  const [pads, setPads] = useState(initialPads);
  const [sequence, setSequence] = useState([]);
  const [isRecording, setIsRecording] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(true);

  const [copiedPadData, setCopiedPadData] = useState(null);
  const [isPasteMode, setIsPasteMode] = useState(false);

  const [isMetronomeOn, setIsMetronomeOn] = useState(false);
  const [countInBeats, setCountInBeats] = useState(4);
  const [isCounting, setIsCounting] = useState(false);
  const [countdownDisplay, setCountdownDisplay] = useState(0);
  const [isTapping, setIsTapping] = useState(false);
  const [isNoteRepeatOn, setIsNoteRepeatOn] = useState(false);
  const [repeatDivision, setRepeatDivision] = useState(4);
  const [isFullLevelOn, setIsFullLevelOn] = useState(false);
  const [is16LevelsOn, setIs16LevelsOn] = useState(false);

  const [historyState, setHistoryState] = useState({ past: 0, future: 0 });
  const [isEraseLatched, setIsEraseLatched] = useState(false);
  const [isEraseKeyHeld, setIsEraseKeyHeld] = useState(false);
  const [tcDivision, setTcDivision] = useState('1/16');
  const [swingPercent, setSwingPercent] = useState(50);
  const [isInputQuantizeOn, setIsInputQuantizeOn] = useState(false);
  const [isGridOpen, setIsGridOpen] = useState(false);
  const [activeBar, setActiveBar] = useState(0);
  const [autoFollowPlayhead, setAutoFollowPlayhead] = useState(true);
  const [showAllGridPads, setShowAllGridPads] = useState(false);
  const [playheadStep, setPlayheadStep] = useState(-1);
  const [draggedCellKey, setDraggedCellKey] = useState(null);
  const [dragOverCellKey, setDragOverCellKey] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');

  const [isSampleEditOpen, setIsSampleEditOpen] = useState(false);
  const [sampleEditTab, setSampleEditTab] = useState('TRIM');
  const [waveformZoom, setWaveformZoom] = useState(1);
  const [waveformScroll, setWaveformScroll] = useState(0);
  const [chopMode, setChopMode] = useState('REGIONS');
  const [chopRegionsCount, setChopRegionsCount] = useState(8);
  const [chopThresholdSens, setChopThresholdSens] = useState(55);
  const [manualChopMarkers, setManualChopMarkers] = useState([]);
  const [chopStartPadIndex, setChopStartPadIndex] = useState(0);
  const [chopAutoChoke, setChopAutoChoke] = useState(true);
  const [buffersVersion, setBuffersVersion] = useState(0);
  const [isAuditioningChop, setIsAuditioningChop] = useState(false);

  const [activePadId, setActivePadId] = useState(null);
  const [bpm, setBpm] = useState(120);
  const [bars, setBars] = useState(2);
  const [masterVolume, setMasterVolume] = useState(() => masterBus.getState().volume ?? 0.8);
  const [lastTouchedPadId, setLastTouchedPadId] = useState('pad8');
  const [isAudioRecording, setIsAudioRecording] = useState(false);
  const [isSavingRecording, setIsSavingRecording] = useState(false);
  const [savedRecordings, setSavedRecordings] = useState([]);
  const [recordingError, setRecordingError] = useState('');

  const audioCtxRef = useRef(null);
  const audioBuffersRef = useRef({});
  const pendingAudioLoadsRef = useRef({});
  const stretchCacheRef = useRef(new Map());
  const activeVoicesRef = useRef([]);
  const waveformCanvasRef = useRef(null);
  const dragWaveformRef = useRef(null);
  const auditionPlaybackRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordingTapRef = useRef(null);
  const recordingChunksRef = useRef([]);
  const recordingStartedAtRef = useRef(0);
  const prevWarpSignaturesRef = useRef({});
  const warpRestartTimersRef = useRef({});

  const copiedPadRef = useRef(null);
  const isPasteModeRef = useRef(false);
  const isRecordingRef = useRef(false);
  const isPlayingRef = useRef(false);
  const isLoopingRef = useRef(true);
  const isCountingRef = useRef(false);
  const countInBeatsRef = useRef(4);
  const metronomeRef = useRef(false);
  const noteRepeatRef = useRef(false);
  const repeatDivisionRef = useRef(4);
  const fullLevelRef = useRef(false);
  const is16LevelsRef = useRef(false);
  const lastTouchedPadIdRef = useRef('pad8');

  const isSampleEditOpenRef = useRef(false);
  const sampleEditTabRef = useRef('TRIM');
  const chopModeRef = useRef('REGIONS');
  const isAuditioningChopRef = useRef(false);
  const manualChopMarkersRef = useRef([]);

  const historyPastRef = useRef([]);
  const historyFutureRef = useRef([]);
  const lastUndoMetaRef = useRef({ key: null, time: 0 });
  const hasSavedRecSnapshotRef = useRef(false);
  const isEraseLatchedRef = useRef(false);
  const isEraseKeyHeldRef = useRef(false);
  const tcDivisionRef = useRef('1/16');
  const swingPercentRef = useRef(50);
  const isInputQuantizeRef = useRef(false);
  const noteUidCounterRef = useRef(0);
  const prevPlayheadStepRef = useRef(-1);
  const statusTimerRef = useRef(null);
  const autoFollowRef = useRef(true);
  const isGridOpenRef = useRef(false);

  const startTimeRef = useRef(0);
  const timersRef = useRef([]);
  const tapTimesRef = useRef([]);
  const repeatTimersRef = useRef({});
  const activeNoteOnRecordRef = useRef({});

  const padsRef = useRef(pads);
  const bpmRef = useRef(bpm);
  const barsRef = useRef(bars);
  const sequenceRef = useRef(sequence);
  const keyboardActionsRef = useRef({});
  const keyboardPadPressesRef = useRef(new Set());

  useEffect(() => { copiedPadRef.current = copiedPadData; }, [copiedPadData]);
  useEffect(() => { isPasteModeRef.current = isPasteMode; }, [isPasteMode]);
  useEffect(() => { isRecordingRef.current = isRecording; }, [isRecording]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { isLoopingRef.current = isLooping; }, [isLooping]);
  useEffect(() => { isCountingRef.current = isCounting; }, [isCounting]);
  useEffect(() => { countInBeatsRef.current = countInBeats; }, [countInBeats]);
  useEffect(() => { metronomeRef.current = isMetronomeOn; }, [isMetronomeOn]);
  useEffect(() => { noteRepeatRef.current = isNoteRepeatOn; }, [isNoteRepeatOn]);
  useEffect(() => { repeatDivisionRef.current = repeatDivision; }, [repeatDivision]);
  useEffect(() => { is16LevelsRef.current = is16LevelsOn; }, [is16LevelsOn]);
  useEffect(() => { lastTouchedPadIdRef.current = lastTouchedPadId; }, [lastTouchedPadId]);
  useEffect(() => { isSampleEditOpenRef.current = isSampleEditOpen; }, [isSampleEditOpen]);
  useEffect(() => { sampleEditTabRef.current = sampleEditTab; }, [sampleEditTab]);
  useEffect(() => { chopModeRef.current = chopMode; }, [chopMode]);
  useEffect(() => { isAuditioningChopRef.current = isAuditioningChop; }, [isAuditioningChop]);
  useEffect(() => { manualChopMarkersRef.current = manualChopMarkers; }, [manualChopMarkers]);
  useEffect(() => { isEraseLatchedRef.current = isEraseLatched; }, [isEraseLatched]);
  useEffect(() => { isEraseKeyHeldRef.current = isEraseKeyHeld; }, [isEraseKeyHeld]);
  useEffect(() => { tcDivisionRef.current = tcDivision; }, [tcDivision]);
  useEffect(() => { swingPercentRef.current = swingPercent; }, [swingPercent]);
  useEffect(() => { isInputQuantizeRef.current = isInputQuantizeOn; }, [isInputQuantizeOn]);
  useEffect(() => { autoFollowRef.current = autoFollowPlayhead; }, [autoFollowPlayhead]);
  useEffect(() => { isGridOpenRef.current = isGridOpen; }, [isGridOpen]);
  useEffect(() => { barsRef.current = bars; }, [bars]);
  useEffect(() => { sequenceRef.current = sequence; }, [sequence]);

  const flashStatus = (msg) => {
    setStatusMessage(msg);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => setStatusMessage(''), 1900);
  };

  const clearWarpRestartTimers = (padId = null) => {
    if (padId) {
      if (warpRestartTimersRef.current[padId]) {
        clearTimeout(warpRestartTimersRef.current[padId]);
        delete warpRestartTimersRef.current[padId];
      }
      return;
    }
    Object.keys(warpRestartTimersRef.current).forEach((id) => {
      clearTimeout(warpRestartTimersRef.current[id]);
      delete warpRestartTimersRef.current[id];
    });
  };

  const collectUrlsFromSnapshot = (snapshot, targetSet) => {
    if (!snapshot) return;
    snapshot.pads?.forEach((p) => {
      if (p.fichierAudio) targetSet.add(p.fichierAudio);
    });
    snapshot.sequence?.forEach((n) => {
      if (n.fichier) targetSet.add(n.fichier);
    });
  };

  const clearStretchCacheForUrl = (url) => {
    if (!url) return;
    for (const key of Array.from(stretchCacheRef.current.keys())) {
      if (key.startsWith(`${url}|`)) {
        stretchCacheRef.current.delete(key);
      }
    }
  };

  const isUrlReferencedAnywhere = (url) => {
    if (!url) return false;
    if (padsRef.current.some((p) => p.fichierAudio === url)) return true;
    if (sequenceRef.current.some((n) => n.fichier === url)) return true;
    if (copiedPadRef.current?.data?.fichierAudio === url) return true;
    if (
      historyPastRef.current.some(
        (snap) =>
          snap.pads.some((p) => p.fichierAudio === url) ||
          snap.sequence.some((n) => n.fichier === url)
      )
    ) {
      return true;
    }
    if (
      historyFutureRef.current.some(
        (snap) =>
          snap.pads.some((p) => p.fichierAudio === url) ||
          snap.sequence.some((n) => n.fichier === url)
      )
    ) {
      return true;
    }
    return false;
  };

  const releaseAudioUrl = (url) => {
    if (!url) return;
    if (!padsRef.current.some((p) => p.fichierAudio === url)) {
      clearStretchCacheForUrl(url);
    }
    if (!isUrlReferencedAnywhere(url)) {
      delete audioBuffersRef.current[url];
      delete pendingAudioLoadsRef.current[url];
      if (url.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
  };

  const revokeAllTrackedBlobUrls = () => {
    const urls = new Set();
    padsRef.current.forEach((p) => {
      if (p.fichierAudio) urls.add(p.fichierAudio);
    });
    sequenceRef.current.forEach((n) => {
      if (n.fichier) urls.add(n.fichier);
    });
    if (copiedPadRef.current?.data?.fichierAudio) {
      urls.add(copiedPadRef.current.data.fichierAudio);
    }
    historyPastRef.current.forEach((snap) => collectUrlsFromSnapshot(snap, urls));
    historyFutureRef.current.forEach((snap) => collectUrlsFromSnapshot(snap, urls));
    urls.forEach((url) => {
      if (url.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    });
  };

  const syncVoiceLiveParams = (voice, instant = false) => {
    if (!voice || voice.isStopping || !audioCtxRef.current) return;
    const ctx = audioCtxRef.current;
    const now = ctx.currentTime;
    const padInfo = padsRef.current.find((p) => p.id === voice.padId);
    if (!padInfo) return;

    const setParam = (param, value) => {
      if (instant) param.setValueAtTime(value, now);
      else param.setTargetAtTime(value, now, LIVE_SMOOTH_TIME);
    };

    const isMono = (padInfo.channelMode ?? 'STEREO') === 'MONO';
    setParam(voice.stereoPathGain.gain, isMono ? 0 : 1);
    setParam(voice.monoPathGain.gain, isMono ? 1 : 0);

    applyFilterParamsToVoice(voice, padInfo, now, instant);

    if (voice.panner) {
      const panVal = Math.max(-1, Math.min(1, (padInfo.pan ?? 0) / 50));
      setParam(voice.panner.pan, panVal);
    }

    const baseVol = fullLevelRef.current ? 1 : padInfo.volume ?? 1;
    const targetGain = Math.max(0, Math.min(1.5, baseVol));
    setParam(voice.gainNode.gain, targetGain);

    const baseBuf = audioBuffersRef.current[voice.fichier];
    const pitchInfo = getPadPitchInfo(padInfo, baseBuf, bpmRef.current);
    const rawRate =
      voice.is16Levels && voice.semitoneOffset !== undefined
        ? pitchInfo.rate * Math.pow(2, voice.semitoneOffset / 12)
        : pitchInfo.rate;
    const clampedRate = Math.max(0.125, Math.min(8, rawRate));
    setParam(voice.source.playbackRate, clampedRate);

    const aud = auditionPlaybackRef.current;
    if (aud && aud.voiceRef === voice && Math.abs(aud.rate - clampedRate) > 0.0005) {
      const playedBufSec = Math.max(0, (now - aud.startTimeCtx) * aud.rate);
      if (aud.isStretched) {
        aud.playedSoFarSec = Math.min(aud.totalDurationSec, aud.playedSoFarSec + playedBufSec);
        aud.durationSec = Math.max(0, aud.totalDurationSec - aud.playedSoFarSec);
      } else {
        aud.offsetSec = Math.min(aud.offsetSec + aud.durationSec, aud.offsetSec + playedBufSec);
        aud.durationSec = Math.max(0, aud.durationSec - playedBufSec);
      }
      aud.startTimeCtx = now;
      aud.rate = clampedRate;
    }

    const voicePlayedSec = Math.max(0, (now - voice.segStartCtx) * voice.currentRate);
    voice.playedBufSec = Math.min(voice.totalBufDur, voice.playedBufSec + voicePlayedSec);
    voice.segStartCtx = now;
    voice.currentRate = clampedRate;

    voice.muteGroup = padInfo.muteGroup && padInfo.muteGroup !== 'OFF' ? padInfo.muteGroup : null;
    if (!voice.isForcedOneShot) {
      voice.playMode = padInfo.playMode ?? 'ONE_SHOT';
    }
  };

  useEffect(() => {
    padsRef.current = pads;
    fullLevelRef.current = isFullLevelOn;
    bpmRef.current = bpm;

    activeVoicesRef.current.forEach((voice) => syncVoiceLiveParams(voice, false));

    if (audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      activeVoicesRef.current.forEach((voice) => {
        if (voice.isStopping || voice.isForcedSlice || voice.isStretched) return;
        const padInfo = pads.find((p) => p.id === voice.padId);
        const buf = audioBuffersRef.current[voice.fichier];
        if (!padInfo || !buf) return;
        const curPosSec = voice.startOffsetSec + voice.playedBufSec + Math.max(0, (now - voice.segStartCtx) * voice.currentRate);
        if (curPosSec >= (padInfo.trimEnd ?? 1) * buf.duration) {
          stopVoice(voice, true);
        }
      });
    }

    pads.forEach((pad) => {
      const sig = getWarpSignature(pad);
      const prevSig = prevWarpSignaturesRef.current[pad.id];
      prevWarpSignaturesRef.current[pad.id] = sig;

      if (prevSig && prevSig !== sig) {
        const playingVoices = activeVoicesRef.current.filter(
          (v) => !v.isStopping && v.padId === pad.id && !v.isForcedSlice
        );
        if (playingVoices.length > 0 && (pad.warpMode === 'TIME_STRETCH' || playingVoices.some((v) => v.isStretched))) {
          clearWarpRestartTimers(pad.id);
          warpRestartTimersRef.current[pad.id] = setTimeout(() => {
            delete warpRestartTimersRef.current[pad.id];
            const currentVoice = activeVoicesRef.current.find(
              (v) => !v.isStopping && v.padId === pad.id && !v.isForcedSlice
            );
            const livePad = padsRef.current.find((p) => p.id === pad.id);
            if (!currentVoice || !livePad || !livePad.fichierAudio || !audioCtxRef.current) return;

            const now = audioCtxRef.current.currentTime;
            const elapsedBuf = currentVoice.playedBufSec + Math.max(0, (now - currentVoice.segStartCtx) * currentVoice.currentRate);
            const progress = Math.max(0, Math.min(0.97, elapsedBuf / Math.max(0.001, currentVoice.totalBufDur)));
            const remainingApprox = (1 - progress) * currentVoice.totalBufDur;
            if (remainingApprox < 0.04) return;

            jouerFichierAudio(
              livePad.fichierAudio,
              currentVoice.triggerPadId,
              null,
              null,
              currentVoice.is16Levels,
              currentVoice.is16Levels ? livePad.id : null,
              null,
              progress,
              currentVoice.semitoneOffset
            );
          }, 110);
        }
      }
    });
  }, [pads, isFullLevelOn, bpm]);

  useEffect(() => {
    const activeRepeatIds = Object.keys(repeatTimersRef.current);
    activeRepeatIds.forEach((padId) => {
      startRepeatInterval(padId);
    });
  }, [bpm, repeatDivision]);

  // --- INITIALISATION AUDIOCONTEXT + MASTER BUS ---
  const getAudioContext = () => {
    if (!audioCtxRef.current) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioCtxRef.current = new AudioContextClass({ latencyHint: 'interactive' });
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume();
    }
    masterBus.attach(audioCtxRef.current);
    return audioCtxRef.current;
  };

  const getMasterInput = (ctx) => masterBus.attach(ctx) || ctx.destination;
const preloadAudioBuffer = (url) => {
    if (!url || audioBuffersRef.current[url]) return Promise.resolve();
    if (pendingAudioLoadsRef.current[url]) return pendingAudioLoadsRef.current[url];

    const loadPromise = (async () => {
      try {
        const ctx = getAudioContext();
        const response = await fetch(url);
        const arrayBuffer = await response.arrayBuffer();
        const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
        if (pendingAudioLoadsRef.current[url] !== loadPromise) return;
        audioBuffersRef.current[url] = audioBuffer;
        setBuffersVersion((v) => v + 1);
      } catch (e) {
        console.log(`Impossible de précharger ${url}`, e);
      } finally {
        if (pendingAudioLoadsRef.current[url] === loadPromise) {
          delete pendingAudioLoadsRef.current[url];
        }
      }
    })();

    pendingAudioLoadsRef.current[url] = loadPromise;
    return loadPromise;
  };

  useEffect(() => {
    pads.forEach((pad) => {
      if (pad.fichierAudio) preloadAudioBuffer(pad.fichierAudio);
    });
  }, [pads]);

  useEffect(() => {
    let isMounted = true;
    loadRecordings()
      .then((recordings) => {
        if (!isMounted) return;
        setSavedRecordings((current) => {
          const merged = new Map(
            recordings.map((recording) => [recording.id, { ...recording, isStored: true }])
          );
          current.forEach((recording) => merged.set(recording.id, recording));
          return Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt);
        });
      })
      .catch((error) => {
        if (isMounted) {
          setRecordingError(`Mémoire locale indisponible : ${error.message}`);
        }
      });
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const preventDefault = (e) => e.preventDefault();
    window.addEventListener('dragover', preventDefault);
    window.addEventListener('drop', preventDefault);
    return () => {
      window.removeEventListener('dragover', preventDefault);
      window.removeEventListener('drop', preventDefault);
    };
  }, []);

  useEffect(() => {
    setManualChopMarkers([]);
    setWaveformZoom(1);
    setWaveformScroll(0);
    setIsAuditioningChop(false);
  }, [lastTouchedPadId]);

  useEffect(() => {
    if (!isPlaying) {
      prevPlayheadStepRef.current = -1;
      setPlayheadStep(-1);
      return;
    }

    let rafId;
    const updatePlayhead = () => {
      const { positions, stepsPerBar, loopDurationMs } = buildGridPositions(
        barsRef.current,
        bpmRef.current,
        tcDivisionRef.current,
        swingPercentRef.current
      );
      const elapsed = Date.now() - startTimeRef.current;
      const step = findPlayheadStep(elapsed, positions, loopDurationMs);

      if (step !== prevPlayheadStepRef.current) {
        prevPlayheadStepRef.current = step;
        setPlayheadStep(step);
        if (autoFollowRef.current && isGridOpenRef.current) {
          setActiveBar(Math.floor(step / stepsPerBar));
        }
      }
      rafId = requestAnimationFrame(updatePlayhead);
    };

    rafId = requestAnimationFrame(updatePlayhead);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const selectedPadIndex = pads.findIndex((p) => p.id === lastTouchedPadId);
  const safeSelectedPadIndex = selectedPadIndex >= 0 ? selectedPadIndex : 0;
  const selectedPad = pads[safeSelectedPadIndex];
  const selectedBuffer = selectedPad?.fichierAudio
    ? audioBuffersRef.current[selectedPad.fichierAudio]
    : null;

  const computeChopPoints = (pad, buffer) => {
    if (!pad) return [];
    const start = pad.trimStart ?? 0;
    const end = pad.trimEnd ?? 1;
    if (end - start <= 0.002) return [];

    let internalMarkers = [];
    if (chopMode === 'REGIONS') {
      const count = Math.max(2, Math.min(16, chopRegionsCount));
      for (let i = 1; i < count; i++) {
        internalMarkers.push(start + ((end - start) * i) / count);
      }
    } else if (chopMode === 'THRESHOLD') {
      internalMarkers = detectTransientMarkers(buffer, start, end, chopThresholdSens);
    } else {
      internalMarkers = manualChopMarkers
        .filter((m) => m > start + 0.002 && m < end - 0.002)
        .sort((a, b) => a - b)
        .slice(0, 15);
    }

    const boundaries = [start, ...internalMarkers, end];
    const slices = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
      slices.push({ index: i, start: boundaries[i], end: boundaries[i + 1] });
    }
    return slices;
  };

  const currentChopSlices = computeChopPoints(selectedPad, selectedBuffer);

  useEffect(() => {
    if (!isSampleEditOpen) return;
    let rafId;

    const renderWaveform = () => {
      const canvas = waveformCanvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
        canvas.width = Math.floor(rect.width * dpr);
        canvas.height = Math.floor(rect.height * dpr);
      }

      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);

      const width = rect.width;
      const height = rect.height;

      ctx.fillStyle = '#07110c';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = 'rgba(105, 240, 174, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      const pad = padsRef.current.find((p) => p.id === lastTouchedPadIdRef.current);
      const buffer = pad?.fichierAudio ? audioBuffersRef.current[pad.fichierAudio] : null;

      if (!buffer) {
        ctx.fillStyle = '#7ea890';
        ctx.font = 'bold 12px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('AUCUN SAMPLE SUR CE PAD — DÉPOSE UN FICHIER AUDIO', width / 2, height / 2 + 4);
        ctx.restore();
        return;
      }

      const viewSpan = 1 / waveformZoom;
      const maxScroll = Math.max(0, 1 - viewSpan);
      const viewStart = Math.min(maxScroll, waveformScroll);
      const ratioToX = (r) => ((r - viewStart) / viewSpan) * width;

      const trimS = pad.trimStart ?? 0;
      const trimE = pad.trimEnd ?? 1;
      const startX = ratioToX(trimS);
      const endX = ratioToX(trimE);

      const channelData = buffer.getChannelData(0);
      const totalSamples = channelData.length;
      const startSampleIdx = Math.floor(viewStart * totalSamples);
      const visibleSamples = Math.max(1, Math.floor(viewSpan * totalSamples));
      const samplesPerPixel = Math.max(1, Math.floor(visibleSamples / width));

      for (let x = 0; x < width; x++) {
        const chunkStart = startSampleIdx + Math.floor((x / width) * visibleSamples);
        const chunkEnd = Math.min(totalSamples, chunkStart + samplesPerPixel);
        let min = 1;
        let max = -1;
        for (let i = chunkStart; i < chunkEnd; i++) {
          const val = channelData[i];
          if (val < min) min = val;
          if (val > max) max = val;
        }
        if (chunkEnd <= chunkStart) {
          min = 0;
          max = 0;
        }

        const pixelRatio = viewStart + (x / width) * viewSpan;
        const isInsideTrim = pixelRatio >= trimS && pixelRatio <= trimE;
        ctx.fillStyle = isInsideTrim ? '#59f29b' : '#234a34';

        const yTop = ((1 - max) / 2) * height;
        const yBottom = ((1 - min) / 2) * height;
        ctx.fillRect(x, yTop, 1, Math.max(1.5, yBottom - yTop));
      }

      ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
      if (startX > 0) ctx.fillRect(0, 0, Math.min(width, startX), height);
      if (endX < width) ctx.fillRect(Math.max(0, endX), 0, width - Math.max(0, endX), height);

      if (sampleEditTab === 'CHOP') {
        const slices = computeChopPoints(pad, buffer);
        slices.forEach((slice, idx) => {
          const sx = ratioToX(slice.start);
          const ex = ratioToX(slice.end);
          if (idx > 0 && sx >= -2 && sx <= width + 2) {
            ctx.strokeStyle = '#ffd54f';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, height);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          const labelX = Math.max(4, sx + 4);
          if (ex - sx > 14 && labelX < width - 14) {
            ctx.fillStyle = 'rgba(255, 213, 79, 0.9)';
            ctx.fillRect(labelX, height - 16, 16, 13);
            ctx.fillStyle = '#120c00';
            ctx.font = 'bold 9px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`${idx + 1}`, labelX + 8, height - 6);
          }
        });
      }

      if (startX >= -10 && startX <= width + 10) {
        ctx.strokeStyle = '#00e676';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(startX, 0);
        ctx.lineTo(startX, height);
        ctx.stroke();

        ctx.fillStyle = '#00e676';
        ctx.fillRect(startX, 0, 16, 15);
        ctx.fillStyle = '#041c0e';
        ctx.font = 'bold 10px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('S', startX + 8, 11);
      }

      if (endX >= -10 && endX <= width + 10) {
        ctx.strokeStyle = '#ff5252';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(endX, 0);
        ctx.lineTo(endX, height);
        ctx.stroke();

        ctx.fillStyle = '#ff5252';
        ctx.fillRect(endX - 16, 0, 16, 15);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('E', endX - 8, 11);
      }

      const aud = auditionPlaybackRef.current;
      if (aud && aud.fichier === pad.fichierAudio && audioCtxRef.current) {
        const elapsedAudioSec = (audioCtxRef.current.currentTime - aud.startTimeCtx) * aud.rate;
        if (elapsedAudioSec >= 0 && elapsedAudioSec <= aud.durationSec) {
          let playRatio;
          if (aud.isStretched) {
            const progress = (aud.playedSoFarSec + elapsedAudioSec) / Math.max(0.001, aud.totalDurationSec);
            playRatio = aud.trimStart + progress * (aud.trimEnd - aud.trimStart);
          } else {
            playRatio = (aud.offsetSec + elapsedAudioSec) / buffer.duration;
          }
          const px = ratioToX(playRatio);
          if (px >= 0 && px <= width) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(px, 0);
            ctx.lineTo(px, height);
            ctx.stroke();
          }
        } else if (elapsedAudioSec > aud.durationSec) {
          auditionPlaybackRef.current = null;
          if (isAuditioningChopRef.current) setIsAuditioningChop(false);
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderWaveform);
    };

    rafId = requestAnimationFrame(renderWaveform);
    return () => cancelAnimationFrame(rafId);
  }, [
    isSampleEditOpen,
    sampleEditTab,
    waveformZoom,
    waveformScroll,
    chopMode,
    chopRegionsCount,
    chopThresholdSens,
    manualChopMarkers,
    buffersVersion,
    pads,
    lastTouchedPadId,
  ]);

  const clientXToSampleRatio = (clientX) => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const viewSpan = 1 / waveformZoom;
    const maxScroll = Math.max(0, 1 - viewSpan);
    const viewStart = Math.min(maxScroll, waveformScroll);
    return Math.max(0, Math.min(1, viewStart + relX * viewSpan));
  };

  const ratioToCanvasX = (ratio) => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return -999;
    const rect = canvas.getBoundingClientRect();
    const viewSpan = 1 / waveformZoom;
    const maxScroll = Math.max(0, 1 - viewSpan);
    const viewStart = Math.min(maxScroll, waveformScroll);
    return ((ratio - viewStart) / viewSpan) * rect.width;
  };

  const updatePadTrim = (padId, newStart, newEnd, coalesce = true) => {
    pushUndoSnapshot(coalesce ? `trim:${padId}` : null, 'TRIM');
    const nextPads = padsRef.current.map((p) => {
      if (p.id !== padId) return p;
      const clampedStart = Math.max(0, Math.min(newStart, (newEnd ?? p.trimEnd) - 0.005));
      const clampedEnd = Math.min(1, Math.max(newEnd, clampedStart + 0.005));
      return { ...p, trimStart: clampedStart, trimEnd: clampedEnd };
    });
    padsRef.current = nextPads;
    setPads(nextPads);
  };

  const handleWaveformPointerDown = (e) => {
    if (!selectedPad || !selectedBuffer) return;
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;

    const startX = ratioToCanvasX(selectedPad.trimStart ?? 0);
    const endX = ratioToCanvasX(selectedPad.trimEnd ?? 1);

    if (Math.abs(clickX - startX) <= 14) {
      dragWaveformRef.current = { type: 'start' };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (Math.abs(clickX - endX) <= 14) {
      dragWaveformRef.current = { type: 'end' };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (sampleEditTab === 'CHOP') {
      const clickRatio = clientXToSampleRatio(e.clientX);
      if (chopMode === 'MANUAL') {
        const hitIdx = manualChopMarkers.findIndex((m) => Math.abs(ratioToCanvasX(m) - clickX) <= 10);
        if (hitIdx !== -1) {
          dragWaveformRef.current = { type: 'marker', markerIndex: hitIdx };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        if (
          clickRatio > (selectedPad.trimStart ?? 0) + 0.005 &&
          clickRatio < (selectedPad.trimEnd ?? 1) - 0.005 &&
          manualChopMarkers.length < 15
        ) {
          setManualChopMarkers((prev) => [...prev, clickRatio].sort((a, b) => a - b));
          flashStatus(`📍 REPÈRE CHOP (${manualChopMarkers.length + 2} tranches)`);
          return;
        }
      }

      const clickedSlice = currentChopSlices.find((s) => clickRatio >= s.start && clickRatio <= s.end);
      if (clickedSlice) {
        jouerFichierAudio(selectedPad.fichierAudio, selectedPad.id, null, null, false, null, {
          trimStart: clickedSlice.start,
          trimEnd: clickedSlice.end,
          playMode: 'ONE_SHOT',
        });
      }
    }
  };

  const handleWaveformPointerMove = (e) => {
    const drag = dragWaveformRef.current;
    if (!drag || !selectedPad) return;
    const ratio = clientXToSampleRatio(e.clientX);

    if (drag.type === 'start') {
      updatePadTrim(selectedPad.id, ratio, selectedPad.trimEnd ?? 1);
    } else if (drag.type === 'end') {
      updatePadTrim(selectedPad.id, selectedPad.trimStart ?? 0, ratio);
    } else if (drag.type === 'marker') {
      const minR = (selectedPad.trimStart ?? 0) + 0.005;
      const maxR = (selectedPad.trimEnd ?? 1) - 0.005;
      const clamped = Math.max(minR, Math.min(maxR, ratio));
      setManualChopMarkers((prev) => {
        const next = [...prev];
        next[drag.markerIndex] = clamped;
        return next.sort((a, b) => a - b);
      });
    }
  };

  const handleWaveformPointerUp = (e) => {
    if (dragWaveformRef.current) {
      dragWaveformRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const dropManualMarkerAtPlayhead = () => {
    if (!selectedPad || !selectedBuffer) return;
    const aud = auditionPlaybackRef.current;
    if (!aud || aud.fichier !== selectedPad.fichierAudio || !audioCtxRef.current) {
      flashStatus('LANCE D’ABORD ▶ CHOP PLAY');
      return;
    }
    const elapsedAudioSec = (audioCtxRef.current.currentTime - aud.startTimeCtx) * aud.rate;
    const posRatio = aud.isStretched
      ? aud.trimStart + ((aud.playedSoFarSec + elapsedAudioSec) / Math.max(0.001, aud.totalDurationSec)) * (aud.trimEnd - aud.trimStart)
      : (aud.offsetSec + elapsedAudioSec) / selectedBuffer.duration;
    const start = selectedPad.trimStart ?? 0;
    const end = selectedPad.trimEnd ?? 1;

    if (posRatio > start + 0.005 && posRatio < end - 0.005 && manualChopMarkersRef.current.length < 15) {
      setManualChopMarkers((prev) => {
        if (prev.some((m) => Math.abs(m - posRatio) < 0.008)) return prev;
        const next = [...prev, posRatio].sort((a, b) => a - b);
        flashStatus(`📍 MARQUEUR POSÉ (${next.length + 1} CHOPS)`);
        return next;
      });
    }
  };

  const applyChopsToPads = () => {
    if (!selectedPad || !selectedPad.fichierAudio || currentChopSlices.length < 2) {
      flashStatus('MINIMUM 2 TRANCHES REQUISES');
      return;
    }

    pushUndoSnapshot(null, 'CHOP PADS');

    const baseName = selectedPad.nom.replace(/\s+#\d+$/, '').substring(0, 8);
    const assignedCount = Math.min(currentChopSlices.length, 16 - chopStartPadIndex);
    const replacedUrls = new Set();

    const updated = [...padsRef.current];
    for (let i = 0; i < assignedCount; i++) {
      const targetIdx = chopStartPadIndex + i;
      const slice = currentChopSlices[i];
      if (updated[targetIdx].fichierAudio) {
        replacedUrls.add(updated[targetIdx].fichierAudio);
      }
      clearWarpRestartTimers(updated[targetIdx].id);
      updated[targetIdx] = {
        ...updated[targetIdx],
        nom: `${baseName} #${i + 1}`,
        fichierAudio: selectedPad.fichierAudio,
        volume: selectedPad.volume,
        semiTune: selectedPad.semiTune,
        fineTune: selectedPad.fineTune,
        warpMode: selectedPad.warpMode,
        warpSync: 'OFF',
        warpPercent: 100,
        warpBeats: selectedPad.warpBeats,
        trimStart: slice.start,
        trimEnd: slice.end,
        playMode: 'ONE_SHOT',
        polyMode: selectedPad.polyMode,
        channelMode: selectedPad.channelMode,
        pan: selectedPad.pan,
        muteGroup: chopAutoChoke ? '1' : updated[targetIdx].muteGroup,
        offsetPercent: selectedPad.offsetPercent,
        filterType: selectedPad.filterType,
        filterCutoff: selectedPad.filterCutoff,
        filterReso: selectedPad.filterReso,
      };
      prevWarpSignaturesRef.current[updated[targetIdx].id] = getWarpSignature(updated[targetIdx]);
    }

    padsRef.current = updated;
    setPads(updated);
    replacedUrls.forEach(releaseAudioUrl);

    const nextSelectedId = updated[chopStartPadIndex]?.id || 'pad1';
    lastTouchedPadIdRef.current = nextSelectedId;
    setLastTouchedPadId(nextSelectedId);
    setIsSampleEditOpen(false);
    setCurrentScreen('screen');
    flashStatus(`✂ ${assignedCount} CHOPS ASSIGNÉS (MUTE GRP 1)`);
  };

  const syncHistoryState = () => {
    setHistoryState({
      past: historyPastRef.current.length,
      future: historyFutureRef.current.length,
    });
  };

  const clonePads = (padsList) => padsList.map((p) => ({ ...p }));
  const cloneSequence = (seq) => seq.map((n) => ({ ...n }));

  const createHistorySnapshot = (label = '') => ({
    pads: clonePads(padsRef.current),
    sequence: cloneSequence(sequenceRef.current),
    label,
  });

  const pushUndoSnapshot = (coalesceKey = null, label = '') => {
    const now = Date.now();
    if (
      coalesceKey &&
      lastUndoMetaRef.current.key === coalesceKey &&
      now - lastUndoMetaRef.current.time < UNDO_COALESCE_MS
    ) {
      lastUndoMetaRef.current.time = now;
      return;
    }

    const evictedUrls = new Set();
    lastUndoMetaRef.current = { key: coalesceKey, time: now };
    historyPastRef.current.push(createHistorySnapshot(label));
    if (historyPastRef.current.length > MAX_HISTORY) {
      collectUrlsFromSnapshot(historyPastRef.current.shift(), evictedUrls);
    }
    historyFutureRef.current.forEach((snap) => collectUrlsFromSnapshot(snap, evictedUrls));
    historyFutureRef.current = [];
    evictedUrls.forEach(releaseAudioUrl);
    syncHistoryState();
  };

  const clearScheduledTimers = () => {
    timersRef.current.forEach((timer) => {
      clearTimeout(timer);
      clearInterval(timer);
    });
    timersRef.current = [];
  };

  const resolveLivePadForNote = (note) => {
    const targetPadId = note.is16Levels && note.sourcePadId ? note.sourcePadId : note.id;
    const livePad = padsRef.current.find((p) => p.id === targetPadId);
    if (livePad) return { livePad, fichier: livePad.fichierAudio };
    return { livePad: null, fichier: note.fichier };
  };

  const triggerScheduledNote = (note) => {
    if (!sequenceRef.current.some((n) => n.uid === note.uid)) return;
    const { livePad, fichier } = resolveLivePadForNote(note);
    if (!fichier) return;

    jouerFichierAudio(
      fichier,
      note.id,
      null,
      note.customVolume ?? null,
      !!note.is16Levels,
      note.sourcePadId || null,
      null,
      0,
      note.semitoneOffset
    ).then((voice) => {
      if (voice && note.noteDurationMs && livePad?.playMode === 'NOTE_ON') {
        const stopTimer = setTimeout(() => stopVoice(voice, true), note.noteDurationMs);
        timersRef.current.push(stopTimer);
      }
    });

    if (note.id) {
      setActivePadId(note.id);
      setTimeout(() => setActivePadId(null), 90);
    }
  };

  const rescheduleCurrentLoop = (updatedSequence, overrideBpm = null) => {
    clearScheduledTimers();
    const activeBpm = overrideBpm ?? bpmRef.current;
    const beatDurationMs = 60000 / activeBpm;
    const totalBeats = barsRef.current * 4;
    const loopDurationMs = totalBeats * beatDurationMs;
    const rawElapsed = Date.now() - startTimeRef.current;
    const elapsedInLoop = ((rawElapsed % loopDurationMs) + loopDurationMs) % loopDurationMs;
    startTimeRef.current = Date.now() - elapsedInLoop;

    updatedSequence.forEach((note) => {
      if (note.time >= loopDurationMs || note.time <= elapsedInLoop) return;
      const delay = note.time - elapsedInLoop;
      const timer = setTimeout(() => triggerScheduledNote(note), delay);
      timersRef.current.push(timer);
    });

    if (metronomeRef.current) {
      for (let i = 0; i < totalBeats; i++) {
        const beatTime = i * beatDurationMs;
        if (beatTime <= elapsedInLoop) continue;
        const beatTimer = setTimeout(() => playMetronomeClick(i % 4 === 0), beatTime - elapsedInLoop);
        timersRef.current.push(beatTimer);
      }
    }

    const remainingMs = Math.max(5, loopDurationMs - elapsedInLoop);
    const nextLoopTimer = setTimeout(() => {
      if (isLoopingRef.current || isRecordingRef.current) {
        startTimeRef.current = Date.now();
        runSequenceLoop();
      } else {
        setIsPlaying(false);
        setIsRecording(false);
      }
    }, remainingMs);
    timersRef.current.push(nextLoopTimer);
  };

  const commitSequence = (newSeq) => {
    sequenceRef.current = newSeq;
    setSequence(newSeq);
    if (isPlayingRef.current) rescheduleCurrentLoop(newSeq);
  };

  const applyHistorySnapshot = (snapshot) => {
    clearWarpRestartTimers();

    const nextPads = clonePads(snapshot.pads);
    const changedAudioIds = new Set(
      nextPads
        .filter((p) => {
          const cur = padsRef.current.find((cp) => cp.id === p.id);
          return !cur || cur.fichierAudio !== p.fichierAudio || !p.fichierAudio;
        })
        .map((p) => p.id)
    );

    if (changedAudioIds.size > 0) {
      stopVoicesMatching((v) => changedAudioIds.has(v.padId), true);
    }

    nextPads.forEach((pad) => {
      prevWarpSignaturesRef.current[pad.id] = getWarpSignature(pad);
    });

    padsRef.current = nextPads;
    setPads(nextPads);
    commitSequence(cloneSequence(snapshot.sequence));

    nextPads.forEach((pad) => {
      if (pad.fichierAudio && !audioBuffersRef.current[pad.fichierAudio]) {
        preloadAudioBuffer(pad.fichierAudio);
      }
    });
  };

  const handleUndo = () => {
    if (historyPastRef.current.length === 0) {
      flashStatus('RIEN À ANNULER');
      return;
    }
    lastUndoMetaRef.current = { key: null, time: 0 };
    const previous = historyPastRef.current.pop();
    historyFutureRef.current.push(createHistorySnapshot(previous.label));
    syncHistoryState();
    applyHistorySnapshot(previous);
    flashStatus(previous.label ? `↩ ANNULÉ : ${previous.label}` : '↩ UNDO');
  };

  const handleRedo = () => {
    if (historyFutureRef.current.length === 0) {
      flashStatus('RIEN À RÉTABLIR');
      return;
    }
    lastUndoMetaRef.current = { key: null, time: 0 };
    const next = historyFutureRef.current.pop();
    historyPastRef.current.push(createHistorySnapshot(next.label));
    syncHistoryState();
    applyHistorySnapshot(next);
    flashStatus(next.label ? `↪ RÉTABLI : ${next.label}` : '↪ REDO');
  };

  const stopVoice = (voice, smooth = false) => {
    if (!voice || voice.isStopping) return;
    voice.isStopping = true;
    const hasOtherActiveSamePad = activeVoicesRef.current.some(
      (v) => v !== voice && !v.isStopping && v.padId === voice.padId
    );
    if (!hasOtherActiveSamePad) {
      clearWarpRestartTimers(voice.padId);
    }
    try {
      if (smooth && voice.gainNode && audioCtxRef.current) {
        const now = audioCtxRef.current.currentTime;
        voice.gainNode.gain.cancelScheduledValues(now);
        voice.gainNode.gain.setValueAtTime(Math.max(0.0001, voice.gainNode.gain.value), now);
        voice.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.012);
        voice.source.stop(now + 0.014);
      } else {
        voice.source.stop();
        voice.source.disconnect();
      }
    } catch {
      // Déjà arrêté
    }
  };

  const stopVoicesMatching = (predicate, smooth = false) => {
    const keep = [];
    for (const voice of activeVoicesRef.current) {
      if (predicate(voice)) stopVoice(voice, smooth);
      else keep.push(voice);
    }
    activeVoicesRef.current = keep;
  };

  const eraseNotesForPad = (padId) => {
    const currentSeq = sequenceRef.current;
    let remaining;

    if (is16LevelsRef.current) {
      const activeSource = lastTouchedPadIdRef.current;
      remaining = currentSeq.filter(
        (n) => !(n.is16Levels && n.id === padId && n.sourcePadId === activeSource)
      );
      stopVoicesMatching((v) => v.is16Levels);
    } else {
      remaining = currentSeq.filter(
        (n) => !((!n.is16Levels && n.id === padId) || (n.is16Levels && n.sourcePadId === padId))
      );
      const padObj = padsRef.current.find((p) => p.id === padId);
      stopVoicesMatching(
        (v) =>
          (!v.is16Levels && v.padId === padId) ||
          (v.is16Levels && padObj && v.fichier === padObj.fichierAudio)
      );
    }

    const removedCount = currentSeq.length - remaining.length;
    if (removedCount > 0) {
      pushUndoSnapshot(null, 'ERASE');
      commitSequence(remaining);
      const padName = padsRef.current.find((p) => p.id === padId)?.nom || padId;
      flashStatus(`🧹 ERASE ${padName.toUpperCase()} (-${removedCount})`);
    } else {
      flashStatus('AUCUNE NOTE À EFFACER');
    }
  };

  const applyTimingCorrect = () => {
    const currentSeq = sequenceRef.current;
    if (currentSeq.length === 0) {
      flashStatus('SÉQUENCE VIDE');
      return;
    }

    const { positions, loopDurationMs, supportsSwing } = buildGridPositions(
      barsRef.current,
      bpmRef.current,
      tcDivisionRef.current,
      swingPercentRef.current
    );

    const seenKeys = new Set();
    const quantized = [];

    for (const note of currentSeq) {
      const sourceTime = note.rawTime !== undefined ? note.rawTime : note.time;
      const stepIdx = findNearestStep(sourceTime, positions, loopDurationMs);
      const snappedTime = positions[stepIdx];
      const pitchKey = note.semitoneOffset !== undefined ? `st${note.semitoneOffset}` : 'base';
      const dedupeKey = `${note.id}|${stepIdx}|${note.is16Levels ? note.sourcePadId : 'n'}|${pitchKey}`;

      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        quantized.push({ ...note, time: snappedTime, rawTime: sourceTime });
      }
    }

    quantized.sort((a, b) => a.time - b.time);
    pushUndoSnapshot(null, 'TC');
    commitSequence(quantized);
    const swingLabel = supportsSwing ? ` · SWING ${swingPercentRef.current}%` : '';
    flashStatus(`TC ${tcDivisionRef.current}${swingLabel}`);
  };

  const changeBpm = (newRawBpm) => {
    const nextBpm = Math.max(40, Math.min(240, Math.round(newRawBpm)));
    const oldBpm = bpmRef.current;
    if (nextBpm === oldBpm || Number.isNaN(nextBpm)) return;

    const ratio = oldBpm / nextBpm;
    const scaledSeq = sequenceRef.current.map((n) => ({
      ...n,
      time: n.time * ratio,
      rawTime: (n.rawTime !== undefined ? n.rawTime : n.time) * ratio,
    }));

    bpmRef.current = nextBpm;
    setBpm(nextBpm);
    sequenceRef.current = scaledSeq;
    setSequence(scaledSeq);

    if (isPlayingRef.current) {
      const oldLoopMs = (barsRef.current * 4 * 60000) / oldBpm;
      const newLoopMs = (barsRef.current * 4 * 60000) / nextBpm;
      const progress =
        ((((Date.now() - startTimeRef.current) % oldLoopMs) + oldLoopMs) % oldLoopMs) / oldLoopMs;
      startTimeRef.current = Date.now() - progress * newLoopMs;
      rescheduleCurrentLoop(scaledSeq, nextBpm);
    }
  };

  const changeBars = (nextBars) => {
    barsRef.current = nextBars;
    setBars(nextBars);
    if (activeBar >= nextBars) setActiveBar(nextBars - 1);
    if (isPlayingRef.current) {
      rescheduleCurrentLoop(sequenceRef.current);
    }
  };

  const toggleMetronome = () => {
    setIsMetronomeOn((prev) => {
      const next = !prev;
      metronomeRef.current = next;
      if (isPlayingRef.current) {
        rescheduleCurrentLoop(sequenceRef.current);
      }
      return next;
    });
  };

  const handleTapTempo = () => {
    const now = Date.now();
    setIsTapping(true);
    setTimeout(() => setIsTapping(false), 120);

    if (tapTimesRef.current.length > 0 && now - tapTimesRef.current[tapTimesRef.current.length - 1] > 2000) {
      tapTimesRef.current = [];
    }

    tapTimesRef.current.push(now);
    if (tapTimesRef.current.length > 4) tapTimesRef.current.shift();

    if (tapTimesRef.current.length >= 2) {
      let totalInterval = 0;
      for (let i = 1; i < tapTimesRef.current.length; i++) {
        totalInterval += tapTimesRef.current[i] - tapTimesRef.current[i - 1];
      }
      const averageInterval = totalInterval / (tapTimesRef.current.length - 1);
      changeBpm(Math.round(60000 / averageInterval));
    }
  };

  const copierPad = (padId) => {
    const idx = padsRef.current.findIndex((p) => p.id === padId);
    const pad = padsRef.current[idx];
    if (!pad || !pad.fichierAudio) {
      flashStatus('PAD VIDE — RIEN À COPIER');
      return;
    }

    const { id: _id, touche: _touche, ...copyableData } = pad;
    const clip = {
      sourceId: pad.id,
      sourceIndex: idx,
      sourceKey: pad.touche,
      data: { ...copyableData },
    };
    copiedPadRef.current = clip;
    setCopiedPadData(clip);
    flashStatus(`📋 COPIÉ : ${pad.nom.toUpperCase()} (P${idx + 1})`);
  };

  const couperPad = (padId) => {
    const idx = padsRef.current.findIndex((p) => p.id === padId);
    const pad = padsRef.current[idx];
    if (!pad || !pad.fichierAudio) {
      flashStatus('PAD DÉJÀ VIDE');
      return;
    }

    const oldUrl = pad.fichierAudio;
    pushUndoSnapshot(null, `SUPPR. ${pad.nom.toUpperCase()}`);

    const { id: _id, touche: _touche, ...copyableData } = pad;
    const clip = {
      sourceId: pad.id,
      sourceIndex: idx,
      sourceKey: pad.touche,
      data: { ...copyableData },
    };
    copiedPadRef.current = clip;
    setCopiedPadData(clip);

    clearWarpRestartTimers(padId);
    stopVoicesMatching((v) => v.padId === padId, true);

    const nextPads = padsRef.current.map((p, i) =>
      i === idx
        ? { ...p, ...PAD_DEFAULTS, nom: `Pad ${i + 1}`, fichierAudio: '' }
        : p
    );
    prevWarpSignaturesRef.current[padId] = getWarpSignature(nextPads[idx]);
    padsRef.current = nextPads;
    setPads(nextPads);
    releaseAudioUrl(oldUrl);

    flashStatus(`✂ SUPPRIMÉ : ${pad.nom.toUpperCase()} (P${idx + 1}) · Ctrl+Z annuler`);
  };

  const collerPad = (targetPadId) => {
    const clip = copiedPadRef.current;
    if (!clip) {
      flashStatus('RIEN EN MÉMOIRE — COPIE D’ABORD UN PAD');
      return;
    }
    const targetIdx = padsRef.current.findIndex((p) => p.id === targetPadId);
    if (targetIdx === -1) return;

    const oldUrl = padsRef.current[targetIdx].fichierAudio;
    pushUndoSnapshot(null, `COLLER ${clip.data.nom.toUpperCase()}`);

    clearWarpRestartTimers(targetPadId);
    stopVoicesMatching((v) => v.padId === targetPadId, true);
    prevWarpSignaturesRef.current[targetPadId] = getWarpSignature(clip.data);

    const nextPads = padsRef.current.map((pad, idx) =>
      idx === targetIdx
        ? {
            ...clip.data,
            id: pad.id,
            touche: pad.touche,
          }
        : pad
    );
    padsRef.current = nextPads;
    setPads(nextPads);
    releaseAudioUrl(oldUrl);
    setLastTouchedPadId(targetPadId);
    lastTouchedPadIdRef.current = targetPadId;

    setActivePadId(targetPadId);
    setTimeout(() => setActivePadId(null), 120);

    if (!isPlayingRef.current && clip.data.fichierAudio) {
      jouerFichierAudio(clip.data.fichierAudio, targetPadId, null, null, false, null);
    }

    const targetKey = nextPads[targetIdx].touche.toUpperCase();
    flashStatus(`📥 COLLÉ : ${clip.data.nom.toUpperCase()} → P${targetIdx + 1} (${targetKey})`);
  };

  const togglePasteMode = () => {
    if (!copiedPadRef.current) {
      flashStatus('COPIE D’ABORD UN PAD');
      return;
    }
    setIsPasteMode((prev) => {
      const next = !prev;
      isPasteModeRef.current = next;
      if (next) {
        isEraseLatchedRef.current = false;
        setIsEraseLatched(false);
        is16LevelsRef.current = false;
        setIs16LevelsOn(false);
        flashStatus(`📌 CLIQUE SUR UN PAD POUR COLLER « ${copiedPadRef.current.data.nom.toUpperCase()} »`);
      }
      return next;
    });
  };

  const clearClipboard = () => {
    const oldUrl = copiedPadRef.current?.data?.fichierAudio;
    copiedPadRef.current = null;
    setCopiedPadData(null);
    isPasteModeRef.current = false;
    setIsPasteMode(false);
    releaseAudioUrl(oldUrl);
    flashStatus('PRESSE-PAPIER VIDÉ');
  };

  const chargerFichiersSurPads = (startPadId, files) => {
    const startIndex = padsRef.current.findIndex((p) => p.id === startPadId);
    if (startIndex === -1 || files.length === 0) return;

    pushUndoSnapshot(null, 'IMPORT SAMPLE');

    const replacedUrls = new Set();
    const updatedPads = [...padsRef.current];
    files.forEach((file, index) => {
      const targetIndex = startIndex + index;
      if (targetIndex < updatedPads.length) {
        const targetPadId = updatedPads[targetIndex].id;
        if (updatedPads[targetIndex].fichierAudio) {
          replacedUrls.add(updatedPads[targetIndex].fichierAudio);
        }
        clearWarpRestartTimers(targetPadId);
        stopVoicesMatching((v) => v.padId === targetPadId, true);
        const newAudioUrl = URL.createObjectURL(file);
        const cleanName = file.name.replace(/\.[^/.]+$/, '').substring(0, 12);
        preloadAudioBuffer(newAudioUrl);
        updatedPads[targetIndex] = {
          ...updatedPads[targetIndex],
          ...PAD_DEFAULTS,
          nom: cleanName,
          fichierAudio: newAudioUrl,
        };
        prevWarpSignaturesRef.current[targetPadId] = getWarpSignature(updatedPads[targetIndex]);
      }
    });

    padsRef.current = updatedPads;
    setPads(updatedPads);
    replacedUrls.forEach(releaseAudioUrl);
  };

  const viderPad = (padId) => {
    const idx = padsRef.current.findIndex((p) => p.id === padId);
    const pad = padsRef.current[idx];
    if (!pad || !pad.fichierAudio) return;

    const oldUrl = pad.fichierAudio;
    pushUndoSnapshot(null, `SUPPR. ${pad.nom.toUpperCase()}`);

    clearWarpRestartTimers(padId);
    stopVoicesMatching((v) => v.padId === padId, true);

    const nextPads = padsRef.current.map((p, i) =>
      p.id === padId
        ? { ...p, ...PAD_DEFAULTS, nom: `Pad ${i + 1}`, fichierAudio: '' }
        : p
    );
    prevWarpSignaturesRef.current[padId] = getWarpSignature(nextPads[idx]);
    padsRef.current = nextPads;
    setPads(nextPads);
    releaseAudioUrl(oldUrl);
    flashStatus(`🗑 PAD VIDÉ : ${pad.nom.toUpperCase()} (P${idx + 1}) · Ctrl+Z annuler`);
  };

  const echangerPads = (sourceId, targetId) => {
    const sourceIndex = padsRef.current.findIndex((p) => p.id === sourceId);
    const targetIndex = padsRef.current.findIndex((p) => p.id === targetId);
    if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) return;

    pushUndoSnapshot(null, 'ÉCHANGE PADS');

    clearWarpRestartTimers(sourceId);
    clearWarpRestartTimers(targetId);
    stopVoicesMatching((v) => v.padId === sourceId || v.padId === targetId, true);

    const updatedPads = [...padsRef.current];
    const sourcePad = updatedPads[sourceIndex];
    const targetPad = updatedPads[targetIndex];
    const sourceKey = sourcePad.touche;
    const targetKey = targetPad.touche;
    const sourceIdVal = sourcePad.id;
    const targetIdVal = targetPad.id;

    updatedPads[sourceIndex] = {
      ...targetPad,
      id: sourceIdVal,
      touche: sourceKey,
      nom: targetPad.fichierAudio ? targetPad.nom : `Pad ${sourceIndex + 1}`,
    };
    updatedPads[targetIndex] = {
      ...sourcePad,
      id: targetIdVal,
      touche: targetKey,
      nom: sourcePad.fichierAudio ? sourcePad.nom : `Pad ${targetIndex + 1}`,
    };

    prevWarpSignaturesRef.current[sourceIdVal] = getWarpSignature(updatedPads[sourceIndex]);
    prevWarpSignaturesRef.current[targetIdVal] = getWarpSignature(updatedPads[targetIndex]);
    padsRef.current = updatedPads;
    setPads(updatedPads);
  };

  const modifierOptionPad = (padId, patch, coalesceKey = null, label = '') => {
    pushUndoSnapshot(coalesceKey, label);
    const nextPads = padsRef.current.map((pad) =>
      pad.id === padId ? { ...pad, ...patch } : pad
    );
    padsRef.current = nextPads;
    setPads(nextPads);
  };

  const resetPadTune = (padId) => {
    const padObj = padsRef.current.find((p) => p.id === padId);
    modifierOptionPad(
      padId,
      {
        semiTune: 0,
        fineTune: 0,
        ...(padObj?.warpMode === 'PITCH' ? { warpSync: 'OFF', warpPercent: 100 } : {}),
      },
      null,
      'RESET TUNE'
    );
  };

  const playMetronomeClick = (isFirstBeat = false) => {
    try {
      const ctx = getAudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(getMasterInput(ctx));
      osc.frequency.value = isFirstBeat ? 1000 : 600;
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.5, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.05);
    } catch (e) {
      console.log('AudioContext non supporté', e);
    }
  };

  const jouerFichierAudio = async (
    fichier,
    padId,
    overridePitch = null,
    overrideVolume = null,
    is16LevelsNote = false,
    sourcePadId = null,
    overrideTrim = null,
    startProgressOverride = 0,
    semitoneOffset = undefined
  ) => {
    if (!fichier) return null;

    const ctx = getAudioContext();
    let baseBuffer = audioBuffersRef.current[fichier];
    if (!baseBuffer) {
      await preloadAudioBuffer(fichier);
      baseBuffer = audioBuffersRef.current[fichier];
      if (!baseBuffer) return null;
    }

    const refPadId = is16LevelsNote && sourcePadId ? sourcePadId : padId;
    const padInfo = padsRef.current.find((p) => p.id === refPadId);

    const activeMuteGroup =
      overrideTrim?.muteGroup ??
      (padInfo?.muteGroup && padInfo.muteGroup !== 'OFF' ? padInfo.muteGroup : null);
    const polyMode = is16LevelsNote ? 'MONO' : overrideTrim?.polyMode ?? padInfo?.polyMode ?? 'MONO';

    if (is16LevelsNote) {
      stopVoicesMatching((v) => v.is16Levels || v.padId === sourcePadId, true);
    } else {
      stopVoicesMatching((v) => v.is16Levels && v.fichier === fichier, true);
      if (polyMode === 'MONO' || startProgressOverride > 0) {
        stopVoicesMatching((v) => !v.is16Levels && v.padId === refPadId, true);
      }
    }

    if (activeMuteGroup) {
      stopVoicesMatching((v) => v.muteGroup === activeMuteGroup, true);
    }

    const trimStart = overrideTrim?.trimStart ?? padInfo?.trimStart ?? 0;
    const trimEnd = overrideTrim?.trimEnd ?? padInfo?.trimEnd ?? 1;
    const isForcedOneShot = !!overrideTrim?.playMode;
    const playMode = overrideTrim?.playMode ?? padInfo?.playMode ?? 'ONE_SHOT';

    const warpMode = padInfo?.warpMode ?? 'TIME_STRETCH';
    const stretchFactor = computeStretchFactor(padInfo, baseBuffer, bpmRef.current);
    const useTimeStretch =
      !overrideTrim &&
      warpMode === 'TIME_STRETCH' &&
      padInfo?.warpSync !== 'OFF' &&
      Math.abs(stretchFactor - 1) >= 0.01;

    let playBuffer = baseBuffer;
    let totalBufDur = Math.max(0.005, (trimEnd - trimStart) * baseBuffer.duration);
    let baseOffsetSec = Math.max(0, Math.min(baseBuffer.duration - 0.005, trimStart * baseBuffer.duration));
    let isStretched = false;

    if (useTimeStretch) {
      const cacheKey = `${fichier}|${trimStart.toFixed(3)}|${trimEnd.toFixed(3)}|${stretchFactor.toFixed(2)}`;
      let stretched = stretchCacheRef.current.get(cacheKey);
      if (!stretched) {
        stretched = createTimeStretchedBuffer(ctx, baseBuffer, trimStart, trimEnd, stretchFactor);
        if (stretched) {
          if (stretchCacheRef.current.size >= MAX_STRETCH_CACHE) {
            const firstKey = stretchCacheRef.current.keys().next().value;
            stretchCacheRef.current.delete(firstKey);
          }
          stretchCacheRef.current.set(cacheKey, stretched);
        }
      }
      if (stretched) {
        playBuffer = stretched;
        baseOffsetSec = 0;
        totalBufDur = stretched.duration;
        isStretched = true;
      }
    }

    const clampedProgress = Math.max(0, Math.min(0.97, startProgressOverride));
    const offsetSec = baseOffsetSec + clampedProgress * totalBufDur;
    const durationSec = Math.max(0.005, totalBufDur * (1 - clampedProgress));

    const source = ctx.createBufferSource();
    source.buffer = playBuffer;

    const stereoPathGain = ctx.createGain();
    const monoDownmix = ctx.createGain();
    monoDownmix.channelCount = 1;
    monoDownmix.channelCountMode = 'explicit';
    monoDownmix.channelInterpretation = 'speakers';
    const monoPathGain = ctx.createGain();
    const preFilterBus = ctx.createGain();

    source.connect(stereoPathGain);
    stereoPathGain.connect(preFilterBus);
    source.connect(monoDownmix);
    monoDownmix.connect(monoPathGain);
    monoPathGain.connect(preFilterBus);

    const filterDryGain = ctx.createGain();
    const f1 = ctx.createBiquadFilter();
    const f2 = ctx.createBiquadFilter();
    const f1OutGain = ctx.createGain();
    const f2OutGain = ctx.createGain();
    const classicShaper = ctx.createWaveShaper();
    classicShaper.curve = CLASSIC_DRIVE_CURVE;
    classicShaper.oversample = '2x';
    const classicOutGain = ctx.createGain();
    const postFilterBus = ctx.createGain();

    preFilterBus.connect(filterDryGain);
    filterDryGain.connect(postFilterBus);

    preFilterBus.connect(f1);
    f1.connect(f1OutGain);
    f1OutGain.connect(postFilterBus);

    f1.connect(f2);
    f2.connect(f2OutGain);
    f2OutGain.connect(postFilterBus);

    f1.connect(classicShaper);
    classicShaper.connect(classicOutGain);
    classicOutGain.connect(postFilterBus);

    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    const gainNode = ctx.createGain();

    if (panner) {
      postFilterBus.connect(panner);
      panner.connect(gainNode);
    } else {
      postFilterBus.connect(gainNode);
    }
    gainNode.connect(getMasterInput(ctx));

    const delaySec =
      startProgressOverride > 0 ? 0 : ((padInfo?.offsetPercent ?? 0) / 100) * MAX_OFFSET_SEC;
    const startAt = ctx.currentTime + delaySec;

    const pitchInfo = getPadPitchInfo(padInfo, baseBuffer, bpmRef.current);
    let initialRate =
      overridePitch !== null
        ? overridePitch
        : is16LevelsNote && semitoneOffset !== undefined
        ? pitchInfo.rate * Math.pow(2, semitoneOffset / 12)
        : pitchInfo.rate;
    initialRate = Math.max(0.125, Math.min(8, initialRate));

    const voiceRecord = {
      source,
      stereoPathGain,
      monoPathGain,
      filterDryGain,
      f1,
      f2,
      f1OutGain,
      f2OutGain,
      classicOutGain,
      panner,
      gainNode,
      padId: refPadId,
      triggerPadId: padId,
      fichier,
      playMode,
      isForcedOneShot,
      isForcedSlice: !!overrideTrim,
      muteGroup: activeMuteGroup,
      is16Levels: is16LevelsNote,
      semitoneOffset,
      isStretched,
      startOffsetSec: baseOffsetSec,
      totalBufDur,
      playedBufSec: clampedProgress * totalBufDur,
      segStartCtx: startAt,
      currentRate: initialRate,
      isStopping: false,
    };

    const isMono = (padInfo?.channelMode ?? 'STEREO') === 'MONO';
    stereoPathGain.gain.setValueAtTime(isMono ? 0 : 1, ctx.currentTime);
    monoPathGain.gain.setValueAtTime(isMono ? 1 : 0, ctx.currentTime);
    applyFilterParamsToVoice(voiceRecord, padInfo, ctx.currentTime, true);
    if (panner) {
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, (padInfo?.pan ?? 0) / 50)), ctx.currentTime);
    }
    const baseVol =
      overrideVolume !== null
        ? overrideVolume
        : fullLevelRef.current
        ? 1
        : padInfo
        ? padInfo.volume
        : 1;
    gainNode.gain.setValueAtTime(baseVol, ctx.currentTime);
    source.playbackRate.setValueAtTime(initialRate, ctx.currentTime);

    activeVoicesRef.current.push(voiceRecord);

    auditionPlaybackRef.current = {
      voiceRef: voiceRecord,
      padId: refPadId,
      fichier,
      startTimeCtx: startAt,
      offsetSec,
      durationSec,
      totalDurationSec: totalBufDur,
      playedSoFarSec: clampedProgress * totalBufDur,
      rate: initialRate,
      isStretched,
      trimStart,
      trimEnd,
    };

    source.onended = () => {
      activeVoicesRef.current = activeVoicesRef.current.filter((v) => v.source !== source);
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // ignore
      }
    };

    source.start(startAt, offsetSec, durationSec);
    return voiceRecord;
  };

  const ajouterSon = (nom, fichier, id) => {
    let targetFile = fichier;
    let targetName = nom;
    let semitoneOffset;
    const effectiveVolume = fullLevelRef.current ? 1 : null;

    if (is16LevelsRef.current) {
      const sourcePad = padsRef.current.find((p) => p.id === lastTouchedPadIdRef.current);
      const clickedIndex = padsRef.current.findIndex((p) => p.id === id);

      if (sourcePad && sourcePad.fichierAudio && clickedIndex !== -1) {
        targetFile = sourcePad.fichierAudio;
        targetName = sourcePad.nom;
        semitoneOffset = clickedIndex - 7;
      }
    } else if (id) {
      lastTouchedPadIdRef.current = id;
      setLastTouchedPadId(id);
    }

    if (!targetFile) return;
    jouerFichierAudio(
      targetFile,
      id,
      null,
      effectiveVolume,
      is16LevelsRef.current,
      is16LevelsRef.current ? lastTouchedPadIdRef.current : null,
      null,
      0,
      semitoneOffset
    );

    if (id) {
      setActivePadId(id);
      setTimeout(() => setActivePadId(null), 90);
    }

    if (isRecordingRef.current) {
      if (!hasSavedRecSnapshotRef.current) {
        pushUndoSnapshot(null, 'REC');
        hasSavedRecSnapshotRef.current = true;
      }

      const { positions, loopDurationMs } = buildGridPositions(
        barsRef.current,
        bpmRef.current,
        tcDivisionRef.current,
        swingPercentRef.current
      );
      const rawElapsed = Date.now() - startTimeRef.current;
      const rawTime = ((rawElapsed % loopDurationMs) + loopDurationMs) % loopDurationMs;
      const finalTime = isInputQuantizeRef.current
        ? positions[findNearestStep(rawTime, positions, loopDurationMs)]
        : rawTime;

      const uid = ++noteUidCounterRef.current;
      const newNote = {
        uid,
        nom: targetName,
        fichier: targetFile,
        id,
        time: finalTime,
        rawTime,
        semitoneOffset: is16LevelsRef.current ? semitoneOffset : undefined,
        customVolume: effectiveVolume,
        is16Levels: is16LevelsRef.current,
        sourcePadId: is16LevelsRef.current ? lastTouchedPadIdRef.current : null,
        noteDurationMs: null,
      };

      const refPadId = is16LevelsRef.current ? lastTouchedPadIdRef.current : id;
      const padInfo = padsRef.current.find((p) => p.id === refPadId);
      if (padInfo?.playMode === 'NOTE_ON') {
        activeNoteOnRecordRef.current[id] = { uid, downTime: Date.now() };
      }

      const nextSeq = [...sequenceRef.current, newNote];
      sequenceRef.current = nextSeq;
      setSequence(nextSeq);
    }
  };

  const startRepeatInterval = (padId) => {
    if (repeatTimersRef.current[padId]) {
      clearInterval(repeatTimersRef.current[padId]);
    }
    const intervalMs = Math.max(25, 60000 / (bpmRef.current * repeatDivisionRef.current));
    repeatTimersRef.current[padId] = setInterval(() => {
      if (isEraseLatchedRef.current || isEraseKeyHeldRef.current || isPasteModeRef.current) return;
      const livePad = padsRef.current.find((p) => p.id === padId);
      if (livePad) {
        ajouterSon(livePad.nom, livePad.fichierAudio, livePad.id);
      }
    }, intervalMs);
  };

  const handlePadDown = (nom, fichier, id, shiftKey = false) => {
    if (shiftKey) {
      const padIndex = padsRef.current.findIndex((pad) => pad.id === id);
      if (padIndex !== -1) keyboardActionsRef.current.runShiftAction?.(padIndex);
      return;
    }

    if (isEraseLatchedRef.current || isEraseKeyHeldRef.current) {
      eraseNotesForPad(id);
      return;
    }

    if (isPasteModeRef.current) {
      collerPad(id);
      return;
    }

    ajouterSon(nom, fichier, id);

    if (noteRepeatRef.current) {
      startRepeatInterval(id);
    }
  };

  const handlePadUp = (id) => {
    if (repeatTimersRef.current[id]) {
      clearInterval(repeatTimersRef.current[id]);
      delete repeatTimersRef.current[id];
    }

    stopVoicesMatching(
      (v) =>
        v.playMode === 'NOTE_ON' &&
        (is16LevelsRef.current ? v.is16Levels : v.triggerPadId === id && !v.is16Levels),
      true
    );

    const recNote = activeNoteOnRecordRef.current[id];
    if (recNote) {
      const heldMs = Math.max(40, Date.now() - recNote.downTime);
      delete activeNoteOnRecordRef.current[id];
      const updated = sequenceRef.current.map((n) =>
        n.uid === recNote.uid ? { ...n, noteDurationMs: heldMs } : n
      );
      sequenceRef.current = updated;
      setSequence(updated);
    }
  };

  const stopAllNoteRepeats = () => {
    Object.values(repeatTimersRef.current).forEach(clearInterval);
    repeatTimersRef.current = {};
  };

  const runSequenceLoop = () => {
    clearScheduledTimers();

    const beatDurationMs = 60000 / bpmRef.current;
    const totalBeats = barsRef.current * 4;
    const loopDurationMs = totalBeats * beatDurationMs;

    sequenceRef.current.forEach((note) => {
      if (note.time >= loopDurationMs) return;
      const timer = setTimeout(() => triggerScheduledNote(note), note.time);
      timersRef.current.push(timer);
    });

    if (metronomeRef.current) {
      for (let i = 0; i < totalBeats; i++) {
        const beatTimer = setTimeout(() => playMetronomeClick(i % 4 === 0), i * beatDurationMs);
        timersRef.current.push(beatTimer);
      }
    }

    const nextLoopTimer = setTimeout(() => {
      if (isLoopingRef.current || isRecordingRef.current) {
        startTimeRef.current = Date.now();
        runSequenceLoop();
      } else {
        setIsPlaying(false);
        setIsRecording(false);
      }
    }, loopDurationMs);
    timersRef.current.push(nextLoopTimer);
  };

  const playSequence = () => {
    if (isPlayingRef.current) {
      stopSequence();
      return;
    }
    setIsPlaying(true);
    isPlayingRef.current = true;
    startTimeRef.current = Date.now();
    runSequenceLoop();
  };

  const stopSequence = () => {
    setIsPlaying(false);
    isPlayingRef.current = false;
    setIsRecording(false);
    isRecordingRef.current = false;
    setIsCounting(false);
    isCountingRef.current = false;
    setIsAuditioningChop(false);
    hasSavedRecSnapshotRef.current = false;
    activeNoteOnRecordRef.current = {};
    auditionPlaybackRef.current = null;
    clearWarpRestartTimers();
    stopAllNoteRepeats();
    clearScheduledTimers();
    stopVoicesMatching(() => true, false);
  };

  const toggleRec = () => {
    if (isPlayingRef.current || isCountingRef.current) {
      stopSequence();
      return;
    }

    hasSavedRecSnapshotRef.current = false;

    if (countInBeatsRef.current > 0) {
      setIsCounting(true);
      isCountingRef.current = true;
      let beatsLeft = countInBeatsRef.current;
      setCountdownDisplay(beatsLeft);
      playMetronomeClick(true);

      const beatDurationMs = 60000 / bpmRef.current;
      const intervalId = setInterval(() => {
        beatsLeft--;
        if (beatsLeft > 0) {
          setCountdownDisplay(beatsLeft);
          playMetronomeClick(false);
        } else {
          clearInterval(intervalId);
          setIsCounting(false);
          isCountingRef.current = false;
          setIsRecording(true);
          isRecordingRef.current = true;
          playSequence();
        }
      }, beatDurationMs);

      timersRef.current.push(intervalId);
    } else {
      setIsRecording(true);
      isRecordingRef.current = true;
      playSequence();
    }
  };

  const downloadRecording = (recording) => {
    const url = URL.createObjectURL(recording.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = recording.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const removeRecording = async (id) => {
    const recording = savedRecordings.find((item) => item.id === id);
    if (!recording) return;
    try {
      if (recording.isStored) await deleteRecording(id);
      setSavedRecordings((current) => current.filter((recording) => recording.id !== id));
      setRecordingError('');
    } catch (error) {
      setRecordingError(`Suppression impossible : ${error.message}`);
    }
  };

  const startAudioRecording = () => {
    if (isAudioRecording || isSavingRecording) return;
    setRecordingError('');

    let tap;
    try {
      const Recorder = window.MediaRecorder;
      if (typeof Recorder !== 'function') {
        throw new Error('L’enregistrement audio n’est pas pris en charge par ce navigateur.');
      }

      getAudioContext();
      tap = masterBus.createRecordingStream();
      const formats = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
      const mimeType = formats.find(
        (format) => typeof Recorder.isTypeSupported === 'function' && Recorder.isTypeSupported(format)
      );
      const recorder = mimeType
        ? new Recorder(tap.stream, { mimeType })
        : new Recorder(tap.stream);

      recordingChunksRef.current = [];
      recordingTapRef.current = tap;
      mediaRecorderRef.current = recorder;

      recorder.onstart = () => {
        recordingStartedAtRef.current = Date.now();
      };
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data);
      };
      recorder.onerror = (event) => {
        const message = event.error?.message || 'Erreur pendant la capture audio.';
        recorder.onstop = null;
        recordingChunksRef.current = [];
        if (recorder.state !== 'inactive') recorder.stop();
        tap.disconnect();
        recordingTapRef.current = null;
        mediaRecorderRef.current = null;
        setIsAudioRecording(false);
        setRecordingError(message);
      };
      recorder.onstop = async () => {
        const chunks = recordingChunksRef.current;
        recordingChunksRef.current = [];
        tap.disconnect();
        recordingTapRef.current = null;
        mediaRecorderRef.current = null;
        setIsAudioRecording(false);

        const type = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type });
        if (!blob.size) {
          setRecordingError('Aucun son capturé. Lance la séquence ou joue un pad avant d’enregistrer.');
          return;
        }

        const extension = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const id =
          typeof window.crypto?.randomUUID === 'function'
            ? window.crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const recording = {
          id,
          name: `Mini-MPC_${timestamp}.${extension}`,
          blob,
          mimeType: type,
          createdAt: Date.now(),
          durationMs: Date.now() - recordingStartedAtRef.current,
          isStored: false,
        };

        setSavedRecordings((current) => [recording, ...current]);
        setIsSavingRecording(true);
        try {
          await saveRecording(recording);
          setSavedRecordings((current) =>
            current.map((item) => (item.id === id ? { ...item, isStored: true } : item))
          );
          setRecordingError('');
          flashStatus('ENREGISTREMENT SAUVEGARDÉ DANS LA MÉMOIRE MPC');
        } catch (error) {
          setRecordingError(
            `Mémoire locale indisponible : ${error.message}. La prise reste téléchargeable tant que cette page est ouverte.`
          );
        } finally {
          setIsSavingRecording(false);
        }
      };

      recorder.start(250);
      setIsAudioRecording(true);
    } catch (error) {
      tap?.disconnect();
      recordingTapRef.current = null;
      mediaRecorderRef.current = null;
      setIsAudioRecording(false);
      setRecordingError(error.message || 'Impossible de démarrer l’enregistrement audio.');
    }
  };

  const stopAudioRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    try {
      recorder.stop();
    } catch (error) {
      setRecordingError(error.message || 'Impossible d’arrêter l’enregistrement audio.');
    }
  };

  const clearSequence = () => {
    if (sequenceRef.current.length === 0) return;
    pushUndoSnapshot(null, 'CLEAR SÉQUENCE');
    commitSequence([]);
    flashStatus('🗑 SÉQUENCE EFFACÉE');
  };

  const auditionSelectedSample = (forManualChop = false) => {
    const pad = padsRef.current.find((p) => p.id === lastTouchedPadIdRef.current);
    if (!pad || !pad.fichierAudio) {
      flashStatus('AUCUN SAMPLE SUR CE PAD');
      return;
    }
    if (forManualChop) {
      setIsAuditioningChop(true);
      isAuditioningChopRef.current = true;
    }
    jouerFichierAudio(pad.fichierAudio, pad.id, null, null, false, null, {
      trimStart: pad.trimStart ?? 0,
      trimEnd: pad.trimEnd ?? 1,
      playMode: 'ONE_SHOT',
    });
  };

  const handleToggleGridCell = (padId, stepIndex) => {
    const { positions, loopDurationMs } = buildGridPositions(
      barsRef.current,
      bpmRef.current,
      tcDivisionRef.current,
      swingPercentRef.current
    );

    const existing = sequenceRef.current.filter(
      (n) => getNoteRowPadId(n) === padId && findNearestStep(n.time, positions, loopDurationMs) === stepIndex
    );

    if (existing.length > 0) {
      const idsToRemove = new Set(existing.map((n) => n.uid));
      pushUndoSnapshot(null, 'NOTE GRILLE');
      commitSequence(sequenceRef.current.filter((n) => !idsToRemove.has(n.uid)));
      return;
    }

    const pad = padsRef.current.find((p) => p.id === padId);
    if (!pad || !pad.fichierAudio) {
      flashStatus('PAD VIDE — DÉPOSE UN SON');
      return;
    }

    const stepTime = positions[stepIndex];
    const effectiveVolume = fullLevelRef.current ? 1 : null;
    const newNote = {
      uid: ++noteUidCounterRef.current,
      nom: pad.nom,
      fichier: pad.fichierAudio,
      id: pad.id,
      time: stepTime,
      rawTime: stepTime,
      customVolume: effectiveVolume,
      is16Levels: false,
      sourcePadId: null,
      noteDurationMs: null,
    };

    pushUndoSnapshot(null, 'NOTE GRILLE');
    jouerFichierAudio(pad.fichierAudio, pad.id, null, effectiveVolume, false, null);
    commitSequence([...sequenceRef.current, newNote]);
  };

  const handleGridNoteDragStart = (e, note, sourceRowPadId, sourceStepIndex) => {
    e.stopPropagation();
    const payload = { uid: note.uid, sourceRowPadId, sourceStepIndex };
    e.dataTransfer.setData('application/x-mpc-grid-note', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
    setDraggedCellKey(`${sourceRowPadId}-${sourceStepIndex}`);
  };

  const handleGridCellDragOver = (e, targetCellKey) => {
    if (!e.dataTransfer.types.includes('application/x-mpc-grid-note')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverCellKey !== targetCellKey) setDragOverCellKey(targetCellKey);
  };

  const handleGridCellDrop = (e, targetPadId, targetStepIndex) => {
    const rawPayload = e.dataTransfer.getData('application/x-mpc-grid-note');
    setDraggedCellKey(null);
    setDragOverCellKey(null);
    if (!rawPayload) return;

    e.preventDefault();
    e.stopPropagation();

    let payload;
    try {
      payload = JSON.parse(rawPayload);
    } catch {
      return;
    }

    if (payload.sourceRowPadId === targetPadId && payload.sourceStepIndex === targetStepIndex) return;

    const noteToMove = sequenceRef.current.find((n) => n.uid === payload.uid);
    if (!noteToMove) return;

    const targetPad = padsRef.current.find((p) => p.id === targetPadId);
    if (!targetPad || !targetPad.fichierAudio) {
      flashStatus('CIBLE VIDE — DÉPOSE UN SON');
      return;
    }

    const { positions } = buildGridPositions(
      barsRef.current,
      bpmRef.current,
      tcDivisionRef.current,
      swingPercentRef.current
    );
    const targetTime = positions[targetStepIndex];

    const updatedNote =
      payload.sourceRowPadId === targetPadId
        ? { ...noteToMove, time: targetTime, rawTime: targetTime }
        : {
            ...noteToMove,
            id: targetPad.id,
            nom: targetPad.nom,
            fichier: targetPad.fichierAudio,
            time: targetTime,
            rawTime: targetTime,
            is16Levels: false,
            sourcePadId: null,
            semitoneOffset: undefined,
          };

    pushUndoSnapshot(null, 'DÉPLACEMENT NOTE');
    const nextSeq = sequenceRef.current.map((n) => (n.uid === noteToMove.uid ? updatedNote : n));
    jouerFichierAudio(
      updatedNote.fichier,
      updatedNote.id,
      null,
      updatedNote.customVolume ?? null,
      !!updatedNote.is16Levels,
      updatedNote.sourcePadId || null,
      null,
      0,
      updatedNote.semitoneOffset
    );
    commitSequence(nextSeq);
  };

  const navigateToScreen = (screen) => {
    setCurrentScreen(screen);
    setIsSampleEditOpen(screen === 'sample');
    setIsGridOpen(screen === 'grid');
  };

  const toggleSampleScreen = () => {
    navigateToScreen(isSampleEditOpen ? 'screen' : 'sample');
  };

  const toggleGridScreen = () => {
    navigateToScreen(isGridOpen ? 'screen' : 'grid');
  };

  const toggleErase = () => {
    setIsEraseLatched((prev) => {
      const next = !prev;
      isEraseLatchedRef.current = next;
      if (next) {
        isPasteModeRef.current = false;
        setIsPasteMode(false);
      }
      return next;
    });
  };

  const toggleNoteRepeat = () => {
    setIsNoteRepeatOn((prev) => {
      const next = !prev;
      noteRepeatRef.current = next;
      if (!next) stopAllNoteRepeats();
      return next;
    });
  };

  const toggleFullLevel = () => setIsFullLevelOn((prev) => !prev);

  const toggle16Levels = () => {
    setIs16LevelsOn((prev) => {
      const next = !prev;
      is16LevelsRef.current = next;
      if (next) {
        isPasteModeRef.current = false;
        setIsPasteMode(false);
      }
      return next;
    });
  };

  const toggleLoop = () => {
    setIsLooping((prev) => {
      isLoopingRef.current = !prev;
      return !prev;
    });
  };

  const screenIds = ['screen', 'sample', 'grid', 'mix', 'master'];
  const keyboardActions = {
    layoutMode,
    navigateBy: (direction) => {
      if (layoutMode !== 'focus') return;
      const index = screenIds.indexOf(currentScreen);
      navigateToScreen(screenIds[(index + direction + screenIds.length) % screenIds.length]);
    },
    runShiftAction: (index) => {
      const actions = [
        toggleSampleScreen,
        handleUndo,
        handleRedo,
        toggleErase,
        applyTimingCorrect,
        toggleGridScreen,
        clearSequence,
        toggleMetronome,
        handleTapTempo,
        toggleNoteRepeat,
        toggleFullLevel,
        toggle16Levels,
        toggleLoop,
        stopSequence,
        playSequence,
        toggleRec,
      ];
      actions[index]?.();
    },
    handleUndo,
    handleRedo,
    couperPad,
    copierPad,
    collerPad,
    flashStatus,
    updatePadTrim,
    dropManualMarkerAtPlayhead,
    stopSequence,
    playSequence,
    toggleRec,
    toggleLoop,
    handleTapTempo,
    toggleFullLevel,
    toggle16Levels,
    applyTimingCorrect,
    toggleGridScreen,
    toggleSampleScreen,
    auditionSelectedSample,
    handlePadDown,
    handlePadUp,
    stopAllNoteRepeats,
  };

  useEffect(() => {
    keyboardActionsRef.current = keyboardActions;
  });

  useEffect(() => {
    const handleKeyDown = (e) => {
      const actions = keyboardActionsRef.current;
      if (e.key === 'Shift') {
        setIsShiftHeld(true);
        return;
      }
      const targetTag = e.target.tagName;
      const targetType = (e.target.type || '').toLowerCase();
      const isTextField =
        targetTag === 'TEXTAREA' ||
        targetTag === 'SELECT' ||
        (targetTag === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(targetType));

      if (isTextField) return;

      if (e.ctrlKey || e.metaKey) {
        if (
          actions.layoutMode === 'focus' &&
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
        ) {
          e.preventDefault();
          actions.navigateBy(e.key === 'ArrowRight' ? 1 : -1);
          return;
        }
        const lower = e.key.toLowerCase();
        if (lower === 'z' && !e.shiftKey) {
          e.preventDefault();
          actions.handleUndo();
          return;
        }
        if ((lower === 'z' && e.shiftKey) || lower === 'y') {
          e.preventDefault();
          actions.handleRedo();
          return;
        }
        if (lower === 'x' && !e.shiftKey) {
          const selectedText = window.getSelection?.()?.toString();
          if (!selectedText && !e.repeat) {
            e.preventDefault();
            actions.couperPad(lastTouchedPadIdRef.current);
          }
          return;
        }
        if (lower === 'c' && !e.shiftKey) {
          const selectedText = window.getSelection?.()?.toString();
          if (!selectedText && !e.repeat) {
            e.preventDefault();
            actions.copierPad(lastTouchedPadIdRef.current);
          }
          return;
        }
        if (lower === 'v' && !e.shiftKey) {
          if (!e.repeat) {
            e.preventDefault();
            actions.collerPad(lastTouchedPadIdRef.current);
          }
          return;
        }
        return;
      }

      if (
        targetTag === 'INPUT' &&
        targetType === 'range' &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        return;
      }

      if (e.key === 'Escape' && isPasteModeRef.current) {
        e.preventDefault();
        isPasteModeRef.current = false;
        setIsPasteMode(false);
        actions.flashStatus('MODE COLLER DÉSACTIVÉ');
        return;
      }

      if (isSampleEditOpenRef.current && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const pad = padsRef.current.find((p) => p.id === lastTouchedPadIdRef.current);
        if (!pad) return;
        const delta = e.key === 'ArrowRight' ? 0.005 : -0.005;
        if (e.shiftKey) actions.updatePadTrim(pad.id, pad.trimStart ?? 0, (pad.trimEnd ?? 1) + delta);
        else actions.updatePadTrim(pad.id, (pad.trimStart ?? 0) + delta, pad.trimEnd ?? 1);
        return;
      }

      if (e.repeat) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (
          isSampleEditOpenRef.current &&
          sampleEditTabRef.current === 'CHOP' &&
          chopModeRef.current === 'MANUAL' &&
          isAuditioningChopRef.current
        ) {
          actions.dropManualMarkerAtPlayhead();
          return;
        }
        if (isPlayingRef.current || isCountingRef.current) actions.stopSequence();
        else actions.playSequence();
        return;
      }
      if (e.code === 'Enter') { e.preventDefault(); actions.toggleRec(); return; }
      if (e.code === 'Backspace') { e.preventDefault(); actions.toggleLoop(); return; }

      const key = e.key.toLowerCase();
      if (key === 't') { e.preventDefault(); actions.handleTapTempo(); return; }
      if (key === 'l') { e.preventDefault(); actions.toggleFullLevel(); return; }
      if (key === 'm') { e.preventDefault(); actions.toggle16Levels(); return; }
      if (key === 'u') { e.preventDefault(); actions.handleUndo(); return; }
      if (key === 'y') { e.preventDefault(); actions.handleRedo(); return; }
      if (key === 'b') { e.preventDefault(); isEraseKeyHeldRef.current = true; setIsEraseKeyHeld(true); return; }
      if (key === 'o') { e.preventDefault(); actions.applyTimingCorrect(); return; }
      if (key === 'i') {
        e.preventDefault();
        actions.toggleGridScreen();
        return;
      }
      if (key === 'n') {
        e.preventDefault();
        actions.toggleSampleScreen();
        return;
      }
      if (key === 'p') {
        e.preventDefault();
        actions.auditionSelectedSample(
          isSampleEditOpenRef.current &&
            sampleEditTabRef.current === 'CHOP' &&
            chopModeRef.current === 'MANUAL'
        );
        return;
      }

      const padTrouve = padsRef.current.find((p) => p.touche === key);
      if (padTrouve) {
        if (!e.shiftKey) keyboardPadPressesRef.current.add(key);
        actions.handlePadDown(padTrouve.nom, padTrouve.fichierAudio, padTrouve.id, e.shiftKey);
      }
    };

    const handleKeyUp = (e) => {
      if (e.key === 'Shift') {
        setIsShiftHeld(false);
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'b') {
        isEraseKeyHeldRef.current = false;
        setIsEraseKeyHeld(false);
        return;
      }
      const padTrouve = padsRef.current.find((p) => p.touche === key);
      if (padTrouve && keyboardPadPressesRef.current.delete(key)) {
        keyboardActionsRef.current.handlePadUp(padTrouve.id);
      }
    };

    const handleBlur = () => {
      setIsShiftHeld(false);
      keyboardActionsRef.current.stopAllNoteRepeats();
      isEraseKeyHeldRef.current = false;
      setIsEraseKeyHeld(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  useEffect(() => {
    return () => {
      clearWarpRestartTimers();
      stopAllNoteRepeats();
      clearScheduledTimers();
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
      auditionPlaybackRef.current = null;
      stopVoicesMatching(() => true, false);
      activeVoicesRef.current = [];
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        recorder.onstart = null;
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      recordingTapRef.current?.disconnect();
      recordingTapRef.current = null;
      mediaRecorderRef.current = null;
      revokeAllTrackedBlobUrls();
      stretchCacheRef.current.clear();
      audioBuffersRef.current = {};
      pendingAudioLoadsRef.current = {};

      masterBus.detach?.();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    };
  }, []);

  const isEraseActive = isEraseLatched || isEraseKeyHeld;

  const gridInfo = buildGridPositions(bars, bpm, tcDivision, swingPercent);
  const safeActiveBar = Math.min(activeBar, bars - 1);
  const barStartStep = safeActiveBar * gridInfo.stepsPerBar;
  const visibleStepIndices = Array.from({ length: gridInfo.stepsPerBar }, (_, i) => barStartStep + i);

  const cellMap = {};
  sequence.forEach((note) => {
    const rowPadId = getNoteRowPadId(note);
    const stepIdx = findNearestStep(note.time, gridInfo.positions, gridInfo.loopDurationMs);
    if (!cellMap[rowPadId]) cellMap[rowPadId] = {};
    if (!cellMap[rowPadId][stepIdx]) cellMap[rowPadId][stepIdx] = [];
    cellMap[rowPadId][stepIdx].push(note);
  });

  const gridPads = showAllGridPads
    ? pads
    : pads.filter((p) => p.fichierAudio || (cellMap[p.id] && Object.keys(cellMap[p.id]).length > 0));

  const totalSec = selectedBuffer ? selectedBuffer.duration : 0;
  const trimStartRatio = selectedPad?.trimStart ?? 0;
  const trimEndRatio = selectedPad?.trimEnd ?? 1;
  const trimStartSec = trimStartRatio * totalSec;
  const trimEndSec = trimEndRatio * totalSec;
  const sliceLenSec = Math.max(0, trimEndSec - trimStartSec);

  const selectedPitchInfo = getPadPitchInfo(selectedPad, selectedBuffer, bpm);
  const selectedStretchFactor = computeStretchFactor(selectedPad, selectedBuffer, bpm);
  const selectedOffsetMs = Math.round(((selectedPad?.offsetPercent ?? 0) / 100) * MAX_OFFSET_SEC * 1000);
  const selectedCutoffHz = cutoffToHz(selectedPad?.filterCutoff ?? 127);
  const shiftPadBadges = [
    { label: 'SAMPLE', className: isSampleEditOpen ? 'fn-is-green' : 'fn-is-disabled' },
    { label: 'UNDO', className: historyState.past ? 'fn-is-green' : 'fn-is-disabled' },
    { label: 'REDO', className: historyState.future ? 'fn-is-green' : 'fn-is-disabled' },
    { label: 'ERASE', className: isEraseActive ? 'fn-is-orange' : '' },
    { label: 'TC', className: isInputQuantizeOn ? 'fn-is-blue' : '' },
    { label: 'GRID', className: isGridOpen ? 'fn-is-teal' : '' },
    { label: 'CLEAR', className: 'fn-clear' },
    { label: 'CLICK', className: isMetronomeOn ? 'fn-is-amber' : '' },
    { label: 'TAP TEMPO', className: 'fn-is-amber' },
    { label: 'NOTE REPEAT', className: 'fn-repeat' },
    { label: 'FULL LEVEL', className: isFullLevelOn ? 'fn-is-red' : '' },
    { label: '16 LEVELS', className: is16LevelsOn ? 'fn-is-green' : '' },
    { label: 'LOOP', className: isLooping ? 'fn-is-amber' : '' },
    { label: 'STOP', className: isPlaying ? 'fn-is-red' : '' },
    { label: 'PLAY', className: isPlaying ? 'fn-is-green' : '' },
    { label: 'REC', className: isRecording ? 'fn-is-red' : '' },
  ];
  const currentScreenIndex = ['screen', 'sample', 'grid', 'mix', 'master'].indexOf(currentScreen);

  return (
    <main className={`mpc-container layout-${layoutMode}${isShiftHeld ? ' shift-held' : ''}`}>
      <div className="mpc-topbar">
        <h1>Jayduk</h1>
        <div className="layout-switcher" role="group" aria-label="Disposition de l'interface">
          <button
            type="button"
            className={`layout-toggle-btn${layoutMode === 'studio' ? ' is-active' : ''}`}
            aria-pressed={layoutMode === 'studio'}
            onClick={() => setLayoutMode('studio')}
          >
            STUDIO
          </button>
          <button
            type="button"
            className={`layout-toggle-btn${layoutMode === 'focus' ? ' is-active' : ''}`}
            aria-pressed={layoutMode === 'focus'}
            onClick={() => setLayoutMode('focus')}
          >
            FOCUS
          </button>
        </div>
        <nav className="screen-switcher" aria-label="Navigation des écrans">
          <button
            type="button"
            className="screen-nav-btn"
            aria-label="Écran précédent"
            onClick={() => navigateToScreen(
              ['screen', 'sample', 'grid', 'mix', 'master'][
                (currentScreenIndex + 4) % 5
              ]
            )}
          >
            ◀
          </button>
          <div className="screen-tabs-list" role="tablist" aria-label="Écrans MPC">
            {[
              { id: 'screen', label: 'ÉCRAN' },
              { id: 'sample', label: 'SAMPLE' },
              { id: 'grid', label: 'GRID' },
              { id: 'mix', label: 'MIX' },
              { id: 'master', label: 'MASTER' },
            ].map((screen) => (
              <button
                key={screen.id}
                type="button"
                role="tab"
                aria-selected={currentScreen === screen.id}
                className={`screen-tab${currentScreen === screen.id ? ' is-active' : ''}`}
                onClick={() => navigateToScreen(screen.id)}
              >
                {screen.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="screen-nav-btn"
            aria-label="Écran suivant"
            onClick={() => navigateToScreen(
              ['screen', 'sample', 'grid', 'mix', 'master'][
                (currentScreenIndex + 1) % 5
              ]
            )}
          >
            ▶
          </button>
          <span className="screen-shortcut-hint">Ctrl/Cmd + ←/→</span>
        </nav>
      </div>

      <div className="mpc-screen-dock">
       <div className={`screen-panel${['screen', 'sample', 'grid'].includes(currentScreen) ? ' is-current-screen' : ''}`}>
        <section className="mpc-screen" aria-label="Écran LCD MPC">
        <header className="screen-header">
          <div className="screen-status">
            {isRecording && <span className="rec-indicator">● REC</span>}
            {isPlaying && !isRecording && <span className="play-indicator">▶ PLAY</span>}
            {isLooping && <span className="loop-indicator">🔁 LOOP</span>}
            {isNoteRepeatOn && <span className="repeat-indicator">⚡ ROLL</span>}
            {isFullLevelOn && <span className="full-indicator">🔊 FULL LVL</span>}
            {is16LevelsOn && <span className="levels-indicator">🎹 16 LVLS</span>}
            {isEraseActive && <span className="erase-indicator">🧹 ERASE</span>}
            {isPasteMode && <span className="paste-indicator">📌 PASTE</span>}
            {isInputQuantizeOn && <span className="tc-indicator">TC LIVE</span>}
            {isSampleEditOpen && <span className="sample-indicator">✂ SAMPLE</span>}
          </div>

          <div className="seq-params">
            <div>
              <label htmlFor="seq-rate">RATE :</label>{' '}
              <select
                id="seq-rate"
                value={repeatDivision}
                onChange={(e) => setRepeatDivision(Number(e.target.value))}
                className="lcd-input"
              >
                <option value="1">1/4</option>
                <option value="2">1/8</option>
                <option value="4">1/16</option>
                <option value="6">1/16T</option>
                <option value="8">1/32</option>
              </select>
            </div>
            <div>
              <label htmlFor="seq-count">COUNT :</label>{' '}
              <select
                id="seq-count"
                value={countInBeats}
                onChange={(e) => setCountInBeats(Number(e.target.value))}
                className="lcd-input"
              >
                <option value="0">OFF</option>
                <option value="1">1 Beat</option>
                <option value="2">2 Beats</option>
                <option value="3">3 Beats</option>
                <option value="4">4 Beats</option>
              </select>
            </div>
            <div>
              <label htmlFor="seq-bpm">BPM :</label>{' '}
              <input
                id="seq-bpm"
                type="number"
                min="40"
                max="240"
                value={bpm}
                onChange={(e) => changeBpm(Number(e.target.value))}
                className="lcd-input"
              />
            </div>
            <div>
              <label htmlFor="seq-bars">BARS :</label>{' '}
              <select
                id="seq-bars"
                value={bars}
                onChange={(e) => changeBars(Number(e.target.value))}
                className="lcd-input"
              >
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="4">4</option>
                <option value="8">8</option>
              </select>
            </div>
          </div>
        </header>

        <div className="tc-strip">
          <div className="tc-control">
            <label htmlFor="tc-div">TC :</label>
            <select
              id="tc-div"
              value={tcDivision}
              onChange={(e) => setTcDivision(e.target.value)}
              className="lcd-input"
            >
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/16T">1/16T</option>
            </select>
          </div>
          <div className="tc-control swing-control">
            <label htmlFor="tc-swing">
              SWING : {gridInfo.supportsSwing ? `${swingPercent}%` : 'OFF (T)'}
            </label>
            <input
              id="tc-swing"
              type="range"
              min="50"
              max="75"
              step="1"
              value={swingPercent}
              onChange={(e) => setSwingPercent(Number(e.target.value))}
              disabled={!gridInfo.supportsSwing}
            />
          </div>
          <button
            type="button"
            className={`lcd-mini-btn ${isInputQuantizeOn ? 'lcd-mini-active' : ''}`}
            onClick={() => setIsInputQuantizeOn((prev) => !prev)}
          >
            AUTO TC {isInputQuantizeOn ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            className="lcd-mini-btn lcd-apply-btn"
            onClick={applyTimingCorrect}
          >
            ⚡ APPLIQUER TC
          </button>
        </div>

        {isCounting ? (
          <h2 className="countdown-text">REC IN : {countdownDisplay}</h2>
        ) : statusMessage ? (
          <p className="status-flash">{statusMessage}</p>
        ) : isEraseActive ? (
          <p className="erase-hint">MODE ERASE : tape sur un pad pour supprimer ses notes</p>
        ) : isPasteMode && copiedPadData ? (
          <p className="paste-hint">
            MODE COLLER : clique sur un pad pour y coller « {copiedPadData.data.nom.toUpperCase()} » (Échap pour quitter)
          </p>
        ) : (
          <p className="lcd-sub-info">
            {is16LevelsOn && selectedPad
              ? `16 LEVELS : ${selectedPad.nom.toUpperCase()} (-7 à +8 ST)`
              : `Séquence : ${sequence.length} notes · ${selectedPad?.nom || ''}${
                  selectedPitchInfo.shortTag ? ` (${selectedPitchInfo.label})` : ''
                }`}
          </p>
        )}

        {isSampleEditOpen && (
          <section className="lcd-sample-panel" aria-label="Sample Mode">
            <div className="sample-toolbar">
              <div className="sample-pad-selector">
                <label htmlFor="sample-pad-select" className="sample-badge">PAD</label>
                <select
                  id="sample-pad-select"
                  value={lastTouchedPadId}
                  onChange={(e) => {
                    lastTouchedPadIdRef.current = e.target.value;
                    setLastTouchedPadId(e.target.value);
                  }}
                  className="lcd-input"
                >
                  {pads.map((p, idx) => (
                    <option key={p.id} value={p.id}>
                      {idx + 1}. {p.nom} ({p.touche.toUpperCase()})
                    </option>
                  ))}
                </select>
                {selectedBuffer && (
                  <span className="sample-duration-info">
                    {sliceLenSec.toFixed(2)}s / {totalSec.toFixed(2)}s
                  </span>
                )}
              </div>

              <div className="sample-mode-tabs">
                {[
                  { id: 'TRIM', label: '✂ TRIM' },
                  { id: 'CHOP', label: '🔪 CHOP' },
                  { id: 'TUNE', label: '🎵 TUNE' },
                  { id: 'MODE', label: '⚙ MODE' },
                  { id: 'FILTER', label: '🎛 FILTER' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`grid-tab-btn ${sampleEditTab === tab.id ? 'active-tab' : ''}`}
                    onClick={() => setSampleEditTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
                <select
                  aria-label="Zoom forme d'onde"
                  value={waveformZoom}
                  onChange={(e) => {
                    const z = Number(e.target.value);
                    setWaveformZoom(z);
                    if (z === 1) setWaveformScroll(0);
                  }}
                  className="lcd-input"
                >
                  <option value="1">1x</option>
                  <option value="2">2x</option>
                  <option value="4">4x</option>
                  <option value="8">8x</option>
                </select>
              </div>
            </div>

            <div className="pad-status-pills">
              <span className="lcd-pill">{selectedPitchInfo.label}</span>
              {selectedPad?.warpSync !== 'OFF' && (
                <span className="lcd-pill pill-warn">
                  WARP {selectedPad?.warpMode === 'PITCH' ? 'PITCH' : 'STRETCH'}{' '}
                  {Math.round(selectedStretchFactor * 100)}%
                </span>
              )}
              <span className="lcd-pill">
                {selectedPad?.polyMode} · {selectedPad?.channelMode}
              </span>
              {selectedPad?.muteGroup !== 'OFF' && (
                <span className="lcd-pill pill-cyan">MUTE {selectedPad.muteGroup}</span>
              )}
              {(selectedPad?.offsetPercent ?? 0) > 0 && (
                <span className="lcd-pill">OFF {selectedOffsetMs}ms</span>
              )}
              {selectedPad?.filterType !== 'OFF' && (
                <span className="lcd-pill pill-amber">
                  {selectedPad.filterType} {formatHz(selectedCutoffHz)}
                </span>
              )}
            </div>

            <div className="waveform-wrapper">
              <canvas
                ref={waveformCanvasRef}
                className="waveform-canvas"
                role="img"
                aria-label={selectedPad ? `Forme d'onde de ${selectedPad.nom}` : "Forme d'onde du sample"}
                onPointerDown={handleWaveformPointerDown}
                onPointerMove={handleWaveformPointerMove}
                onPointerUp={handleWaveformPointerUp}
              />
            </div>

            {waveformZoom > 1 && (
              <div className="waveform-scroll-row">
                <label htmlFor="waveform-scroll">SCROLL :</label>
                <input
                  id="waveform-scroll"
                  type="range"
                  min="0"
                  max={Math.max(0, 1 - 1 / waveformZoom)}
                  step="0.005"
                  value={waveformScroll}
                  onChange={(e) => setWaveformScroll(parseFloat(e.target.value))}
                />
              </div>
            )}

            {sampleEditTab === 'TRIM' && (
              <div className="trim-controls-grid">
                <div className="trim-param-box">
                  <div className="trim-param-header">
                    <label htmlFor="trim-start-slider" className="trim-label-start">
                      START : {trimStartSec.toFixed(3)}s
                    </label>
                    <div className="nudge-btns">
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() => selectedPad && updatePadTrim(selectedPad.id, trimStartRatio - 0.005, trimEndRatio)}
                      >
                        -
                      </button>
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() => selectedPad && updatePadTrim(selectedPad.id, trimStartRatio + 0.005, trimEndRatio)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <input
                    id="trim-start-slider"
                    type="range"
                    min="0"
                    max="0.99"
                    step="0.001"
                    value={trimStartRatio}
                    disabled={!selectedBuffer}
                    onChange={(e) => selectedPad && updatePadTrim(selectedPad.id, parseFloat(e.target.value), trimEndRatio)}
                  />
                </div>

                <div className="trim-param-box">
                  <div className="trim-param-header">
                    <label htmlFor="trim-end-slider" className="trim-label-end">
                      END : {trimEndSec.toFixed(3)}s
                    </label>
                    <div className="nudge-btns">
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() => selectedPad && updatePadTrim(selectedPad.id, trimStartRatio, trimEndRatio - 0.005)}
                      >
                        -
                      </button>
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() => selectedPad && updatePadTrim(selectedPad.id, trimStartRatio, trimEndRatio + 0.005)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <input
                    id="trim-end-slider"
                    type="range"
                    min="0.01"
                    max="1"
                    step="0.001"
                    value={trimEndRatio}
                    disabled={!selectedBuffer}
                    onChange={(e) => selectedPad && updatePadTrim(selectedPad.id, trimStartRatio, parseFloat(e.target.value))}
                  />
                </div>

                <div className="trim-actions-row">
                  <button
                    type="button"
                    className="lcd-mini-btn lcd-apply-btn"
                    onClick={() => auditionSelectedSample(false)}
                    disabled={!selectedBuffer}
                  >
                    ▶ AUDITION (P)
                  </button>
                  <button
                    type="button"
                    className={`lcd-mini-btn ${selectedPad?.playMode === 'NOTE_ON' ? 'lcd-mini-active' : ''}`}
                    onClick={() =>
                      selectedPad &&
                      modifierOptionPad(
                        selectedPad.id,
                        { playMode: selectedPad.playMode === 'NOTE_ON' ? 'ONE_SHOT' : 'NOTE_ON' },
                        null,
                        'PLAY MODE'
                      )
                    }
                  >
                    PLAY : {selectedPad?.playMode === 'NOTE_ON' ? 'NOTE ON' : 'ONE SHOT'}
                  </button>
                  <button
                    type="button"
                    className="grid-tab-btn"
                    onClick={() => selectedPad && updatePadTrim(selectedPad.id, 0, 1, false)}
                    disabled={!selectedBuffer}
                  >
                    RESET TRIM
                  </button>
                </div>
              </div>
            )}

            {sampleEditTab === 'CHOP' && (
              <div className="chop-controls-panel">
                <div className="chop-top-row">
                  <div className="tc-control">
                    <label htmlFor="chop-mode-sel">MÉTHODE :</label>
                    <select
                      id="chop-mode-sel"
                      className="lcd-input"
                      value={chopMode}
                      onChange={(e) => setChopMode(e.target.value)}
                    >
                      <option value="REGIONS">REGIONS (Égales)</option>
                      <option value="THRESHOLD">THRESHOLD (Auto)</option>
                      <option value="MANUAL">MANUAL (À la volée)</option>
                    </select>
                  </div>

                  {chopMode === 'REGIONS' && (
                    <div className="tc-control">
                      <label htmlFor="chop-regions-sel">TRANCHES :</label>
                      <select
                        id="chop-regions-sel"
                        className="lcd-input"
                        value={chopRegionsCount}
                        onChange={(e) => setChopRegionsCount(Number(e.target.value))}
                      >
                        <option value="2">2</option>
                        <option value="4">4</option>
                        <option value="8">8</option>
                        <option value="12">12</option>
                        <option value="16">16</option>
                      </select>
                    </div>
                  )}

                  {chopMode === 'THRESHOLD' && (
                    <div className="tc-control swing-control">
                      <label htmlFor="chop-sens">SEUIL : {chopThresholdSens}%</label>
                      <input
                        id="chop-sens"
                        type="range"
                        min="10"
                        max="90"
                        step="1"
                        value={chopThresholdSens}
                        onChange={(e) => setChopThresholdSens(Number(e.target.value))}
                      />
                    </div>
                  )}

                  {chopMode === 'MANUAL' && (
                    <div className="chop-manual-btns">
                      <button
                        type="button"
                        className="lcd-mini-btn"
                        onClick={() => auditionSelectedSample(true)}
                        disabled={!selectedBuffer}
                      >
                        ▶ CHOP PLAY
                      </button>
                      <button
                        type="button"
                        className="lcd-mini-btn lcd-mini-active"
                        onClick={dropManualMarkerAtPlayhead}
                        disabled={!selectedBuffer}
                      >
                        📍 MARQUER
                      </button>
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() => setManualChopMarkers([])}
                        disabled={manualChopMarkers.length === 0}
                      >
                        EFFACER REPÈRES
                      </button>
                    </div>
                  )}

                  <span className="chop-count-badge">{currentChopSlices.length} CHOPS</span>
                </div>

                <div className="chop-bottom-row">
                  <div className="tc-control">
                    <label htmlFor="chop-target-pad">DÉBUT SUR :</label>
                    <select
                      id="chop-target-pad"
                      className="lcd-input"
                      value={chopStartPadIndex}
                      onChange={(e) => setChopStartPadIndex(Number(e.target.value))}
                    >
                      {pads.map((p, idx) => (
                        <option key={p.id} value={idx}>
                          Pad {idx + 1} ({p.touche.toUpperCase()})
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="chop-checkbox" htmlFor="chop-auto-choke">
                    <input
                      id="chop-auto-choke"
                      type="checkbox"
                      checked={chopAutoChoke}
                      onChange={(e) => setChopAutoChoke(e.target.checked)}
                    />
                    Auto Mute Group 1
                  </label>

                  <button
                    type="button"
                    className="lcd-mini-btn lcd-apply-btn"
                    onClick={applyChopsToPads}
                    disabled={!selectedBuffer || currentChopSlices.length < 2}
                  >
                    ⚡ ASSIGNER ({Math.min(currentChopSlices.length, 16 - chopStartPadIndex)})
                  </button>
                </div>
              </div>
            )}

            {sampleEditTab === 'TUNE' && selectedPad && (
              <div className="lcd-param-grid">
                <div className={`lcd-param-card ${selectedPitchInfo.isWarpLocked ? 'card-disabled' : ''}`}>
                  <div className="trim-param-header">
                    <label htmlFor="tune-semi-slider" className="param-title">K1 · SEMI TUNE</label>
                    <span className="midi-val-badge">
                      {selectedPitchInfo.semiRounded > 0 ? '+' : ''}
                      {selectedPitchInfo.semiRounded} ST
                    </span>
                  </div>
                  <input
                    id="tune-semi-slider"
                    type="range"
                    min="-24"
                    max="24"
                    step="1"
                    value={selectedPitchInfo.isWarpLocked ? selectedPitchInfo.semiRounded : selectedPad.semiTune}
                    disabled={selectedPitchInfo.isWarpLocked}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { semiTune: Number(e.target.value) },
                        `semi:${selectedPad.id}`,
                        'PITCH'
                      )
                    }
                  />
                  <div className="param-sub">Plage MPC : -24 à +24 demi-tons</div>
                </div>

                <div className={`lcd-param-card ${selectedPitchInfo.isWarpLocked ? 'card-disabled' : ''}`}>
                  <div className="trim-param-header">
                    <label htmlFor="tune-fine-slider" className="param-title">K2 · FINE TUNE</label>
                    <span className="midi-val-badge">
                      {selectedPitchInfo.centsRounded > 0 ? '+' : ''}
                      {selectedPitchInfo.centsRounded} ct
                    </span>
                  </div>
                  <input
                    id="tune-fine-slider"
                    type="range"
                    min="-90"
                    max="90"
                    step="1"
                    value={selectedPitchInfo.isWarpLocked ? selectedPitchInfo.centsRounded : selectedPad.fineTune}
                    disabled={selectedPitchInfo.isWarpLocked}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { fineTune: Number(e.target.value) },
                        `fine:${selectedPad.id}`,
                        'FINE TUNE'
                      )
                    }
                  />
                  <div className="param-sub">Ajustement fin : -90 à +90 cents</div>
                </div>

                <div className="lcd-param-card card-wide">
                  <div className="trim-param-header">
                    <span className="param-title">K3 · WARP</span>
                    <div className="seg-toggle">
                      {['OFF', 'PCT', 'SEQ'].map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`grid-tab-btn ${selectedPad.warpSync === mode ? 'active-tab' : ''}`}
                          onClick={() => modifierOptionPad(selectedPad.id, { warpSync: mode }, null, 'WARP')}
                        >
                          {mode === 'PCT' ? '50–200%' : mode}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="warp-controls-row">
                    <div className="seg-toggle">
                      <button
                        type="button"
                        className={`grid-tab-btn ${selectedPad.warpMode === 'TIME_STRETCH' ? 'active-tab' : ''}`}
                        onClick={() => modifierOptionPad(selectedPad.id, { warpMode: 'TIME_STRETCH' }, null, 'WARP MODE')}
                      >
                        TIME STRETCH
                      </button>
                      <button
                        type="button"
                        className={`grid-tab-btn ${selectedPad.warpMode === 'PITCH' ? 'active-tab' : ''}`}
                        onClick={() => modifierOptionPad(selectedPad.id, { warpMode: 'PITCH' }, null, 'WARP MODE')}
                      >
                        PITCH
                      </button>
                    </div>

                    {selectedPad.warpSync === 'PCT' && (
                      <div className="tc-control warp-slider">
                        <input
                          aria-label="Pourcentage Warp"
                          type="range"
                          min="50"
                          max="200"
                          step="1"
                          value={selectedPad.warpPercent}
                          onChange={(e) =>
                            modifierOptionPad(
                              selectedPad.id,
                              { warpPercent: Number(e.target.value) },
                              `warpPct:${selectedPad.id}`,
                              'WARP %'
                            )
                          }
                        />
                        <span className="midi-val-badge">{selectedPad.warpPercent}%</span>
                      </div>
                    )}

                    {selectedPad.warpSync === 'SEQ' && (
                      <div className="tc-control">
                        <label htmlFor="warp-beats"># BEATS :</label>
                        <select
                          id="warp-beats"
                          className="lcd-input"
                          value={selectedPad.warpBeats}
                          onChange={(e) => modifierOptionPad(selectedPad.id, { warpBeats: Number(e.target.value) }, null, 'WARP BEATS')}
                        >
                          <option value="0.5">0.5</option>
                          <option value="1">1</option>
                          <option value="2">2</option>
                          <option value="4">4</option>
                          <option value="8">8</option>
                          <option value="16">16</option>
                        </select>
                        <span className="midi-val-badge">
                          {Math.round(selectedStretchFactor * 100)}%
                        </span>
                      </div>
                    )}
                  </div>

                  {selectedPitchInfo.isWarpLocked && (
                    <div className="param-sub param-warn">
                      Mode Warp « Pitch » actif : Semi Tune et Fine Tune sont pilotés par le Warp.
                    </div>
                  )}
                </div>

                <div className="trim-actions-row">
                  <div className="pitch-summary-inline">
                    PITCH TOTAL : <strong>{selectedPitchInfo.label}</strong> (×
                    {selectedPitchInfo.rate.toFixed(2)})
                  </div>
                  <div className="nudge-btns">
                    <button
                      type="button"
                      className="lcd-mini-btn lcd-apply-btn"
                      onClick={() => auditionSelectedSample(false)}
                      disabled={!selectedBuffer}
                    >
                      ▶ AUDITION (P)
                    </button>
                    <button
                      type="button"
                      className="grid-tab-btn"
                      onClick={() => resetPadTune(selectedPad.id)}
                    >
                      RESET TUNE
                    </button>
                  </div>
                </div>
              </div>
            )}

            {sampleEditTab === 'MODE' && selectedPad && (
              <div className="lcd-param-grid">
                <div className="lcd-param-card">
                  <div className="trim-param-header">
                    <span className="param-title">K1 · POLYPHONY</span>
                    <span className="midi-val-badge">{selectedPad.polyMode}</span>
                  </div>
                  <div className="seg-toggle">
                    <button
                      type="button"
                      className={`grid-tab-btn ${selectedPad.polyMode === 'MONO' ? 'active-tab' : ''}`}
                      onClick={() => modifierOptionPad(selectedPad.id, { polyMode: 'MONO' }, null, 'POLY')}
                    >
                      MONO
                    </button>
                    <button
                      type="button"
                      className={`grid-tab-btn ${selectedPad.polyMode === 'POLY' ? 'active-tab' : ''}`}
                      onClick={() => modifierOptionPad(selectedPad.id, { polyMode: 'POLY' }, null, 'POLY')}
                    >
                      POLY
                    </button>
                  </div>
                  <div className="param-sub">Mono coupe la frappe précédente · Poly laisse résonner</div>
                </div>

                <div className="lcd-param-card">
                  <div className="trim-param-header">
                    <span className="param-title">SORTIE AUDIO</span>
                    <span className="midi-val-badge">{selectedPad.channelMode}</span>
                  </div>
                  <div className="seg-toggle">
                    <button
                      type="button"
                      className={`grid-tab-btn ${selectedPad.channelMode === 'STEREO' ? 'active-tab' : ''}`}
                      onClick={() => modifierOptionPad(selectedPad.id, { channelMode: 'STEREO' }, null, 'STÉRÉO/MONO')}
                    >
                      STÉRÉO
                    </button>
                    <button
                      type="button"
                      className={`grid-tab-btn ${selectedPad.channelMode === 'MONO' ? 'active-tab' : ''}`}
                      onClick={() => modifierOptionPad(selectedPad.id, { channelMode: 'MONO' }, null, 'STÉRÉO/MONO')}
                    >
                      MONO
                    </button>
                  </div>
                  <div className="param-sub">Commutable en direct sans couper le son</div>
                </div>

                <div className="lcd-param-card">
                  <div className="trim-param-header">
                    <label htmlFor="mode-mute-group" className="param-title">K2 · MUTE GROUP</label>
                    <select
                      id="mode-mute-group"
                      className="lcd-input"
                      value={selectedPad.muteGroup}
                      onChange={(e) => modifierOptionPad(selectedPad.id, { muteGroup: e.target.value }, null, 'MUTE GRP')}
                    >
                      {MUTE_GROUPS.map((g) => (
                        <option key={g} value={g}>
                          {g === 'OFF' ? 'OFF' : `GRP ${g}`}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="param-sub">OFF ou 1–16 : les pads du même groupe se coupent</div>
                </div>

                <div className="lcd-param-card">
                  <div className="trim-param-header">
                    <label htmlFor="mode-offset-slider" className="param-title">K3 · OFFSET</label>
                    <span className="midi-val-badge">
                      {selectedPad.offsetPercent}% ({selectedOffsetMs} ms)
                    </span>
                  </div>
                  <input
                    id="mode-offset-slider"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    value={selectedPad.offsetPercent}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { offsetPercent: Number(e.target.value) },
                        `offset:${selectedPad.id}`,
                        'OFFSET'
                      )
                    }
                  />
                  <div className="param-sub">Retarde le départ audio après la frappe</div>
                </div>

                <div className="lcd-param-card card-wide">
                  <div className="trim-param-header">
                    <label htmlFor="mode-pan-slider" className="param-title">PAN (STÉRÉO)</label>
                    <span className="midi-val-badge">{formatPan(selectedPad.pan)}</span>
                  </div>
                  <input
                    id="mode-pan-slider"
                    type="range"
                    min="-50"
                    max="50"
                    step="1"
                    value={selectedPad.pan}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { pan: Number(e.target.value) },
                        `pan:${selectedPad.id}`,
                        'PAN'
                      )
                    }
                  />
                  <div className="trim-actions-row">
                    <button
                      type="button"
                      className={`lcd-mini-btn ${selectedPad.playMode === 'NOTE_ON' ? 'lcd-mini-active' : ''}`}
                      onClick={() =>
                        modifierOptionPad(
                          selectedPad.id,
                          { playMode: selectedPad.playMode === 'NOTE_ON' ? 'ONE_SHOT' : 'NOTE_ON' },
                          null,
                          'PLAY MODE'
                        )
                      }
                    >
                      PLAY : {selectedPad.playMode === 'NOTE_ON' ? 'NOTE ON' : 'ONE SHOT'}
                    </button>
                    <div className="nudge-btns">
                      <button
                        type="button"
                        className="lcd-mini-btn lcd-apply-btn"
                        onClick={() => auditionSelectedSample(false)}
                        disabled={!selectedBuffer}
                      >
                        ▶ AUDITION (P)
                      </button>
                      <button
                        type="button"
                        className="grid-tab-btn"
                        onClick={() =>
                          modifierOptionPad(
                            selectedPad.id,
                            {
                              polyMode: 'MONO',
                              channelMode: 'STEREO',
                              pan: 0,
                              muteGroup: 'OFF',
                              offsetPercent: 0,
                              playMode: 'ONE_SHOT',
                            },
                            null,
                            'RESET MODE'
                          )
                        }
                      >
                        RESET MODE
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {sampleEditTab === 'FILTER' && selectedPad && (
              <div className="lcd-param-grid">
                <div className="lcd-param-card card-wide">
                  <div className="trim-param-header">
                    <span className="param-title">K3 · FILTER TYPE</span>
                    <span className="midi-val-badge">{selectedPad.filterType}</span>
                  </div>
                  <div className="filter-type-grid">
                    {FILTER_TYPES.map((ft) => (
                      <button
                        key={ft.id}
                        type="button"
                        className={`grid-tab-btn ${selectedPad.filterType === ft.id ? 'active-tab' : ''}`}
                        onClick={() => modifierOptionPad(selectedPad.id, { filterType: ft.id }, null, 'FILTRE')}
                      >
                        {ft.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={`lcd-param-card ${selectedPad.filterType === 'OFF' ? 'card-disabled' : ''}`}>
                  <div className="trim-param-header">
                    <label htmlFor="filter-cutoff-slider" className="param-title">K1 · CUTOFF</label>
                    <span className="midi-val-badge">
                      {selectedPad.filterCutoff} · {formatHz(selectedCutoffHz)}
                    </span>
                  </div>
                  <input
                    id="filter-cutoff-slider"
                    type="range"
                    min="0"
                    max="127"
                    step="1"
                    value={selectedPad.filterCutoff}
                    disabled={selectedPad.filterType === 'OFF'}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { filterCutoff: Number(e.target.value) },
                        `cutoff:${selectedPad.id}`,
                        'CUTOFF'
                      )
                    }
                  />
                  <div className="param-sub">Plage MPC : 0 à 127 (temps réel)</div>
                </div>

                <div className={`lcd-param-card ${selectedPad.filterType === 'OFF' ? 'card-disabled' : ''}`}>
                  <div className="trim-param-header">
                    <label htmlFor="filter-reso-slider" className="param-title">K2 · RESO</label>
                    <span className="midi-val-badge">{selectedPad.filterReso} / 127</span>
                  </div>
                  <input
                    id="filter-reso-slider"
                    type="range"
                    min="0"
                    max="127"
                    step="1"
                    value={selectedPad.filterReso}
                    disabled={selectedPad.filterType === 'OFF'}
                    onChange={(e) =>
                      modifierOptionPad(
                        selectedPad.id,
                        { filterReso: Number(e.target.value) },
                        `reso:${selectedPad.id}`,
                        'RESO'
                      )
                    }
                  />
                  <div className="param-sub">Accentuation autour du Cutoff (temps réel)</div>
                </div>

                <div className="trim-actions-row">
                  <button
                    type="button"
                    className="lcd-mini-btn lcd-apply-btn"
                    onClick={() => auditionSelectedSample(false)}
                    disabled={!selectedBuffer}
                  >
                    ▶ AUDITION (P)
                  </button>
                  <button
                    type="button"
                    className="grid-tab-btn"
                    onClick={() =>
                      modifierOptionPad(
                        selectedPad.id,
                        { filterType: 'OFF', filterCutoff: 127, filterReso: 0 },
                        null,
                        'RESET FILTER'
                      )
                    }
                  >
                    RESET FILTER
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {isGridOpen && (
          <section className="lcd-grid-panel" aria-label="Step Sequencer">
            <div className="grid-toolbar">
              <div className="grid-bars-tabs">
                {Array.from({ length: bars }, (_, b) => {
                  const hasPlayheadInBar =
                    playheadStep >= b * gridInfo.stepsPerBar &&
                    playheadStep < (b + 1) * gridInfo.stepsPerBar;
                  return (
                    <button
                      key={b}
                      type="button"
                      className={`grid-tab-btn ${safeActiveBar === b ? 'active-tab' : ''} ${
                        hasPlayheadInBar ? 'playhead-tab' : ''
                      }`}
                      onClick={() => setActiveBar(b)}
                    >
                      B{b + 1}
                    </button>
                  );
                })}
              </div>
              <div className="grid-options">
                <button
                  type="button"
                  className={`grid-tab-btn ${autoFollowPlayhead ? 'active-tab' : ''}`}
                  onClick={() => setAutoFollowPlayhead((prev) => !prev)}
                >
                  FOLLOW
                </button>
                <button
                  type="button"
                  className={`grid-tab-btn ${showAllGridPads ? 'active-tab' : ''}`}
                  onClick={() => setShowAllGridPads((prev) => !prev)}
                >
                  {showAllGridPads ? 'TOUS (16)' : 'ACTIFS'}
                </button>
              </div>
            </div>

            <div className="grid-scroll">
              <div className="step-grid" style={{ '--steps-count': gridInfo.stepsPerBar }}>
                <div className="grid-corner">
                  {tcDivision} · B{safeActiveBar + 1}
                </div>
                {visibleStepIndices.map((stepIdx, colIdx) => {
                  const isBeatStart = colIdx % gridInfo.stepsPerBeat === 0;
                  const isCurrentHead = playheadStep === stepIdx;
                  const beatNum = Math.floor(colIdx / gridInfo.stepsPerBeat) + 1;
                  return (
                    <div
                      key={stepIdx}
                      className={`grid-step-header ${isBeatStart ? 'beat-start' : ''} ${
                        isCurrentHead ? 'playhead-col' : ''
                      }`}
                    >
                      {isBeatStart ? `${safeActiveBar + 1}.${beatNum}` : '·'}
                    </div>
                  );
                })}

                {gridPads.length === 0 ? (
                  <div className="grid-empty-msg">
                    Aucun pad actif — clique sur « TOUS (16) » ou charge un sample.
                  </div>
                ) : (
                  gridPads.map((pad) => {
                    const rowNotesByStep = cellMap[pad.id] || {};
                    return (
                      <div key={pad.id} className="grid-row">
                        <button
                          type="button"
                          className={`grid-pad-label ${activePadId === pad.id ? 'grid-pad-lit' : ''}`}
                          onClick={() =>
                            pad.fichierAudio &&
                            jouerFichierAudio(pad.fichierAudio, pad.id, null, null, false, null)
                          }
                        >
                          <span className="grid-pad-name">{pad.nom}</span>
                          <span className="grid-pad-key">{pad.touche.toUpperCase()}</span>
                        </button>

                        {visibleStepIndices.map((stepIdx, colIdx) => {
                          const notesHere = rowNotesByStep[stepIdx] || [];
                          const hasNote = notesHere.length > 0;
                          const cellKey = `${pad.id}-${stepIdx}`;
                          const isBeatStart = colIdx % gridInfo.stepsPerBeat === 0;
                          const isCurrentHead = playheadStep === stepIdx;
                          const firstNote = notesHere[0];
                          const is16L = hasNote && notesHere.some((n) => n.is16Levels);

                          let badge = '';
                          if (notesHere.length > 1) {
                            badge = `×${notesHere.length}`;
                          } else if (firstNote && firstNote.is16Levels) {
                            const st =
                              firstNote.semitoneOffset !== undefined
                                ? firstNote.semitoneOffset
                                : pads.findIndex((p) => p.id === firstNote.id) - 7;
                            badge = st > 0 ? `+${st}` : `${st}`;
                          }

                          return (
                            <div
                              key={cellKey}
                              role="button"
                              tabIndex={0}
                              aria-pressed={hasNote}
                              aria-label={`${pad.nom}, pas ${stepIdx + 1}`}
                              className={`grid-cell ${isBeatStart ? 'beat-start' : ''} ${
                                isCurrentHead ? 'playhead-col' : ''
                              } ${dragOverCellKey === cellKey ? 'grid-cell-over' : ''}`}
                              onClick={() => handleToggleGridCell(pad.id, stepIdx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleToggleGridCell(pad.id, stepIdx);
                                }
                              }}
                              onDragOver={(e) => handleGridCellDragOver(e, cellKey)}
                              onDragLeave={() => {
                                if (dragOverCellKey === cellKey) setDragOverCellKey(null);
                              }}
                              onDrop={(e) => handleGridCellDrop(e, pad.id, stepIdx)}
                            >
                              {hasNote && (
                                <div
                                  className={`grid-note-block ${is16L ? 'note-16l' : ''} ${
                                    draggedCellKey === cellKey ? 'note-dragging' : ''
                                  }`}
                                  draggable
                                  onDragStart={(e) =>
                                    handleGridNoteDragStart(e, firstNote, pad.id, stepIdx)
                                  }
                                  onDragEnd={() => {
                                    setDraggedCellKey(null);
                                    setDragOverCellKey(null);
                                  }}
                                >
                                  {badge}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
            <p className="grid-hint">
              Clic = ajouter/supprimer · Glisser-déposer = déplacer dans le temps ou vers un autre pad
            </p>
          </section>
        )}
        </section>
       </div>

       <div className={`screen-panel${currentScreen === 'master' ? ' is-current-screen' : ''}`}>
         <MasterBus />
       </div>

       <div className={`screen-panel${currentScreen === 'mix' ? ' is-current-screen' : ''}`}>
        <section className="mpc-mix-bar" aria-label="Mixage et presse-papier">
        <div className="mix-row">
          <div className="vol-control">
            <label htmlFor="master-vol-slider">MASTER VOL</label>
            <input
              id="master-vol-slider"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={masterVolume}
              onChange={(e) => {
                const nextVol = parseFloat(e.target.value);
                setMasterVolume(nextVol);
                masterBus.update({ volume: nextVol });
              }}
            />
          </div>
        </div>
        <hr className="mix-divider" />
        <div className="mix-row">
          <div className="vol-control">
            <label htmlFor="pad-vol-slider">
              VOL PAD :{' '}
              <span>
                {isFullLevelOn ? 'MAX (100%)' : selectedPad ? selectedPad.nom.toUpperCase() : ''}
              </span>
            </label>
            <input
              id="pad-vol-slider"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={isFullLevelOn ? 1 : selectedPad ? selectedPad.volume : 1}
              onChange={(e) =>
                modifierOptionPad(
                  lastTouchedPadId,
                  { volume: parseFloat(e.target.value) },
                  `vol:${lastTouchedPadId}`,
                  'VOLUME'
                )
              }
              disabled={!selectedPad || isFullLevelOn}
            />
          </div>

          <div className="vol-control pitch-quick-box">
            <div className="pitch-label-row">
              <label htmlFor="quick-pitch-slider">
                PITCH PAD : <span>{selectedPad ? selectedPad.nom.toUpperCase() : ''}</span>
              </label>
              <button
                type="button"
                className={`pitch-readout-pill ${
                  selectedPitchInfo.totalSemitones !== 0 ? 'pitch-modified' : ''
                }`}
                onClick={() => selectedPad && resetPadTune(selectedPad.id)}
                title="Cliquer pour remettre le pitch à 0 ST (100%)"
              >
                {selectedPitchInfo.label} (×{selectedPitchInfo.rate.toFixed(2)})
              </button>
            </div>

            <div className="pitch-slider-line">
              <button
                type="button"
                className="pitch-step-btn"
                disabled={!selectedPad || selectedPitchInfo.isWarpLocked || (selectedPad?.semiTune ?? 0) <= -24}
                onClick={() =>
                  selectedPad &&
                  modifierOptionPad(
                    selectedPad.id,
                    { semiTune: Math.max(-24, (selectedPad.semiTune ?? 0) - 1) },
                    `semi:${selectedPad.id}`,
                    'PITCH'
                  )
                }
                title="Baisser d'1 demi-ton"
              >
                -1
              </button>
              <input
                id="quick-pitch-slider"
                type="range"
                min="-24"
                max="24"
                step="1"
                value={selectedPitchInfo.isWarpLocked ? selectedPitchInfo.semiRounded : selectedPad?.semiTune ?? 0}
                onChange={(e) =>
                  modifierOptionPad(
                    lastTouchedPadId,
                    { semiTune: Number(e.target.value) },
                    `semi:${lastTouchedPadId}`,
                    'PITCH'
                  )
                }
                disabled={!selectedPad || selectedPitchInfo.isWarpLocked}
              />
              <button
                type="button"
                className="pitch-step-btn"
                disabled={!selectedPad || selectedPitchInfo.isWarpLocked || (selectedPad?.semiTune ?? 0) >= 24}
                onClick={() =>
                  selectedPad &&
                  modifierOptionPad(
                    selectedPad.id,
                    { semiTune: Math.min(24, (selectedPad.semiTune ?? 0) + 1) },
                    `semi:${selectedPad.id}`,
                    'PITCH'
                  )
                }
                title="Monter d'1 demi-ton"
              >
                +1
              </button>
            </div>

            {selectedPitchInfo.isWarpLocked ? (
              <div className="pitch-locked-row">
                <span>Warp « Pitch » verrouille le pitch manuel</span>
                <button
                  type="button"
                  className="pitch-step-btn"
                  onClick={() =>
                    selectedPad &&
                    modifierOptionPad(selectedPad.id, { warpMode: 'TIME_STRETCH' }, null, 'WARP MODE')
                  }
                >
                  Débloquer
                </button>
              </div>
            ) : (
              <div className="pitch-fine-row">
                <label htmlFor="quick-fine-slider">
                  FINE ({selectedPad?.fineTune ?? 0} ct)
                </label>
                <input
                  id="quick-fine-slider"
                  type="range"
                  min="-90"
                  max="90"
                  step="1"
                  value={selectedPad?.fineTune ?? 0}
                  onChange={(e) =>
                    modifierOptionPad(
                      lastTouchedPadId,
                      { fineTune: Number(e.target.value) },
                      `fine:${lastTouchedPadId}`,
                      'FINE TUNE'
                    )
                  }
                  disabled={!selectedPad}
                />
              </div>
            )}
          </div>
        </div>

        <hr className="mix-divider" />
        <div className="pad-clipboard-bar">
          <span className="clipboard-target">
            CIBLE : <strong>P{safeSelectedPadIndex + 1}</strong> ·{' '}
            {selectedPad?.fichierAudio ? selectedPad.nom.toUpperCase() : 'VIDE'} (
            {selectedPad?.touche.toUpperCase()})
          </span>

          <div className="clipboard-actions">
            <button
              type="button"
              className="pitch-step-btn clipboard-btn"
              onClick={() => selectedPad && copierPad(selectedPad.id)}
              disabled={!selectedPad || !selectedPad.fichierAudio}
              title="Copier le pad sélectionné (Ctrl+C / Cmd+C)"
            >
              📋 COPIER
            </button>
            <button
              type="button"
              className="pitch-step-btn clipboard-btn clipboard-cut-btn"
              onClick={() => selectedPad && couperPad(selectedPad.id)}
              disabled={!selectedPad || !selectedPad.fichierAudio}
              title="Supprimer / couper le sample du pad sélectionné (Ctrl+X / Cmd+X)"
            >
              ✂ COUPER
            </button>
            <button
              type="button"
              className="pitch-step-btn clipboard-btn"
              onClick={() => selectedPad && collerPad(selectedPad.id)}
              disabled={!selectedPad || !copiedPadData}
              title="Coller sur le pad sélectionné (Ctrl+V / Cmd+V)"
            >
              📥 COLLER
            </button>
            <button
              type="button"
              className={`pitch-step-btn clipboard-btn ${isPasteMode ? 'clipboard-auto-active' : ''}`}
              onClick={togglePasteMode}
              disabled={!copiedPadData}
              title="Cliquer sur plusieurs pads pour coller en rafale (Échap pour quitter)"
            >
              {isPasteMode ? '📌 AUTO ON' : '📌 COLLER AUTO'}
            </button>
          </div>

          {copiedPadData && (
            <span className="clipboard-badge">
              MÉMOIRE : {copiedPadData.data.nom.toUpperCase()} [P{copiedPadData.sourceIndex + 1}]
              <button
                type="button"
                className="clipboard-clear-x"
                onClick={clearClipboard}
                title="Vider le presse-papier"
              >
                ✕
              </button>
            </span>
          )}
        </div>
        <hr className="mix-divider" />
        <div className="mix-row">
          <div className="vol-control">
            <strong>ENREGISTREMENT AUDIO MASTER</strong>
            <button
              type="button"
              className={`ctrl-btn ${isAudioRecording ? 'active-rec' : ''}`}
              onClick={isAudioRecording ? stopAudioRecording : startAudioRecording}
              disabled={isSavingRecording}
            >
              {isAudioRecording ? '■ ARRÊTER' : '● ENREGISTRER AUDIO'}
            </button>
          </div>
        </div>
        <p className="grid-hint">
          Capture la sortie audio du Master Bus. Les prises sont conservées dans ce navigateur et téléchargeables ci-dessous.
        </p>
        {isSavingRecording && <p className="lcd-sub-info">Sauvegarde de la prise…</p>}
        {recordingError && <p className="status-flash">{recordingError}</p>}
        {savedRecordings.length === 0 ? (
          <div className="pad-clipboard-bar">
            <span className="clipboard-target">MÉMOIRE MPC : aucune prise sauvegardée</span>
          </div>
        ) : (
          savedRecordings.map((recording) => (
            <div className="pad-clipboard-bar" key={recording.id}>
              <span className="clipboard-badge">
                {recording.name} · {(recording.durationMs / 1000).toFixed(1)} s
                {recording.isStored ? ' · LOCAL' : ' · TEMPORAIRE'}
              </span>
              <div className="clipboard-actions">
                <button
                  type="button"
                  className="pitch-step-btn clipboard-btn"
                  onClick={() => downloadRecording(recording)}
                >
                  ⬇ TÉLÉCHARGER
                </button>
                <button
                  type="button"
                  className="clipboard-clear-x"
                  onClick={() => removeRecording(recording.id)}
                  aria-label={`Supprimer ${recording.name}`}
                  title="Supprimer cette prise"
                >
                  ✕
                </button>
              </div>
            </div>
          ))
        )}
        </section>
       </div>
      </div>

      <nav className="mpc-controls-bar" aria-label="Contrôles transport et performance">
        <button
          type="button"
          className={`ctrl-btn sample-btn ${isSampleEditOpen ? 'active-sample' : ''}`}
          onClick={toggleSampleScreen}
          title="Ouvrir Sample Mode : TRIM / CHOP / TUNE / MODE / FILTER (touche N)"
        >
          ✂ SAMPLE
        </button>
        <button
          type="button"
          className="ctrl-btn undo-btn"
          onClick={handleUndo}
          disabled={historyState.past === 0}
          title="Annuler la dernière action pad ou séquence (Ctrl+Z / Cmd+Z)"
        >
          ↩ UNDO{historyState.past > 0 ? ` (${historyState.past})` : ''}
        </button>
        <button
          type="button"
          className="ctrl-btn undo-btn"
          onClick={handleRedo}
          disabled={historyState.future === 0}
          title="Rétablir (Ctrl+Y / Cmd+Shift+Z)"
        >
          ↪ REDO{historyState.future > 0 ? ` (${historyState.future})` : ''}
        </button>
        <button
          type="button"
          className={`ctrl-btn erase-btn ${isEraseActive ? 'active-erase' : ''}`}
          onClick={toggleErase}
        >
          🧹 ERASE
        </button>
        <button
          type="button"
          className={`ctrl-btn tc-btn ${isInputQuantizeOn ? 'active-tc' : ''}`}
          onClick={applyTimingCorrect}
        >
          📐 TC
        </button>
        <button
          type="button"
          className={`ctrl-btn grid-btn ${isGridOpen ? 'active-grid' : ''}`}
          onClick={toggleGridScreen}
        >
          ⊞ GRID
        </button>
        <button type="button" className="ctrl-btn clear-btn" onClick={clearSequence}>
          🗑 CLEAR
        </button>
        <button
          type="button"
          className={`ctrl-btn ${isMetronomeOn ? 'active-loop' : ''}`}
          onClick={toggleMetronome}
        >
          {isMetronomeOn ? '🔊 CLICK' : '🔈 CLICK'}
        </button>
        <button
          type="button"
          className={`ctrl-btn tap-btn ${isTapping ? 'active-tap' : ''}`}
          onPointerDown={handleTapTempo}
        >
          ⏱ TAP TEMPO
        </button>
        <button
          type="button"
          className={`ctrl-btn repeat-btn ${isNoteRepeatOn ? 'active-repeat' : ''}`}
          onClick={toggleNoteRepeat}
        >
          ⚡ NOTE REPEAT
        </button>
        <button
          type="button"
          className={`ctrl-btn full-btn ${isFullLevelOn ? 'active-full' : ''}`}
          onClick={toggleFullLevel}
        >
          🔊 FULL LEVEL
        </button>
        <button
          type="button"
          className={`ctrl-btn levels-btn ${is16LevelsOn ? 'active-levels' : ''}`}
          onClick={toggle16Levels}
        >
          🎹 16 LEVELS
        </button>
        <button
          type="button"
          className={`ctrl-btn ${isLooping ? 'active-loop' : ''}`}
          onClick={toggleLoop}
        >
          🔁 LOOP
        </button>
        <button type="button" className="ctrl-btn" onClick={stopSequence}>
          ■ STOP
        </button>
        <button
          type="button"
          className={`ctrl-btn ${isPlaying ? 'active-play' : ''}`}
          onClick={playSequence}
        >
          ▶ PLAY
        </button>
        <button
          type="button"
          className={`ctrl-btn ${isRecording ? 'active-rec' : ''}`}
          onClick={toggleRec}
        >
          ● REC
        </button>
      </nav>

      <div className="shift-bar-hint">
        <span>MAINTENIR <kbd>SHIFT</kbd> + PAD POUR LES FONCTIONS</span>
        <span>MODE : <kbd>{layoutMode.toUpperCase()}</kbd></span>
      </div>

      <section className="pads-grid" aria-label="Grille de 16 pads">
        {pads.map((pad, idx) => {
          const semitone = idx - 7;
          const semitoneLabel =
            semitone === 0 ? '0 ST' : semitone > 0 ? `+${semitone} ST` : `${semitone} ST`;
          const pInfo = getPadPitchInfo(
            pad,
            pad.fichierAudio ? audioBuffersRef.current[pad.fichierAudio] : null,
            bpm
          );
          const displayName =
            is16LevelsOn && selectedPad && selectedPad.fichierAudio
              ? `${selectedPad.nom} (${semitoneLabel})`
              : pInfo.shortTag && pad.fichierAudio
              ? `${pad.nom} (${pInfo.shortTag})`
              : pad.nom;
          const displayAudio =
            is16LevelsOn && selectedPad ? selectedPad.fichierAudio : pad.fichierAudio;

          return (
            <div key={pad.id} className="pad-slot">
              <Pad
                id={pad.id}
                nom={displayName}
                touche={pad.touche}
                fichierAudio={displayAudio}
                onPadDown={handlePadDown}
                onPadUp={handlePadUp}
                estActif={
                  activePadId === pad.id ||
                  (is16LevelsOn && idx === 7 && !!selectedPad?.fichierAudio)
                }
                onFilesDrop={chargerFichiersSurPads}
                onClearPad={viderPad}
                onSwapPads={echangerPads}
              />
              <span className={`pad-shift-badge ${shiftPadBadges[idx].className}`}>
                {shiftPadBadges[idx].label}
              </span>
            </div>
          );
        })}
      </section>

      <div className="mpc-palm-rest" aria-hidden="true"></div>
    </main>
  );
}