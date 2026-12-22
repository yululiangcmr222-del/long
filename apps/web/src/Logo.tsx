export function Mark({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <rect x="1" y="1" width="22" height="22" rx="6" fill="currentColor"/>
    <path d="M9 7v8.2c0 1 .6 1.8 1.7 1.8H15" fill="none" stroke="var(--surface)" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
}
