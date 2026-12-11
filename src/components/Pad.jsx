import React, { useState } from 'react';

export default function Pad({ 
  id, 
  nom, 
  fichierAudio, 
  touche, 
  onPadDown,
  onPadUp,
  estActif, 
  onFilesDrop, 
  onClearPad, 
  onSwapPads 
}) {
  const [isHovered, setIsHovered] = useState(false);

  const handlePointerDown = (e) => {
    // Ignore le clic droit de la souris
    if (e.button !== undefined && e.button !== 0) return;
    onPadDown(nom, fichierAudio, id);
  };

  const handlePointerUp = () => {
    if (onPadUp) onPadUp(id);
  };

  const handleDragStart = (e) => {
    // Si on commence à glisser le pad, on stoppe l'éventuel Note Repeat en cours
    if (onPadUp) onPadUp(id);
    e.dataTransfer.setData('sourcePadId', id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovered(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovered(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHovered(false);

    const sourcePadId = e.dataTransfer.getData('sourcePadId');
    if (sourcePadId) {
      if (sourcePadId !== id) {
        onSwapPads(sourcePadId, id);
      }
      return;
    }

    const files = Array.from(e.dataTransfer.files).filter(file => 
      file.type.startsWith('audio/') || file.name.endsWith('.wav') || file.name.endsWith('.mp3')
    );

    if (files.length > 0) {
      onFilesDrop(id, files);
    }
  };

  const handleFileInput = (e) => {
    const files = Array.from(e.target.files);
    if (files.length > 0) {
      onFilesDrop(id, files);
    }
  };

  return (
    <button 
      draggable={true}
      onDragStart={handleDragStart}
      className={`mpc-pad ${estActif ? 'active-hit' : ''} ${isHovered ? 'pad-hover' : ''} ${!fichierAudio ? 'pad-empty' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <span className="pad-touche">{touche.toUpperCase()}</span>
      <span className="pad-name">{nom}</span>
      
      <div className="pad-actions" onPointerDown={(e) => e.stopPropagation()}>
        {fichierAudio && (
          <span className="pad-clear-btn" onClick={() => onClearPad(id)} title="Vider ce pad">
            ×
          </span>
        )}
        
        <label className="pad-upload-btn" title="Charger des sons">
          <input 
            type="file" 
            accept=".mp3,.wav,audio/*" 
            multiple 
            style={{ display: 'none' }} 
            onChange={handleFileInput} 
          />
          📁
        </label>
      </div>
    </button>
  );
}