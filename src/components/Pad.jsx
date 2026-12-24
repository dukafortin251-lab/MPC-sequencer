import { useRef, useState } from 'react';

export default function Pad({
  id,
  nom,
  touche,
  fichierAudio,
  estActif,
  onPadDown,
  onPadUp,
  onFilesDrop,
  onClearPad,
  onSwapPads,
}) {
  const [isHovered, setIsHovered] = useState(false);
  const pointerStartedPadRef = useRef(false);

  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('.pad-actions')) return;
    pointerStartedPadRef.current = !e.shiftKey;
    onPadDown(nom, fichierAudio, id, e.shiftKey);
  };

  const handlePointerUp = () => {
    if (pointerStartedPadRef.current) onPadUp(id);
    pointerStartedPadRef.current = false;
  };

  const handleDragStart = (e) => {
    if (e.target.closest('.pad-actions')) {
      e.preventDefault();
      return;
    }
    if (pointerStartedPadRef.current) onPadUp(id);
    pointerStartedPadRef.current = false;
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
      if (sourcePadId !== id) onSwapPads(sourcePadId, id);
      return;
    }

    const files = Array.from(e.dataTransfer.files).filter(
      (file) =>
        file.type.startsWith('audio/') ||
        /\.(wav|mp3|ogg|flac|m4a|aac)$/i.test(file.name)
    );
    if (files.length > 0) onFilesDrop(id, files);
  };

  const handleFileInput = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) onFilesDrop(id, files);
    e.target.value = '';
  };

  const handleKeyDown = (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) onPadDown(nom, fichierAudio, id, e.shiftKey);
  };

  const handleKeyUp = (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    e.stopPropagation();
    onPadUp(id);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${nom}, touche ${touche.toUpperCase()}${fichierAudio ? '' : ', vide'}`}
      draggable
      className={`mpc-pad ${estActif ? 'active-hit' : ''} ${isHovered ? 'pad-hover' : ''} ${
        !fichierAudio ? 'pad-empty' : ''
      }`}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <span className="pad-touche">{touche.toUpperCase()}</span>
      <span className="pad-name">{nom}</span>

      <div className="pad-actions" onPointerDown={(e) => e.stopPropagation()}>
        {fichierAudio && (
          <button
            type="button"
            className="pad-clear-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClearPad(id);
            }}
            title="Vider ce pad"
            aria-label={`Vider ${nom}`}
          >
            ×
          </button>
        )}

        <label
          className="pad-upload-btn"
          title="Charger des sons"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="file"
            accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,audio/*"
            multiple
            hidden
            onChange={handleFileInput}
          />
          <span aria-hidden="true">📁</span>
          <span className="sr-only">Charger un son sur {nom}</span>
        </label>
      </div>
    </div>
  );
}
