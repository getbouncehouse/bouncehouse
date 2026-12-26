// Draws a pane's pointer while a controller there is being a mouse. Runs in the
// top frame only, whose top layer covers every frame. The input itself is given
// to the webview, not made here. Contract: docs/specs/gamepad-routing.md ->
// "Pointer mode".
(() => {
  'use strict';

  const NAME = '__bouncehousePointer';
  if (window !== window.top || Object.prototype.hasOwnProperty.call(window, NAME)) return;

  const SVG = 'http://www.w3.org/2000/svg';
  let arrow = null;
  let covers = 0;

  const make = () => {
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    // Set one by one: a page's content security policy may refuse a style attribute.
    const style = {
      all: 'initial',
      display: 'block',
      position: 'fixed',
      inset: 'auto',
      left: '0',
      top: '0',
      width: '28px',
      height: '36px',
      margin: '0',
      padding: '0',
      border: '0',
      background: 'transparent',
      overflow: 'visible',
      'pointer-events': 'none',
      'z-index': '2147483647',
    };
    for (const [name, value] of Object.entries(style)) el.style.setProperty(name, value, 'important');
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 28 36');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '36');
    const path = document.createElementNS(SVG, 'path');
    // The tip is at the element's corner, which is where the pointer is.
    path.setAttribute('d', 'M1 1v25l6-5.5 4.2 9.8 4.6-2-4.2-9.6H20z');
    path.setAttribute('stroke', '#111');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    el.append(svg);
    if (typeof el.showPopover === 'function') el.setAttribute('popover', 'manual');
    return { el, path };
  };

  // The last thing into the top layer is on top of it: go in again whenever a
  // dialog or a fullscreen element joins.
  const raise = (el) => {
    let now = 0;
    try {
      now = document.querySelectorAll(':modal, :fullscreen').length;
    } catch {}
    const open = typeof el.showPopover !== 'function' || el.matches(':popover-open');
    if (open && now === covers) return;
    covers = now;
    try {
      if (open) el.hidePopover();
      el.showPopover();
    } catch {}
  };

  const show = (at) => {
    if (!at) {
      if (arrow) arrow.el.remove();
      arrow = null;
      return;
    }
    const root = document.documentElement;
    if (!root) return;
    arrow ??= make();
    // A page that rewrites its document drops it.
    if (!arrow.el.isConnected) root.append(arrow.el);
    raise(arrow.el);
    arrow.el.style.setProperty('transform', `translate(${Number(at.x) || 0}px, ${Number(at.y) || 0}px)`, 'important');
    arrow.path.setAttribute('fill', at.held ? '#ffb199' : '#fff');
  };

  Object.defineProperty(window, NAME, { value: show });
})();
