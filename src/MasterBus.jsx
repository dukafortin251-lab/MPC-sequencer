import { useEffect, useRef, useState } from 'react';
import { MASTER_PRESETS, masterBus } from './masterBusAudio';
import './MasterBus.css';

const MIN_DB = -48;
const MAX_DB = 3;
const PEAK_HOLD_MS = 1200;
const dbToNorm = (db) => Math.max(0, Math.min(1, (db - MIN_DB) / (MAX_DB - MIN_DB)));

export default function MasterBus() {
  const [busState, setBusState] = useState(() => masterBus.getState());
  const [clipped, setClipped] = useState(false);

  const canvasRef = useRef(null);
  const dbReadoutRef = useRef(null);
  const clippedRef = useRef(false);
  const meterRef = useRef({
    lastTs: 0,
    peakL: MIN_DB,
    peakR: MIN_DB,
    rmsL: MIN_DB,
    rmsR: MIN_DB,
    holdL: MIN_DB,
    holdR: MIN_DB,
    holdTimeL: 0,
    holdTimeR: 0,
    grSmooth: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;

    let rafId = null;

    function resize() {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }

    function drawBar(x, yTop, barW, innerH, pDb, rDb, hDb, grad) {
      g.fillStyle = '#181c22';
      g.fillRect(x, yTop, barW, innerH);

      const pH = dbToNorm(pDb) * innerH;
      g.save();
      g.globalAlpha = 0.4;
      g.fillStyle = grad;
      g.fillRect(x, yTop + innerH - pH, barW, pH);
      g.restore();

      const rH = dbToNorm(rDb) * innerH;
      g.fillStyle = grad;
      g.fillRect(x, yTop + innerH - rH, barW, rH);

      if (hDb > MIN_DB + 0.5) {
        const hy = yTop + innerH - dbToNorm(hDb) * innerH;
        g.fillStyle = hDb >= -0.3 ? '#ff3b30' : '#f4f6fa';
        g.fillRect(x, hy - 1, barW, 2);
      }
    }

    function drawFrame(now) {
      rafId = requestAnimationFrame(drawFrame);

      const m = meterRef.current;
      const dt = m.lastTs ? Math.min(0.1, (now - m.lastTs) / 1000) : 1 / 60;
      m.lastTs = now;

      const data = masterBus.readMeters();
      const inPeakL = data ? data.mL.peakDb : MIN_DB;
      const inPeakR = data ? data.mR.peakDb : MIN_DB;
      const inRmsL = data ? data.mL.rmsDb : MIN_DB;
      const inRmsR = data ? data.mR.rmsDb : MIN_DB;
      const rawGr = data ? data.rawGr : 0;

      m.peakL = Math.max(inPeakL, m.peakL - 26 * dt);
      m.peakR = Math.max(inPeakR, m.peakR - 26 * dt);
      m.rmsL = Math.max(inRmsL, m.rmsL - 18 * dt);
      m.rmsR = Math.max(inRmsR, m.rmsR - 18 * dt);

      if (inPeakL >= m.holdL) {
        m.holdL = inPeakL;
        m.holdTimeL = now;
      } else if (now - m.holdTimeL > PEAK_HOLD_MS) {
        m.holdL = Math.max(MIN_DB, m.holdL - 30 * dt);
      }

      if (inPeakR >= m.holdR) {
        m.holdR = inPeakR;
        m.holdTimeR = now;
      } else if (now - m.holdTimeR > PEAK_HOLD_MS) {
        m.holdR = Math.max(MIN_DB, m.holdR - 30 * dt);
      }

      m.grSmooth = rawGr < m.grSmooth ? rawGr : Math.min(0, m.grSmooth + 18 * dt);

      if (data && !clippedRef.current && (inPeakL >= -0.3 || inPeakR >= -0.3)) {
        clippedRef.current = true;
        setClipped(true);
      }

      if (dbReadoutRef.current) {
        const maxHold = Math.max(m.holdL, m.holdR);
        dbReadoutRef.current.textContent = maxHold <= MIN_DB + 0.5 ? '-∞ dB' : `${maxHold.toFixed(1)} dB`;
      }

      const { w, h } = resize();
      const padTop = 8;
      const padBot = 20;
      const innerH = h - padTop - padBot;
      const barW = Math.max(10, Math.floor((w - 46) / 3));
      const xL = 6;
      const xR = xL + barW + 4;
      const xGR = w - barW - 6;

      g.clearRect(0, 0, w, h);

      const grad = g.createLinearGradient(0, padTop + innerH, 0, padTop);
      grad.addColorStop(0.0,  '#22c55e');
      grad.addColorStop(0.68, '#84cc16');
      grad.addColorStop(0.84, '#f59e0b');
      grad.addColorStop(0.95, '#ef4444');
      grad.addColorStop(1.0,  '#ff2e2e');

      drawBar(xL, padTop, barW, innerH, m.peakL, m.rmsL, m.holdL, grad);
      drawBar(xR, padTop, barW, innerH, m.peakR, m.rmsR, m.holdR, grad);

      g.fillStyle = '#181c22';
      g.fillRect(xGR, padTop, barW, innerH);
      const grNorm = Math.max(0, Math.min(1, -m.grSmooth / 24));
      g.fillStyle = '#ff9442';
      g.fillRect(xGR, padTop, barW, grNorm * innerH);

      g.fillStyle = '#6f7785';
      g.font = '9px ui-monospace, Menlo, monospace';
      g.textAlign = 'center';
      const midX = (xR + barW + xGR) / 2;
      [0, -6, -12, -24, -36].forEach((db) => {
        const ty = padTop + innerH - dbToNorm(db) * innerH;
        g.fillText(String(db), midX, ty + 3);
      });

      g.fillStyle = '#9aa3b2';
      g.fillText('L', xL + barW / 2, h - 6);
      g.fillText('R', xR + barW / 2, h - 6);
      g.fillText('GR', xGR + barW / 2, h - 6);
    }

    rafId = requestAnimationFrame(drawFrame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleParam = (key, value) => {
    setBusState(masterBus.update({ [key]: value, bypass: false, activePreset: null }));
  };

  const resetClip = () => {
    clippedRef.current = false;
    meterRef.current.holdL = MIN_DB;
    meterRef.current.holdR = MIN_DB;
    setClipped(false);
  };

  const volPercent = Math.round(busState.volume * 100);

  return (
    <section className="master-bus" aria-label="Compresseur master et VU-mètre">
      <header className="master-header">
        <h3>MASTER BUS</h3>
        <nav className="master-presets" aria-label="Presets compresseur">
          {Object.keys(MASTER_PRESETS).map((name) => {
            const active = busState.activePreset === name;
            return (
              <button
                key={name}
                type="button"
                aria-pressed={active}
                className={active ? 'is-active' : ''}
                onClick={() => setBusState(masterBus.setPreset(name))}
              >
                {name}
              </button>
            );
          })}
        </nav>
      </header>

      <section className="master-body">
        <figure className="master-meter">
          <canvas
            ref={canvasRef}
            id="masterVuCanvas"
            width={124}
            height={170}
            role="img"
            aria-label="VU-mètre stéréo L R et réduction de gain"
          />
          <figcaption className="master-meter-meta">
            <output ref={dbReadoutRef}>-∞ dB</output>
            <button
              type="button"
              className={`clip-led${clipped ? ' is-clipped' : ''}`}
              title="Cliquer pour réinitialiser"
              onClick={resetClip}
            >
              CLIP
            </button>
          </figcaption>
        </figure>

        <fieldset className="master-controls">
          <legend className="sr-only">Réglages du bus master</legend>

          <label className="master-param" htmlFor="masterThresh">
            <strong>Thresh</strong>
            <input
              id="masterThresh"
              type="range"
              min={-40}
              max={0}
              step={0.5}
              value={busState.threshold}
              onChange={(e) => handleParam('threshold', parseFloat(e.target.value))}
            />
            <output>{busState.threshold} dB</output>
          </label>

          <label className="master-param" htmlFor="masterRatio">
            <strong>Ratio</strong>
            <input
              id="masterRatio"
              type="range"
              min={1}
              max={20}
              step={0.5}
              value={busState.ratio}
              onChange={(e) => handleParam('ratio', parseFloat(e.target.value))}
            />
            <output>{busState.ratio}:1</output>
          </label>

          <label className="master-param" htmlFor="masterMakeup">
            <strong>Makeup</strong>
            <input
              id="masterMakeup"
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={busState.makeup}
              onChange={(e) => handleParam('makeup', parseFloat(e.target.value))}
            />
            <output>+{busState.makeup} dB</output>
          </label>

          <label className="master-param" htmlFor="masterVolume">
            <strong>Master</strong>
            <input
              id="masterVolume"
              type="range"
              min={0}
              max={125}
              step={1}
              value={volPercent}
              onChange={(e) => setBusState(masterBus.update({ volume: parseFloat(e.target.value) / 100 }))}
            />
            <output>{volPercent}%</output>
          </label>

          <button
            type="button"
            className={`limiter-btn${busState.limiterOn ? ' is-active' : ''}`}
            aria-pressed={busState.limiterOn}
            onClick={() => setBusState(masterBus.update({ limiterOn: !busState.limiterOn }))}
          >
            SAFETY LIMIT -1 dB
          </button>
        </fieldset>
      </section>
    </section>
  );
}