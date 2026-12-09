/** Install optional radar and scroll effects without hiding content. */
export function initMotion(hero) {
  const motionOff = matchMedia('(prefers-reduced-motion: reduce)');
  const revealObserver =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          (entries, observer) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              entry.target.classList.add('revealed');
              observer.unobserve(entry.target);
            }
          },
          { threshold: 0.16 },
        )
      : null;

  const radar = hero.querySelector('.radar');
  const sweep = radar.querySelector('.radar-sweep');
  let radarSweep;
  function playSweep() {
    if (
      !sweep.animate ||
      motionOff.matches ||
      radarSweep?.playState === 'running'
    )
      return;
    radarSweep = sweep.animate(
      [{ transform: 'rotate(-114deg)' }, { transform: 'rotate(246deg)' }],
      { duration: 1_650, easing: 'linear' },
    );
  }

  if ('IntersectionObserver' in window) {
    const sweepObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) playSweep();
        else radarSweep?.cancel();
      },
      { threshold: 0.3 },
    );
    sweepObserver.observe(radar);
  }
  radar.addEventListener('pointerenter', playSweep);

  let tiltFrame = 0;
  let radarWidth = radar.clientWidth;
  let radarHeight = radar.clientHeight;
  let pointerX;
  let pointerY;
  const radarSize =
    typeof ResizeObserver === 'function' &&
    new ResizeObserver(([entry]) => {
      radarWidth = entry.contentRect.width;
      radarHeight = entry.contentRect.height;
    });
  if (radarSize) radarSize.observe(radar);
  radar.addEventListener('pointermove', (event) => {
    if (
      motionOff.matches ||
      event.pointerType !== 'mouse' ||
      !radarWidth ||
      !radarHeight
    )
      return;
    pointerX = event.offsetX / radarWidth - 0.5;
    pointerY = event.offsetY / radarHeight - 0.5;
    if (tiltFrame) return;
    tiltFrame = requestAnimationFrame(() => {
      tiltFrame = 0;
      radar.classList.add('tilting');
      radar.style.setProperty('--tilt-x', -pointerY * 22 + 'deg');
      radar.style.setProperty('--tilt-y', pointerX * 28 + 'deg');
    });
  });
  function resetRadar() {
    cancelAnimationFrame(tiltFrame);
    tiltFrame = 0;
    radar.classList.remove('tilting');
    radar.style.removeProperty('--tilt-x');
    radar.style.removeProperty('--tilt-y');
  }
  radar.addEventListener('pointerleave', resetRadar);
  radar.addEventListener('pointercancel', resetRadar);
  motionOff.addEventListener('change', () => {
    radarSweep?.cancel();
    resetRadar();
  });

  return {
    observe(content, enabled) {
      revealObserver?.disconnect();
      if (!enabled || motionOff.matches) return;
      for (const element of content.querySelectorAll(
        '.stat, .suggested, .activity, .matches-grid .match-card',
      )) {
        revealObserver?.observe(element);
      }
    },
  };
}
