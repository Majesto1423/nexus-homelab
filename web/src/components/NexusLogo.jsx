export default function NexusLogo({ size = 18, color = 'currentColor' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 18V6l12 12V6" />
      <circle cx="6" cy="18" r="2.4" fill={color} stroke="none" />
      <circle cx="6" cy="6" r="2.4" fill={color} stroke="none" />
      <circle cx="18" cy="18" r="2.4" fill={color} stroke="none" />
      <circle cx="18" cy="6" r="2.4" fill={color} stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill={color} stroke="none" />
    </svg>
  );
}
