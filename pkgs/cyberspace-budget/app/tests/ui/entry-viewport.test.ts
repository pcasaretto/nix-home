import { afterEach, describe, expect, it, vi } from 'vitest';
// @vitest-environment jsdom
import { attachEntryViewport } from '../../src/entry-viewport';

class FakeVisualViewport extends EventTarget {
  height = 500;
  offsetTop = 0;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('entry viewport lock', () => {
  it('writes initial valid viewport synchronously and coalesces updates', () => {
    const viewport = new FakeVisualViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 700);
    let next = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { const id = ++next; frames.set(id, cb); return id; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const host = document.createElement('div');
    const scroll = vi.fn(); vi.stubGlobal('scrollTo', scroll);
    vi.stubGlobal('scrollX', 7); vi.stubGlobal('scrollY', 123);
    const disposer = attachEntryViewport(host);
    expect(host.style.getPropertyValue('--entry-visual-height')).toBe('500px');
    expect(host.style.getPropertyValue('--entry-visual-top')).toBe('0px');
    viewport.height = 420.4; viewport.offsetTop = 12.6;
    viewport.dispatchEvent(new Event('resize')); viewport.dispatchEvent(new Event('scroll'));
    expect(frames.size).toBe(1);
    const [id, cb] = [...frames.entries()][0]; frames.delete(id); cb(0);
    vi.stubGlobal('scrollX', 0); vi.stubGlobal('scrollY', 0);
    expect(host.style.getPropertyValue('--entry-visual-height')).toBe('420px');
    expect(host.style.getPropertyValue('--entry-visual-top')).toBe('13px');
    host.style.setProperty('--entry-visual-height', '900px');
    disposer();
    expect(frames.size).toBe(0);
    expect(host.style.getPropertyValue('--entry-visual-height')).toBe('');
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('falls back, preserves unrelated styles, adds scrollbar gap, and restores changed scroll once', () => {
    vi.stubGlobal('visualViewport', undefined); vi.stubGlobal('innerHeight', 610);
    vi.stubGlobal('scrollX', 7); vi.stubGlobal('scrollY', 123);
    const html = document.documentElement, body = document.body;
    html.style.cssText = 'color: red; overflow: auto';
    body.style.cssText = 'position: relative; top: 2px; margin: 0; padding-right: 10px';
    vi.stubGlobal('innerWidth', 1000); Object.defineProperty(html, 'clientWidth', { configurable: true, value: 980 });
    const calls: number[][] = []; vi.stubGlobal('scrollTo', (...args: number[]) => { expect(body.style.position).toBe('relative'); expect(html.style.overflow).toBe('auto'); expect(html.style.scrollBehavior).toBe('auto'); calls.push(args); });
    const host = document.createElement('div');
    const dispose = attachEntryViewport(host);
    expect(host.style.getPropertyValue('--entry-visual-height')).toBe('610px');
    expect(host.style.getPropertyValue('--entry-visual-top')).toBe('0px');
    expect(body.style.position).toBe('fixed');
    expect(body.style.paddingRight).toBe('30px');
    html.style.setProperty('color', 'blue'); body.style.setProperty('margin-left', '4px');
    vi.stubGlobal('scrollX', 0); vi.stubGlobal('scrollY', 0);
    dispose(); dispose();
    expect(html.style.color).toBe('blue');
    expect(body.style.marginLeft).toBe('4px');
    expect(body.style.position).toBe('relative');
    expect(body.style.paddingRight).toBe('10px');
    expect(calls).toEqual([[7, 123]]);
  });
});
