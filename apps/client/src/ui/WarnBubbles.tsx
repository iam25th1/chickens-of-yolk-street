// Warnings that belong to something on the farm: a small "!" bubble over that thing (the crate, the
// trough, a worn or broken machine, a full coop), bobbing gently; a tap opens that thing's card, which
// fixes the cause, and the bubble goes as soon as the cause has gone. A refusal about something on the
// farm (not enough eggs in the crate) is its bubble for a few seconds too, never a bar across the farm.
// Hidden while a card or a tour step is up. Drawn by code in the UI's own colours (ink, cream, barn
// red), on whole UI pixels.
import { animate } from 'animejs';
import { useEffect, useRef, useState } from 'react';
import type { FarmState } from '@coys/shared';
import { uiSound, useServices } from '../app/services';
import { viewport } from '../app/viewport';
import { createStore, useStore } from '../state/store';
import { TOAST_MS } from './FxLayer';
import { warnings, type WarnTarget, type Warning } from './Guide';

type Box = { kind: string; id?: string; x: number; y: number; w: number; h: number };
type Targeted = Warning & { target: WarnTarget };

const matches = (t: WarnTarget, b: Box) => b.kind === t.kind && (t.kind === 'machine' ? b.id === t.unlock : t.kind === 'coop' ? b.id === t.coopId : true);
const same = (a: WarnTarget, b: WarnTarget) => JSON.stringify(a) === JSON.stringify(b);

/** Passing warnings (a refusal about something on the farm), one per thing, each for TOAST_MS. */
const passing = createStore<{ list: (Targeted & { id: number })[] }>({ list: [] });
let nextPassing = 0;

/** Says something about a thing on the farm with its "!" bubble for a few seconds (a tap opens its card). */
export function warnAt(target: WarnTarget, text: string): void {
  const id = nextPassing++;
  passing.set((s) => ({ list: [...s.list.filter((w) => !same(w.target, target)), { key: `refused-${target.kind}`, text, target, id }] }));
  setTimeout(() => passing.set((s) => ({ list: s.list.filter((w) => w.id !== id) })), TOAST_MS);
}

function Bubble({ w, at, onOpen }: { w: Warning; at: { x: number; y: number }; onOpen: () => void }) {
  const { audio } = useServices();
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const a = animate(node, { translateY: [0, -2], duration: 560, alternate: true, loop: true, ease: 'inOutSine' });
    return () => {
      a.pause();
    };
  }, []);
  return (
    <button
      ref={el}
      className="warn-bubble"
      data-ui="warn-bubble"
      data-warn={w.key}
      title={w.text}
      aria-label={w.text}
      style={{ left: at.x, top: at.y }}
      onClick={() => {
        uiSound(audio, 'click');
        onOpen();
      }}
    >
      !
    </button>
  );
}

export function WarnBubbles({ farm, boxes, hidden, onOpen }: { farm: FarmState; boxes: () => Box[]; hidden: boolean; onOpen: (t: WarnTarget) => void }) {
  const lasting = warnings(farm).filter((w): w is Targeted => w.target !== null);
  // a passing warning on a thing that already has its bubble adds nothing
  const extra = useStore(passing, (s) => s.list).filter((p) => !lasting.some((w) => same(w.target, p.target)));
  const list: Targeted[] = [...lasting, ...extra];
  const [spots, setSpots] = useState<Record<string, { x: number; y: number }>>({});
  const want = list.map((w) => w.key).join(',');
  // where each warned thing is drawn now (the camera moves, hens walk): read a few times a second
  useEffect(() => {
    if (!want) {
      setSpots({});
      return;
    }
    const read = () => {
      const v = viewport.get();
      const s = v.p / v.dpr; // CSS pixels per UI pixel
      const all = boxes();
      const next: Record<string, { x: number; y: number }> = {};
      for (const w of list) {
        const b = all.find((x) => matches(w.target, x));
        if (!b) continue;
        // above the thing's middle, clear of its top (UI pixels)
        next[w.key] = { x: Math.round((b.x + b.w / 2) / s) - 6, y: Math.max(v.zones.top.h + 2, Math.round(b.y / s) - 18) };
      }
      setSpots((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    read();
    const t = setInterval(read, 250);
    return () => clearInterval(t);
    // the list is rebuilt each render; its keys say when it changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, boxes]);
  if (hidden) return null;
  return (
    <>
      {list.map((w) => {
        const at = spots[w.key];
        return at ? <Bubble key={w.key} w={w} at={at} onOpen={() => onOpen(w.target)} /> : null;
      })}
    </>
  );
}
