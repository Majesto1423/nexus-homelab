export default function Slider({ label, value, min, max, step = 1, onChange, onStart, onEnd, format = (v) => v }) {
  return (
    <label className="dr-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
        onPointerDown={onStart} onKeyDown={onStart} onPointerUp={onEnd} onKeyUp={onEnd} onBlur={onEnd} />
      <b>{format(value)}</b>
    </label>
  );
}
