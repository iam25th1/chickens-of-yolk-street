// UI-layer effects: coins arcing to the cash counter, the sale moment (ui/sale.ts), and toasts (kept
// here, drawn in the toast zone by the guide). Nothing here takes a click or moves the screen.
import { animate } from 'animejs';
import { useEffect, useRef } from 'react';
import { useServices } from '../app/services';
import { viewport } from '../app/viewport';
import { motion } from '../motion/ui';
import { Emitter, createStore } from '../state/store';
import { salePlan, takeSaleOrigin } from './sale';

export type UiFx =
  | { kind: 'coins'; from: { x: number; y: number }; count: number }
  /** A sale (the crate, the Market, a buy order filled): from the crate, or from the sell button pressed on a page over the farm. */
  | { kind: 'sale'; from: { x: number; y: number }; coins: number }
  | { kind: 'toast'; text: string; tone?: 'good' | 'bad' }
  | { kind: 'bust'; name: string; sign: string | null };

export const uiFx = new Emitter<UiFx>();

export interface Toast {
  id: number;
  text: string;
  tone: 'good' | 'bad';
  /** When it came (ms): news never waits more than TOAST_MAX_AGE_MS to be seen. */
  born: number;
}
/** The news shown in the toast zone, newest last. */
export const toasts = createStore<{ list: Toast[] }>({ list: [] });
let nextToast = 0;

/** How long news stays on screen (counted only while it is drawn), and the longest it may wait. */
export const TOAST_MS = 4200;
const TOAST_MAX_AGE_MS = 30_000;
/** Which toasts the toast area draws now (it says so as it draws), and how long each has been seen. */
export const drawnToasts = new Set<number>();
const seenMs = new Map<number, number>();
let lastSweep = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = now - lastSweep;
  lastSweep = now;
  for (const id of drawnToasts) seenMs.set(id, (seenMs.get(id) ?? 0) + dt);
  const keep = (t: Toast) => (seenMs.get(t.id) ?? 0) < TOAST_MS && now - t.born < TOAST_MAX_AGE_MS;
  if (toasts.get().list.some((t) => !keep(t))) {
    toasts.set((s) => ({ list: s.list.filter(keep) }));
    for (const id of [...seenMs.keys()]) if (!toasts.get().list.some((t) => t.id === id)) seenMs.delete(id);
  }
}, 200);

function pushToast(text: string, tone: 'good' | 'bad'): void {
  const id = nextToast++;
  toasts.set((s) => ({ list: [...s.list.slice(-3), { id, text, tone, born: Date.now() }] }));
}

uiFx.on((fx) => {
  if (fx.kind === 'toast') pushToast(fx.text, fx.tone ?? 'good');
  else if (fx.kind === 'bust') pushToast(`${fx.name.toUpperCase()} WENT BUST. THEIR HENS ARE AT AUCTION IN THE SHOP.`, 'bad');
});

/** Where an element is, in UI pixels: its top left, or its middle. */
export function uiPoint(el: Element | null, middle = false): { x: number; y: number } | null {
  const ui = el?.closest('.ui') as HTMLElement | null;
  if (!el || !ui) return null;
  const v = viewport.get();
  const r = el.getBoundingClientRect();
  const u = ui.getBoundingClientRect();
  // client rectangles are in CSS pixels; a UI pixel is p / dpr of them
  const s = v.p / v.dpr;
  return { x: Math.round((r.left - u.left + (middle ? r.width / 2 : 0)) / s), y: Math.round((r.top - u.top + (middle ? r.height / 2 : 0)) / s) };
}

/** Where the cash counter is, in UI pixels. */
const cashAt = (): { x: number; y: number } => uiPoint(document.getElementById('cash-counter')) ?? { x: 22, y: 2 };

export function FxLayer() {
  const { assets, audio } = useServices();
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    /** One small coin sprite (the particle sheet's coin), in the layer, never taking a click. */
    const coin = (host: HTMLElement): HTMLDivElement => {
      const frame = assets.frameRects('35-particles', 'coin')[0];
      const atlas = assets.atlasSize('35-particles');
      const c = document.createElement('div');
      c.className = 'sprite fx';
      Object.assign(c.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        width: `${frame?.w ?? 16}px`,
        height: `${frame?.h ?? 16}px`,
        backgroundImage: `url(${assets.url('35-particles')})`,
        backgroundSize: `${atlas.w}px ${atlas.h}px`,
        backgroundPosition: frame ? `${-frame.x}px ${-frame.y}px` : '0 0',
      });
      host.appendChild(c);
      return c;
    };
    return uiFx.on((fx) => {
      const host = layer.current;
      if (!host) return;
      if (fx.kind === 'coins') {
        const to = cashAt();
        for (let i = 0; i < fx.count; i++) {
          const from = { x: fx.from.x - 8 + (Math.random() * 16 - 8), y: fx.from.y - 8 };
          motion.arc(coin(host), from, to, 560 + i * 25, 60 + Math.random() * 30, i * 45);
          if (i % 3 === 0) audio.play('14-coins-small', { delayMs: 560 + i * 70, volume: 0.6 });
        }
        return;
      }
      if (fx.kind !== 'sale') return;
      // the sale moment: the same length for every sale (ui/sale.ts)
      const plan = salePlan(fx.coins);
      const at = takeSaleOrigin(fx.from);
      const to = cashAt();
      audio.play('15-kaching');
      audio.play(plan.cascade, { delayMs: plan.cascadeAt, volume: 0.7 });
      plan.delays.forEach((delay, i) => {
        const c = coin(host);
        c.dataset.ui = 'sale-coin';
        // a short arc, the coins a few pixels apart as they leave
        motion.arc(c, { x: at.x - 8 + (i - (plan.coins - 1) / 2) * 4, y: at.y - 8 }, to, plan.hopMs, 24, delay);
      });
      const label = document.createElement('div');
      label.className = 'display shadowed fx';
      label.dataset.ui = 'sale-label';
      label.textContent = plan.label;
      Object.assign(label.style, { position: 'absolute', left: '0', top: '0', color: '#f6e7c1', whiteSpace: 'nowrap' });
      host.appendChild(label);
      const x = Math.round(at.x - label.offsetWidth / 2);
      const y = Math.round(at.y - 22);
      const box = { y: 0, o: 1 };
      const place = () => {
        label.style.transform = `translate(${x}px, ${Math.round(y + box.y)}px)`;
        label.style.opacity = String(box.o);
      };
      place();
      animate(box, { y: -10, o: [1, 1, 0], duration: plan.labelMs, ease: 'outQuad', onUpdate: place, onComplete: () => label.remove() });
    });
  }, [assets, audio]);

  return <div ref={layer} className="layer" data-ui="fx-layer" style={{ zIndex: 45 }} />;
}
