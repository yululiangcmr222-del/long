export function finishActivity(activity) {
  if (!activity.isConnected || activity.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    activity.remove();
    return;
  }
  if (activity.dataset.finishing) return;
  activity.dataset.finishing = 'true';
  activity.setAttribute('aria-hidden', 'true');
  const height = activity.getBoundingClientRect().height;
  activity.style.overflow = 'hidden';
  const animation = activity.animate([
    { opacity: 1, height: `${height}px`, marginTop: '12px' },
    { opacity: 0, height: `${height}px`, marginTop: '12px', offset: 0.5 },
    { opacity: 0, height: '0px', marginTop: '0px' },
  ], { duration: 320, easing: 'ease-out', fill: 'forwards' });
  animation.finished.then(() => activity.remove(), () => activity.remove());
}
