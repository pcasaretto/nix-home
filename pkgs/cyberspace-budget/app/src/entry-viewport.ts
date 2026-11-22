export function attachEntryViewport(host: HTMLElement): () => void {
  const root = document.documentElement;
  const body = document.body;
  const viewport = window.visualViewport;
  const savedX = window.scrollX;
  const savedY = window.scrollY;
  const owned = new Map<CSSStyleDeclaration, Map<string, { value: string; priority: string }>>();
  const saveProperty = (style: CSSStyleDeclaration, property: string) => {
    let properties = owned.get(style);
    if (!properties) { properties = new Map(); owned.set(style, properties); }
    if (!properties.has(property)) properties.set(property, { value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) });
  };
  const scrollbarGap = Math.max(0, window.innerWidth - root.clientWidth);
  let disposed = false;
  let frame = 0;
  let lastHeight = '';
  let lastTop = '';

  const apply = () => {
    const heightValue = viewport && Number.isFinite(viewport.height) && viewport.height > 0
      ? viewport.height
      : window.innerHeight;
    const topValue = viewport && Number.isFinite(viewport.height) && viewport.height > 0 && Number.isFinite(viewport.offsetTop)
      ? viewport.offsetTop
      : 0;
    const height = `${Math.round(heightValue)}px`;
    const top = `${Math.round(topValue)}px`;
    if (height !== lastHeight) { saveProperty(host.style, '--entry-visual-height'); host.style.setProperty('--entry-visual-height', height); lastHeight = height; }
    if (top !== lastTop) { saveProperty(host.style, '--entry-visual-top'); host.style.setProperty('--entry-visual-top', top); lastTop = top; }
  };
  const schedule = () => {
    if (disposed || frame) return;
    frame = window.requestAnimationFrame(() => { frame = 0; if (!disposed) apply(); });
  };

  // First frame must have dimensions before the modal is painted.
  apply();
  for (const [style, properties] of [[body.style, ['position', 'top', 'left', 'width', 'overflow', 'overscroll-behavior', 'padding-right']], [root.style, ['overflow', 'overscroll-behavior']]] as const) for (const property of properties) saveProperty(style, property);
  const originalPadding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
  body.style.setProperty('position', 'fixed');
  body.style.setProperty('top', `${-savedY}px`);
  body.style.setProperty('left', `${-savedX}px`);
  body.style.setProperty('width', '100%');
  root.style.setProperty('overflow', 'hidden');
  root.style.setProperty('overscroll-behavior', 'contain');
  body.style.setProperty('overflow', 'hidden');
  body.style.setProperty('overscroll-behavior', 'contain');
  if (scrollbarGap > 0) body.style.setProperty('padding-right', `${originalPadding + scrollbarGap}px`);

  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);

  return () => {
    if (disposed) return;
    disposed = true;
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    const scrollBehavior = { value: root.style.getPropertyValue('scroll-behavior'), priority: root.style.getPropertyPriority('scroll-behavior') };
    // Unlock before restoring scroll: a fixed body cannot be scrolled back to its old position.
    for (const [style, properties] of owned) for (const [property, saved] of properties) { if (saved.value) style.setProperty(property, saved.value, saved.priority); else style.removeProperty(property); }
    root.style.setProperty('scroll-behavior', 'auto', 'important');
    if (window.scrollX !== savedX || window.scrollY !== savedY) window.scrollTo(savedX, savedY);
    if (scrollBehavior.value) root.style.setProperty('scroll-behavior', scrollBehavior.value, scrollBehavior.priority); else root.style.removeProperty('scroll-behavior');
  };
}
