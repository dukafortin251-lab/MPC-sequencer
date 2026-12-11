import { useState, useEffect, useRef } from 'react';
import Pad from './components/Pad.jsx';
import './App.css';

const initialPads = [
  { id: 'pad1', nom: 'Kick', touche: 'a', fichierAudio: '/sons/mon-kick-lourd.wav', volume: 1, pitch: 1 },
  { id: 'pad2', nom: 'Snare', touche: 'z', fichierAudio: '/sons/caisse-claire-sec.wav', volume: 1, pitch: 1 },
  { id: 'pad3', nom: 'Hi-hat', touche: 'e', fichierAudio: '/sons/hi-hat.wav', volume: 1, pitch: 1 },
  { id: 'pad4', nom: 'Open Hat', touche: 'r', fichierAudio: '/sons/open-hat.wav', volume: 1, pitch: 1 },
  { id: 'pad5', nom: 'Perc', touche: 'q', fichierAudio: '/sons/perc.wav', volume: 1, pitch: 1 },
  { id: 'pad6', nom: 'Bass 808', touche: 's', fichierAudio: '/sons/808.wav', volume: 1, pitch: 1 },
  { id: 'pad7', nom: 'FX', touche: 'd', fichierAudio: '/sons/fx.wav', volume: 1, pitch: 1 },
  { id: 'pad8', nom: 'Sample', touche: 'f', fichierAudio: '/sons/melody.wav', volume: 1, pitch: 1 },
  { id: 'pad9', nom: 'Pad 9', touche: 'g', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad10', nom: 'Pad 10', touche: 'h', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad11', nom: 'Pad 11', touche: 'j', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad12', nom: 'Pad 12', touche: 'k', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad13', nom: 'Pad 13', touche: 'w', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad14', nom: 'Pad 14', touche: 'x', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad15', nom: 'Pad 15', touche: 'c', fichierAudio: '', volume: 1, pitch: 1 },
  { id: 'pad16', nom: 'Pad 16', touche: 'v', fichierAudio: '', volume: 1, pitch: 1 },
];

export default function App() {
  const [pads, setPads] = useState(initialPads); 
  const [sequence, setSequence] = useState([]);
  const [isRecording, setIsRecording] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(true);
  
  // --- ÉTATS MÉTRONOME, DÉCOMPTE, TAP, NOTE REPEAT, FULL LEVEL & 16 LEVELS ---
  const [isMetronomeOn, setIsMetronomeOn] = useState(false);
  const [countInBeats, setCountInBeats] = useState(4);
  const [isCounting, setIsCounting] = useState(false);
  const [countdownDisplay, setCountdownDisplay] = useState(0);
  const [isTapping, setIsTapping] = useState(false);
  const [isNoteRepeatOn, setIsNoteRepeatOn] = useState(false);
  const [repeatDivision, setRepeatDivision] = useState(4);
  const [isFullLevelOn, setIsFullLevelOn] = useState(false);
  const [is16LevelsOn, setIs16LevelsOn] = useState(false);
  
  const [activePadId, setActivePadId] = useState(null);
  const [bpm, setBpm] = useState(120);
  const [bars, setBars] = useState(2);
  const [masterVolume, setMasterVolume] = useState(0.8);
  const [lastTouchedPadId, setLastTouchedPadId] = useState('pad1');

  const isRecordingRef = useRef(false);
  const isPlayingRef = useRef(false);
  const isLoopingRef = useRef(true);
  const metronomeRef = useRef(false);
  const noteRepeatRef = useRef(false);
  const repeatDivisionRef = useRef(4);
  const fullLevelRef = useRef(false);
  const is16LevelsRef = useRef(false);
  const lastTouchedPadIdRef = useRef('pad1');

  const startTimeRef = useRef(0);
  const timersRef = useRef([]);
  const padAudiosRef = useRef({});
  const tapTimesRef = useRef([]);
  const repeatTimersRef = useRef({});
  
  const padsRef = useRef(pads);
  const masterVolumeRef = useRef(masterVolume);
  const bpmRef = useRef(bpm);
  const barsRef = useRef(bars);
  const sequenceRef = useRef(sequence);

  useEffect(() => { isRecordingRef.current = isRecording; }, [isRecording]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { isLoopingRef.current = isLooping; }, [isLooping]);
  useEffect(() => { metronomeRef.current = isMetronomeOn; }, [isMetronomeOn]);
  useEffect(() => { noteRepeatRef.current = isNoteRepeatOn; }, [isNoteRepeatOn]);
  useEffect(() => { repeatDivisionRef.current = repeatDivision; }, [repeatDivision]);
  useEffect(() => { fullLevelRef.current = isFullLevelOn; }, [isFullLevelOn]);
  useEffect(() => { is16LevelsRef.current = is16LevelsOn; }, [is16LevelsOn]);
  useEffect(() => { lastTouchedPadIdRef.current = lastTouchedPadId; }, [lastTouchedPadId]);
  useEffect(() => { padsRef.current = pads; }, [pads]);
  useEffect(() => { masterVolumeRef.current = masterVolume; }, [masterVolume]);
  useEffect(() => { bpmRef.current = bpm; }, [bpm]);
  useEffect(() => { barsRef.current = bars; }, [bars]);
  useEffect(() => { sequenceRef.current = sequence; }, [sequence]);

  useEffect(() => {
    const preventDefault = (e) => e.preventDefault();
    window.addEventListener('dragover', preventDefault);
    window.addEventListener('drop', preventDefault);
    return () => {
      window.removeEventListener('dragover', preventDefault);
      window.removeEventListener('drop', preventDefault);
    };
  }, []);

  // --- CALCUL DU PITCH CHROMATIQUE POUR LE MODE 16 LEVELS ---
  // Centre la note originale (0 demi-ton) sur le Pad 8 (index 7) : va de -7 à +8 demi-tons
  const get16LevelsPitch = (padIndex, basePitch = 1) => {
    const semitoneOffset = padIndex - 7;
    return basePitch * Math.pow(2, semitoneOffset / 12);
  };

  // --- LOGIQUE AKAI TAP TEMPO ---
  const handleTapTempo = () => {
    const now = Date.now();
    setIsTapping(true);
    setTimeout(() => setIsTapping(false), 120);

    if (tapTimesRef.current.length > 0 && now - tapTimesRef.current[tapTimesRef.current.length - 1] > 2000) {
      tapTimesRef.current = [];
    }

    tapTimesRef.current.push(now);
    if (tapTimesRef.current.length > 4) {
      tapTimesRef.current.shift();
    }

    if (tapTimesRef.current.length >= 2) {
      let totalInterval = 0;
      for (let i = 1; i < tapTimesRef.current.length; i++) {
        totalInterval += tapTimesRef.current[i] - tapTimesRef.current[i - 1];
      }
      const averageInterval = totalInterval / (tapTimesRef.current.length - 1);
      const calculatedBpm = Math.round(60000 / averageInterval);
      setBpm(Math.max(40, Math.min(240, calculatedBpm)));
    }
  };

  // --- GESTION DES PADS ---
  const chargerFichiersSurPads = (startPadId, files) => {
    setPads(prevPads => {
      const updatedPads = [...prevPads];
      const startIndex = updatedPads.findIndex(p => p.id === startPadId);
      if (startIndex === -1) return prevPads;

      files.forEach((file, index) => {
        const targetIndex = startIndex + index;
        if (targetIndex < updatedPads.length) {
          const newAudioUrl = URL.createObjectURL(file);
          const cleanName = file.name.replace(/\.[^/.]+$/, "").substring(0, 12);
          updatedPads[targetIndex] = {
            ...updatedPads[targetIndex],
            nom: cleanName,
            fichierAudio: newAudioUrl,
            volume: 1,
            pitch: 1
          };
        }
      });
      return updatedPads;
    });
  };

  const viderPad = (padId) => {
    setPads(prevPads => prevPads.map((pad, idx) => 
      pad.id === padId ? { ...pad, nom: `Pad ${idx + 1}`, fichierAudio: '' } : pad
    ));
  };

  const echangerPads = (sourceId, targetId) => {
    setPads(prevPads => {
      const sourceIndex = prevPads.findIndex(p => p.id === sourceId);
      const targetIndex = prevPads.findIndex(p => p.id === targetId);
      if (sourceIndex === -1 || targetIndex === -1) return prevPads;

      const updatedPads = [...prevPads];
      const sourcePad = updatedPads[sourceIndex];
      const targetPad = updatedPads[targetIndex];

      const newSourceName = targetPad.fichierAudio ? targetPad.nom : `Pad ${sourceIndex + 1}`;

      updatedPads[sourceIndex] = {
        ...sourcePad,
        nom: newSourceName,
        fichierAudio: targetPad.fichierAudio,
        volume: targetPad.volume,
        pitch: targetPad.pitch
      };

      updatedPads[targetIndex] = {
        ...targetPad,
        nom: sourcePad.nom,
        fichierAudio: sourcePad.fichierAudio,
        volume: sourcePad.volume,
        pitch: sourcePad.pitch
      };

      return updatedPads;
    });
  };

  const modifierVolumePad = (padId, nouveauVolume) => {
    setPads(prevPads => prevPads.map(pad => pad.id === padId ? { ...pad, volume: parseFloat(nouveauVolume) } : pad));
  };
  const modifierPitchPad = (padId, nouveauPitch) => {
    setPads(prevPads => prevPads.map(pad => pad.id === padId ? { ...pad, pitch: parseFloat(nouveauPitch) } : pad));
  };

  // --- MÉTRONOME ---
  const playMetronomeClick = (isFirstBeat = false) => {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = isFirstBeat ? 1000 : 600; 
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.5 * masterVolumeRef.current, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
    } catch (e) {
      console.log("AudioContext non supporté", e);
    }
  };

  // --- LECTURE MONO / RETRIGGER (Avec support Full Level & Pitch 16 Levels) ---
  const jouerFichierAudio = (fichier, padId, overridePitch = null, overrideVolume = null) => {
    if (!fichier) return;

    // En mode 16 Levels, on utilise une clé audio dédiée pour permettre de jouer une mélodie fluide sans couper la note précédente si besoin, ou retrigger par pad
    const audioKey = padId || 'default';
    if (padAudiosRef.current[audioKey]) {
      padAudiosRef.current[audioKey].pause();
      padAudiosRef.current[audioKey].currentTime = 0;
    }

    const audio = new Audio(fichier);
    const padInfo = padsRef.current.find(p => p.id === padId);
    
    // Si FULL LEVEL est activé, le volume du pad passe à 100% (1.0)
    const baseVol = overrideVolume !== null 
      ? overrideVolume 
      : (fullLevelRef.current ? 1 : (padInfo ? padInfo.volume : 1));
      
    audio.volume = baseVol * masterVolumeRef.current;
    audio.preservesPitch = false; 
    audio.playbackRate = overridePitch !== null ? overridePitch : (padInfo ? padInfo.pitch : 1);

    padAudiosRef.current[audioKey] = audio;

    audio.onended = () => {
      if (padAudiosRef.current[audioKey] === audio) {
        delete padAudiosRef.current[audioKey];
      }
    };

    audio.play().catch((e) => console.log("Erreur audio", e));
  };

  // --- DÉCLENCHEMENT D'UN PAD (Normal ou 16 Levels) ---
  const ajouterSon = (nom, fichier, id) => {
    let targetFile = fichier;
    let targetName = nom;
    let targetPitch = null;
    const effectiveVolume = fullLevelRef.current ? 1 : null;

    if (is16LevelsRef.current) {
      const sourcePad = padsRef.current.find(p => p.id === lastTouchedPadIdRef.current);
      const clickedIndex = padsRef.current.findIndex(p => p.id === id);
      
      if (sourcePad && sourcePad.fichierAudio && clickedIndex !== -1) {
        targetFile = sourcePad.fichierAudio;
        targetName = sourcePad.nom;
        targetPitch = get16LevelsPitch(clickedIndex, sourcePad.pitch);
      }
    } else if (id) {
      // On ne met à jour le pad sélectionné que si on n'est pas en mode 16 Levels
      setLastTouchedPadId(id);
    }

    if (!targetFile) return; 
    jouerFichierAudio(targetFile, id, targetPitch, effectiveVolume);

    if (id) {
      setActivePadId(id);
      setTimeout(() => setActivePadId(null), 90);
    }

    if (isRecordingRef.current) {
      const loopDurationMs = (barsRef.current * 4 * 60000) / bpmRef.current;
      const timeElapsed = (Date.now() - startTimeRef.current) % loopDurationMs; 
      setSequence((prev) => [
        ...prev, 
        { 
          nom: targetName, 
          fichier: targetFile, 
          id, 
          time: timeElapsed,
          customPitch: targetPitch,
          customVolume: effectiveVolume
        }
      ]);
    }
  };

  // --- LOGIQUE NOTE REPEAT (ROLL) ---
  const handlePadDown = (nom, fichier, id, forceRepeat = false) => {
    ajouterSon(nom, fichier, id);

    if (noteRepeatRef.current || forceRepeat) {
      if (repeatTimersRef.current[id]) {
        clearInterval(repeatTimersRef.current[id]);
      }
      const intervalMs = 60000 / (bpmRef.current * repeatDivisionRef.current);
      repeatTimersRef.current[id] = setInterval(() => {
        ajouterSon(nom, fichier, id);
      }, intervalMs);
    }
  };

  const handlePadUp = (id) => {
    if (repeatTimersRef.current[id]) {
      clearInterval(repeatTimersRef.current[id]);
      delete repeatTimersRef.current[id];
    }
  };

  const stopAllNoteRepeats = () => {
    Object.values(repeatTimersRef.current).forEach(clearInterval);
    repeatTimersRef.current = {};
  };

  // --- SÉQUENCEUR ---
  const runSequenceLoop = () => {
    timersRef.current.forEach(timer => clearTimeout(timer));
    timersRef.current = [];

    const beatDurationMs = 60000 / bpmRef.current;
    const totalBeats = barsRef.current * 4;
    const loopDurationMs = totalBeats * beatDurationMs;

    sequenceRef.current.forEach((note) => {
      if (note.time >= loopDurationMs) return; 
      const timer = setTimeout(() => {
        jouerFichierAudio(note.fichier, note.id, note.customPitch ?? null, note.customVolume ?? null);
        if (note.id) {
           setActivePadId(note.id);
           setTimeout(() => setActivePadId(null), 90);
        }
      }, note.time);
      timersRef.current.push(timer);
    });

    if (metronomeRef.current) {
      for (let i = 0; i < totalBeats; i++) {
        const beatTimer = setTimeout(() => {
          playMetronomeClick(i % 4 === 0);
        }, i * beatDurationMs);
        timersRef.current.push(beatTimer);
      }
    }

    const nextLoopTimer = setTimeout(() => {
      if (isLoopingRef.current || isRecordingRef.current) {
        startTimeRef.current += loopDurationMs; 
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
    startTimeRef.current = Date.now();
    runSequenceLoop();
  };

  const stopSequence = () => {
    setIsPlaying(false);
    setIsRecording(false);
    setIsCounting(false);
    stopAllNoteRepeats();
    
    timersRef.current.forEach((timer) => {
      clearTimeout(timer);
      clearInterval(timer);
    });
    timersRef.current = [];

    Object.values(padAudiosRef.current).forEach(audio => {
      audio.pause();
      audio.currentTime = 0;
    });
    padAudiosRef.current = {};
  };

  const toggleRec = () => {
    if (isPlayingRef.current || isCounting) {
      stopSequence();
      return;
    }

    if (countInBeats > 0) {
      setIsCounting(true);
      let beatsLeft = countInBeats;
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
          setIsRecording(true);
          playSequence();
        }
      }, beatDurationMs);
      
      timersRef.current.push(intervalId);
    } else {
      setIsRecording(true);
      playSequence();
    }
  };

  const clearSequence = () => setSequence([]);

  // --- GESTION CLAVIER ---
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.repeat) return;

      if (e.key === 'Shift') {
        setIsNoteRepeatOn(true);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (isPlayingRef.current || isCounting) stopSequence(); else playSequence();
        return;
      }
      if (e.code === 'Enter') {
        e.preventDefault();
        toggleRec();
        return;
      }
      if (e.code === 'Backspace') {
        e.preventDefault();
        setIsLooping(prev => !prev);
        return;
      }
      
      const key = e.key.toLowerCase();
      if (key === 't') {
        e.preventDefault();
        handleTapTempo();
        return;
      }
      if (key === 'l') {
        e.preventDefault();
        setIsFullLevelOn(prev => !prev);
        return;
      }
      if (key === 'm') {
        e.preventDefault();
        setIs16LevelsOn(prev => !prev);
        return;
      }

      const padTrouve = padsRef.current.find(p => p.touche === key);
      if (padTrouve) {
        handlePadDown(padTrouve.nom, padTrouve.fichierAudio, padTrouve.id, e.shiftKey);
      }
    };

    const handleKeyUp = (e) => {
      if (e.key === 'Shift') {
        setIsNoteRepeatOn(false);
        stopAllNoteRepeats();
        return;
      }

      const key = e.key.toLowerCase();
      const padTrouve = padsRef.current.find(p => p.touche === key);
      if (padTrouve) {
        handlePadUp(padTrouve.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', stopAllNoteRepeats);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', stopAllNoteRepeats);
    };
  }, []); 

  const selectedPad = pads.find(p => p.id === lastTouchedPadId);

  return (
    <div className="mpc-container">
      <h1>Mon Mini MPC</h1>

      <div className="mpc-screen">
        <div className="screen-header">
          <div className="screen-status">
            {isRecording && <span className="rec-indicator">● REC</span>}
            {isPlaying && !isRecording && <span className="play-indicator">▶ PLAY</span>}
            {isLooping && <span className="loop-indicator">🔁 LOOP</span>}
            {isNoteRepeatOn && <span className="repeat-indicator">⚡ ROLL</span>}
            {isFullLevelOn && <span className="full-indicator">🔊 FULL LVL</span>}
            {is16LevelsOn && <span className="levels-indicator">🎹 16 LVLS</span>}
          </div>
          
          <div className="seq-params">
            <div>RATE : 
              <select value={repeatDivision} onChange={(e) => setRepeatDivision(Number(e.target.value))} className="lcd-input">
                <option value="1">1/4</option>
                <option value="2">1/8</option>
                <option value="4">1/16</option>
                <option value="6">1/16T</option>
                <option value="8">1/32</option>
              </select>
            </div>
            <div>COUNT : 
              <select value={countInBeats} onChange={(e) => setCountInBeats(Number(e.target.value))} className="lcd-input">
                <option value="0">OFF</option>
                <option value="1">1 Beat</option>
                <option value="2">2 Beats</option>
                <option value="3">3 Beats</option>
                <option value="4">4 Beats</option>
              </select>
            </div>
            <div>BPM : <input type="number" min="40" max="240" value={bpm} onChange={(e) => setBpm(Number(e.target.value))} className="lcd-input" /></div>
            <div>BARS : 
              <select value={bars} onChange={(e) => setBars(Number(e.target.value))} className="lcd-input">
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="4">4</option>
                <option value="8">8</option>
              </select>
            </div>
          </div>
        </div>
        
        {isCounting ? (
          <h2 className="countdown-text">REC IN : {countdownDisplay}</h2>
        ) : (
          <p>
            {is16LevelsOn && selectedPad 
              ? `16 LEVELS : ${selectedPad.nom.toUpperCase()} (-7 à +8 ST)`
              : `Séquence : ${sequence.length} notes enregistrées`}
          </p>
        )}
      </div>

      <div className="mpc-mix-bar">
        <div className="mix-row">
          <div className="vol-control">
            <label>MASTER VOL</label>
            <input type="range" min="0" max="1" step="0.01" value={masterVolume} onChange={(e) => setMasterVolume(parseFloat(e.target.value))} />
          </div>
        </div>
        <hr className="mix-divider" />
        <div className="mix-row">
          <div className="vol-control">
            <label>VOL PAD : <span>{isFullLevelOn ? 'MAX (100%)' : (selectedPad ? selectedPad.nom.toUpperCase() : '')}</span></label>
            <input 
              type="range" 
              min="0" 
              max="1" 
              step="0.01" 
              value={isFullLevelOn ? 1 : (selectedPad ? selectedPad.volume : 1)} 
              onChange={(e) => modifierVolumePad(lastTouchedPadId, e.target.value)} 
              disabled={!selectedPad || isFullLevelOn} 
            />
          </div>
          <div className="vol-control">
            <label>PITCH PAD</label>
            <input type="range" min="0.5" max="2.5" step="0.01" value={selectedPad ? selectedPad.pitch : 1} onChange={(e) => modifierPitchPad(lastTouchedPadId, e.target.value)} disabled={!selectedPad} />
          </div>
        </div>
      </div>

      {/* BOUTONS DE CONTRÔLE AKAI */}
      <div className="mpc-controls-bar">
        <button className="ctrl-btn clear-btn" onClick={clearSequence}>🗑 CLEAR</button>
        <button className={`ctrl-btn ${isMetronomeOn ? 'active-loop' : ''}`} onClick={() => setIsMetronomeOn(!isMetronomeOn)}>
          {isMetronomeOn ? '🔊 CLICK' : '🔈 CLICK'}
        </button>
        <button 
          className={`ctrl-btn tap-btn ${isTapping ? 'active-tap' : ''}`} 
          onPointerDown={handleTapTempo}
          title="Taper 4 fois en rythme (ou touche T)"
        >
          ⏱ TAP TEMPO
        </button>
        <button 
          className={`ctrl-btn repeat-btn ${isNoteRepeatOn ? 'active-repeat' : ''}`} 
          onClick={() => {
            if (isNoteRepeatOn) stopAllNoteRepeats();
            setIsNoteRepeatOn(!isNoteRepeatOn);
          }}
          title="Roulement automatique (ou maintenir Shift)"
        >
          ⚡ NOTE REPEAT
        </button>
        <button 
          className={`ctrl-btn full-btn ${isFullLevelOn ? 'active-full' : ''}`} 
          onClick={() => setIsFullLevelOn(!isFullLevelOn)}
          title="Jouer tous les pads à 100% de volume (ou touche L)"
        >
          🔊 FULL LEVEL
        </button>
        <button 
          className={`ctrl-btn levels-btn ${is16LevelsOn ? 'active-levels' : ''}`} 
          onClick={() => setIs16LevelsOn(!is16LevelsOn)}
          title="Étaler le pad sélectionné sur 16 notes (ou touche M)"
        >
          🎹 16 LEVELS
        </button>
        <button className={`ctrl-btn ${isLooping ? 'active-loop' : ''}`} onClick={() => setIsLooping(!isLooping)}>🔁 LOOP</button>
        <button className="ctrl-btn" onClick={stopSequence}>■ STOP</button>
        <button className={`ctrl-btn ${isPlaying ? 'active-play' : ''}`} onClick={playSequence}>▶ PLAY</button>
        <button className={`ctrl-btn ${isRecording ? 'active-rec' : ''}`} onClick={toggleRec}>● REC</button>
      </div>

      <div className="pads-grid">
        {pads.map((pad, idx) => {
          // Affichage dynamique en mode 16 LEVELS
          const semitone = idx - 7;
          const semitoneLabel = semitone === 0 ? '0 ST' : (semitone > 0 ? `+${semitone} ST` : `${semitone} ST`);
          const displayName = is16LevelsOn && selectedPad && selectedPad.fichierAudio
            ? `${selectedPad.nom} (${semitoneLabel})`
            : pad.nom;
          const displayAudio = is16LevelsOn && selectedPad
            ? selectedPad.fichierAudio
            : pad.fichierAudio;

          return (
            <Pad 
              key={pad.id} 
              id={pad.id} 
              nom={displayName} 
              touche={pad.touche} 
              fichierAudio={displayAudio} 
              onPadDown={handlePadDown}
              onPadUp={handlePadUp}
              estActif={activePadId === pad.id || (is16LevelsOn && idx === 7 && !!selectedPad?.fichierAudio)} 
              onFilesDrop={chargerFichiersSurPads}
              onClearPad={viderPad}
              onSwapPads={echangerPads}
            />
          );
        })}
      </div>
      
      <div className="mpc-palm-rest"></div>
    </div>
  );
}