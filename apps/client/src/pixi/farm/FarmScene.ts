// The farm world. It mirrors the server's farm state (sync) and turns server events into motion
// and sound (onEvent). It never decides an outcome: eggs, sales and builds come from the server.
//
// The farm fills the free part of the window (layout.ts) and draws in a fixed layer order
// (layers.ts): ground, ground animation, the conveyor's floor, then every object, hen and egg sorted
// by its feet, machine name plates and particles. Machines stand on their own labelled pads. With
// land beside the home plot the farm is bigger than the window, and its camera (camera.ts) looks
// round it; with the home plot alone the camera never moves.
import { animate, createTimeline, steps } from 'animejs';
import { ColorMatrixFilter, Container, Graphics, RenderTexture, Sprite, Text, type Renderer } from 'pixi.js';
import { coopCapacity, type CoopKind, type FarmState, type HenView, type LaidEgg, type LandId, type UnlockId } from '@coys/shared';
import type { Viewport } from '../../app/viewport';
import type { AssetStore } from '../../assets/store';
import type { AudioEngine, LoopHandle } from '../../audio/audio';
import { settings } from '../../state/settings';
import { dayElapsed, isNight, sameDay, type ClientEvent } from '../../state/game';
import { FrameSprite } from '../FrameSprite';
import { Fx } from '../Fx';
import type { Scene } from '../host';
import { HenActor } from './HenActor';
import { WorldLayers } from './layers';
import { canLook, cameraOn, clampCamera, farmCamera, inView, type Lookable } from './camera';
import { MIN_H, MIN_W, connectionGaps, coopAt, coopSlots, farmLayout, labelSpot, specPoint, troughSpots, type Box, type FarmLayout, type Point } from './layout';
import { carry, eggClear, freeSpot, hatchSpots, movementAreas, nearestFree, pickRegion, travel, type Areas } from './movement';

const MAX_VISIBLE_HENS = 40;
/** Several new hens hatch this far apart. */
const HATCH_STAGGER_MS = 420;
const TILE = 16;
/** How long an egg takes from the ground to the crate on the conveyor (the server collects it at 5 s). */
const RIDE_MS = 4200;
/** How fast the arrow keys and WASD move the camera, in world pixels a millisecond. */
const KEY_PAN = 0.3;
/** The fence tiles in the farm tileset (row 6): the rail, a post, the gate. */
const RAIL_TILE: [number, number] = [0, 6];
const POST_TILE: [number, number] = [1, 6];
const GATE_TILE: [number, number] = [3, 6];
/** The tilled furrows (row 2), the south orchard's beds. */
const BED_TILE: [number, number] = [2, 2];

/** Something on the farm the player clicked. */
export type WorldTarget =
  | { kind: 'hen'; hen: HenView }
  | { kind: 'crate' }
  | { kind: 'feed' }
  | { kind: 'coop'; coopId: string }
  | { kind: 'farmhouse' }
  | { kind: 'sign' }
  | { kind: 'machine'; unlock: UnlockId };

/** The hover highlight: a little brighter, nothing else changes. */
const HOVER = new ColorMatrixFilter();
HOVER.brightness(1.28, false);

export interface FarmHooks {
  collect(eggId: string): Promise<boolean>;
  /** Opens the card for a clicked world object. */
  open(target: WorldTarget): void;
  /** Coins fly from a world point to the cash counter (drawn in the UI layer). */
  coins(from: Point, count: number): void;
  /** A sale's moment in the UI layer (coins to the counter, the label, the till), from the crate. */
  sale(from: Point, coins: number): void;
}

interface GroundEgg {
  egg: LaidEgg;
  s: FrameSprite;
  pending: boolean;
}

const MACHINE_ROWS: Record<Exclude<UnlockId, 'conveyor'>, { id: string; idle: string; run: string }> = {
  grader: { id: '19-egg-grader', idle: 'idle', run: 'running' },
  hopper: { id: '21-feed-hopper', idle: 'idle', run: 'refilling' },
  cart: { id: '20-delivery-cart', idle: 'idle', run: 'moving' },
  clerk: { id: '22-sales-clerk', idle: 'idle', run: 'stamping' },
};

/** The worn and broken looks of each machine (made from its own art; see coys-assets 18c to 22c). */
const WEAR_SHEET: Record<Exclude<UnlockId, 'conveyor'>, string> = { grader: '19c-egg-grader-wear', cart: '20c-delivery-cart-wear', hopper: '21c-feed-hopper-wear', clerk: '22c-sales-clerk-wear' };

export const MACHINE_NAME: Record<UnlockId, string> = { conveyor: 'CONVEYOR', grader: 'GRADER', cart: 'DELIVERY CART', hopper: 'FEED HOPPER', clerk: 'SALES CLERK' };

/** The label a world thing shows on hover or tap (the layout object it names), if it has one. */
function labelOf(t: WorldTarget): { name: string; text: string } | null {
  if (t.kind === 'machine') return { name: t.unlock, text: MACHINE_NAME[t.unlock] };
  if (t.kind === 'crate') return { name: 'crate', text: 'CRATE' };
  if (t.kind === 'feed') return { name: 'trough', text: 'TROUGH AND FEED' };
  if (t.kind === 'farmhouse') return { name: 'farmhouse', text: 'FARMHOUSE' };
  // the farm's own sign by the path opens the Market
  if (t.kind === 'sign') return { name: 'sign', text: 'MARKET' };
  return null;
}

/** A rival farm whose sign stands at the farm's edge. */
export interface RivalSign {
  sign: string;
  name: string;
  bust: boolean;
}

export class FarmScene implements Scene, Lookable {
  readonly root = new Container();
  readonly fit = 'farm' as const;
  private readonly layers = new WorldLayers();
  private readonly fx: Fx;
  private readonly night = new Graphics();
  private readonly animated: FrameSprite[] = [];
  private readonly hens = new Map<string, HenActor>();
  /** Eggs new hens are hatching from, until their shells fade. */
  private readonly hatchEggs = new Set<FrameSprite>();
  /** Every hen id in the last farm state (shown or not), so a new one is told apart from one not shown. */
  private lastHenIds: Set<string> | null = null;
  /** New hens waiting to hatch: they hatch once nothing covers the farm (no page or modal open). */
  private pendingHatch: HenActor[] = [];
  private held = false;
  private readonly coops = new Map<string, { s: FrameSprite; kind: CoopKind; plot: number; swungAt: number; nextCreak: number }>();
  private readonly machines = new Map<UnlockId, FrameSprite>();
  private belt: FrameSprite[] = [];
  /** Broken machines: their smoke puffs (a timer each); worn ones: their wobble. */
  private readonly smoke = new Map<UnlockId, ReturnType<typeof setInterval>>();
  private readonly wobble = new Map<UnlockId, ReturnType<typeof animate>>();
  /** Each machine's look (as built, worn, broken), and each belt tile's own row. */
  private readonly looks = new Map<UnlockId, 'normal' | 'worn' | 'broken'>();
  private readonly beltRow = new WeakMap<FrameSprite, string>();
  private readonly eggs = new Map<string, GroundEgg>();
  private readonly spawned = new Set<string>();
  private readonly farmhouse: FrameSprite;
  private readonly sign: FrameSprite;
  private readonly trough: FrameSprite;
  private sack: FrameSprite;
  private sackId = '13-sack-standard';
  private readonly crate: FrameSprite;
  private farm: FarmState | null = null;
  private nightOn = false;
  private ambience: { day: LoopHandle | null; night: LoopHandle | null; snore: LoopHandle | null } = { day: null, night: null, snore: null };
  private machineLoops = new Map<string, LoopHandle>();
  private roostIndex = 0;
  private ground: Sprite | null = null;
  private readonly decor: FrameSprite[] = [];
  /** The one name label on screen (hover, tap, or a machine's arrival), and when it goes. */
  private label: Container | null = null;
  private labelTimer: ReturnType<typeof setTimeout> | null = null;
  private plotsKey = '';
  private rivals: { s: FrameSprite; sign: string; bust: boolean }[] = [];
  private layout: FarmLayout = farmLayout(MIN_W, MIN_H, { w: 0, h: 0 });
  private areasCache: { key: string; areas: Areas } | null = null;
  private view = { x: 0, y: 0, w: 640, h: 360 };
  /** The farm area the viewport gives (the home plot's size) and the plots of land the farm owns. */
  private area = { w: MIN_W, h: MIN_H, guide: { w: 0, h: 0 } };
  private landIds: LandId[] = [];
  /** The camera's corner (world pixels; whole pixels on screen), the keys held, and whether the farm is being dragged. */
  private cam = { x: 0, y: 0 };
  private camTween: ReturnType<typeof animate> | null = null;
  /** The crate's settle after a sale (a new sale restarts it). */
  private crateSettle: ReturnType<typeof animate> | null = null;
  private steer = { x: 0, y: 0 };
  private dragged = false;
  /** Fence tiles a new plot's moment is still putting up (left out of the baked ground until they pop up). */
  private rising = new Set<string>();
  /** Plots bought while a page or modal covered the farm: their moment plays once it is in view. */
  private pendingLand: LandId[] = [];
  /** What the baked ground shows (coops and machines change its pads and plots). */
  private groundKey = '';
  private k = 2;
  private readonly targetsList = new Map<FrameSprite, () => WorldTarget>();
  /** The layout debug overlay (?debug=layout): anchors, art bounds, footprints and connections. */
  private readonly debugLayer: Graphics | null = typeof location !== 'undefined' && new URLSearchParams(location.search).get('debug') === 'layout' ? new Graphics() : null;
  private readonly loose = new Set<FrameSprite>();

  constructor(
    private readonly assets: AssetStore,
    private readonly audio: AudioEngine,
    private readonly renderer: Renderer,
    private readonly hooks: FarmHooks,
  ) {
    this.fx = new Fx(assets);
    this.layers.by.fx.addChild(this.fx.layer);
    this.night.alpha = 0;
    this.root.addChild(this.layers.root, this.night);

    this.farmhouse = this.clickable(this.place(new FrameSprite(assets, ['16-farmhouse'], 'day')), () => ({ kind: 'farmhouse' }));
    this.sign = this.clickable(this.place(new FrameSprite(assets, ['17-sign-farm'], 'sway').desync()), () => ({ kind: 'sign' }));
    this.trough = this.clickable(this.place(new FrameSprite(assets, ['14-trough'], 'full')), () => ({ kind: 'feed' }));
    this.sack = this.clickable(this.place(new FrameSprite(assets, [this.sackId], 'idle')), () => ({ kind: 'feed' }));
    this.crate = this.clickable(this.place(new FrameSprite(assets, ['12-crate'], 'empty')), () => ({ kind: 'crate' }));

    this.ambience.day = audio.loop('39-day', { volume: 0.45, fadeMs: 1200 });
  }

  /** Adds a sprite to the depth layer (sorted by its feet) and to the animation list. */
  private place<T extends FrameSprite>(s: T, at?: Point): T {
    if (at) s.position.set(at.x, at.y);
    this.layers.add('depth', s);
    this.animated.push(s);
    return s;
  }

  private moveTo(s: Container, at: Point): void {
    s.position.set(Math.round(at.x), Math.round(at.y));
    WorldLayers.resort(s);
  }

  /**
   * Makes a world object answer the pointer: brighter on hover, the pointer cursor, a click sound
   * and its card on click. The hit box is the art's own box, a pixel larger all round.
   */
  private clickable<T extends FrameSprite>(s: T, target: () => WorldTarget): T {
    s.eventMode = 'static';
    s.cursor = 'pointer';
    s.hitBox(1);
    s.on('pointerover', () => {
      s.filters = [HOVER];
      const l = labelOf(target());
      if (l) this.showLabel(l.name, l.text);
    });
    s.on('pointerout', () => {
      s.filters = [];
      this.hideLabel();
    });
    s.on('pointertap', () => {
      // letting go after dragging the farm round is not a click
      if (this.dragged) return;
      this.audio.play('35-click', { volume: 0.6 });
      const l = labelOf(target());
      if (l) this.showLabel(l.name, l.text, 1500);
      this.hooks.open(target());
    });
    this.targetsList.set(s, target);
    s.once('destroyed', () => this.targetsList.delete(s));
    return s;
  }

  /**
   * Every clickable thing on screen with its box in CSS pixels, and the ground eggs. Read only; the
   * automated checks use it to find what to click (the world is drawn, not in the DOM).
   */
  targets(): { kind: string; id?: string; x: number; y: number; w: number; h: number }[] {
    const box = (s: Container) => {
      const b = s.getBounds();
      return { x: Math.round(b.minX), y: Math.round(b.minY), w: Math.round(b.maxX - b.minX), h: Math.round(b.maxY - b.minY) };
    };
    const out: { kind: string; id?: string; x: number; y: number; w: number; h: number }[] = [];
    for (const [s, t] of this.targetsList) {
      if (s.destroyed || !s.visible) continue;
      const v = t();
      out.push({ kind: v.kind, id: v.kind === 'hen' ? v.hen.id : v.kind === 'machine' ? v.unlock : v.kind === 'coop' ? v.coopId : undefined, ...box(s) });
    }
    for (const [id, g] of this.eggs) if (!g.pending && !g.s.destroyed) out.push({ kind: 'egg', id, ...box(g.s) });
    return out;
  }

  /** Eggs hatching now, with their feet in CSS pixels (for checks). */
  hatching(): { x: number; y: number }[] {
    return [...this.hatchEggs].filter((s) => !s.destroyed).map((s) => {
      const p = this.layers.root.toGlobal({ x: s.x, y: s.y });
      return { x: Math.round(p.x), y: Math.round(p.y) };
    });
  }

  /** New land's moment, for checks: fence posts up on screen now, and fence tiles still to go up. */
  landMomentState(): { posts: number; waiting: number } {
    return { posts: this.layers.by.floor.children.filter((c) => c.label === 'land-post' && !c.destroyed).length, waiting: this.rising.size + this.pendingLand.length };
  }

  /** The draw order, for checks: layer, kind and foot position of everything in the world. */
  drawOrder(): { layer: string; label: string; y: number }[] {
    return this.layers.drawOrder().map((e) => ({ layer: e.layer, label: e.obj.label ?? '', y: Math.round(e.obj.y) }));
  }

  /** The straw yard's box in CSS pixels (where hens lay), for the tour's spotlight. */
  yardBox(): { x: number; y: number; w: number; h: number } {
    const y = this.layout.yard;
    const a = this.layers.root.toGlobal({ x: y.left, y: y.top });
    const b = this.layers.root.toGlobal({ x: y.right, y: y.bottom });
    return { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(b.x - a.x), h: Math.round(b.y - a.y) };
  }

  private unplace(s: FrameSprite): void {
    const i = this.animated.indexOf(s);
    if (i >= 0) this.animated.splice(i, 1);
    s.destroy();
  }

  /** A farm point where it is in the farm area now (world pixels from the area's corner, the camera taken off). */
  toStage(p: Point): Point {
    const c = this.camera();
    return { x: p.x - c.x, y: p.y - c.y };
  }

  // ---- camera ---------------------------------------------------------------------------------

  /** The camera's corner on whole world pixels (the host draws the world from it). */
  camera(): Point {
    return { x: Math.round(this.cam.x), y: Math.round(this.cam.y) };
  }

  /** Whether the farm is on screen and bigger than the farm area. */
  lookable(): boolean {
    return !!this.root.parent && canLook(this.layout);
  }

  pan(dx: number, dy: number): void {
    this.camTween?.pause();
    this.camTween = null;
    this.setCam({ x: this.cam.x + dx, y: this.cam.y + dy });
  }

  hold(dir: { x: number; y: number }): void {
    this.steer = dir;
    if (dir.x || dir.y) {
      this.camTween?.pause();
      this.camTween = null;
    }
  }

  setDragging(on: boolean): void {
    this.dragged = on;
    if (on) this.hideLabel();
  }

  /** Back to the home plot (HOME). */
  goHome(): void {
    this.glide({ x: 0, y: 0 });
  }

  /** Centres the camera on a farm point (the small map). */
  lookAt(p: Point): void {
    this.glide(clampCamera({ x: Math.round(p.x - this.layout.w / 2), y: Math.round(p.y - this.layout.h / 2) }, this.layout));
  }

  /** Brings a box into view if the camera does not show it (a coop built, land bought). */
  private reveal(box: Box): void {
    const c = this.camera();
    const mid = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    if (!inView(mid, c, this.layout)) this.glide(cameraOn(box, this.layout));
  }

  /** Moves the camera there: a short glide, or at once with reduce motion on. */
  private glide(to: Point): void {
    this.camTween?.pause();
    this.camTween = null;
    const end = clampCamera(to, this.layout);
    if (settings.get().reduceMotion) return this.setCam(end);
    const k = { x: this.cam.x, y: this.cam.y };
    this.camTween = animate(k, { x: end.x, y: end.y, duration: 520, ease: 'inOutQuad', onUpdate: () => this.setCam(k), onComplete: () => (this.camTween = null) });
  }

  private setCam(p: Point): void {
    const c = clampCamera(p, this.layout);
    const before = this.camera();
    this.cam = c;
    const after = this.camera();
    if (before.x !== after.x || before.y !== after.y) this.publishCamera();
  }

  /** Tells the small map where the camera is and what the farm is. */
  private publishCamera(): void {
    const l = this.layout;
    const c = this.camera();
    farmCamera.set({
      on: canLook(l),
      x: c.x,
      y: c.y,
      w: l.w,
      h: l.h,
      world: l.world,
      plots: [{ id: 'home', box: { left: 0, top: 0, right: l.w, bottom: l.h } }, ...l.land.map((p) => ({ id: p.id, box: p.box }))],
    });
  }

  // ---- layout ---------------------------------------------------------------------------------

  /** Where hens may walk now (movement.ts): the layout's yard and path, round what stands there. */
  private get areas(): Areas {
    const built = (this.farm?.coops ?? []).map((c) => c.plot);
    const unlocks = this.farm?.unlocks ?? [];
    const key = `${this.layout.w}x${this.layout.h}|${this.landIds.join()}|${built.join()}|${unlocks.join()}`;
    if (this.areasCache?.key !== key) this.areasCache = { key, areas: movementAreas(this.layout, { builtPlots: built, unlocks }) };
    return this.areasCache.areas;
  }

  /**
   * The window shows this part of the world. The farm fills the free area (v.farm.w x v.farm.h);
   * grass runs on under the HUD to the window's edges, so there is no border.
   */
  resize(view: { x: number; y: number; w: number; h: number }, v: Viewport): void {
    this.view = view;
    this.k = v.farm.k;
    this.area = { w: v.farm.w, h: v.farm.h, guide: v.farm.guide };
    this.relayout();
  }

  /**
   * Lays the farm out again for the farm area and the land it owns. Hens and eggs on the ground keep
   * their place in the composition, in world units, as it re-flows; the camera stays on the farm.
   */
  private relayout(): void {
    const before = this.areas;
    this.layout = farmLayout(this.area.w, this.area.h, this.area.guide, this.landIds);
    const after = this.areas;
    if (before !== after) {
      for (const a of this.hens.values()) a.carry((p) => carry(p, before, after));
      for (const g of this.eggs.values()) {
        if (g.pending || g.s.destroyed) continue;
        const to = carry({ x: g.s.x, y: g.s.y }, before, after);
        g.s.position.set(to.x, to.y);
      }
    }
    this.cam = clampCamera(this.cam, this.layout);
    this.groundKey = '';
    this.rebake();
    this.arrange();
    this.publishCamera();
  }

  /**
   * The part of the world the ground covers: whatever the window can show from anywhere the camera
   * can go (with the home plot alone, just the window).
   */
  private bakeBox(): Box {
    const v = this.view;
    const l = this.layout;
    return { left: Math.floor(l.world.left + v.x), top: Math.floor(l.world.top + v.y), right: Math.ceil(l.world.right - l.w + v.x + v.w), bottom: Math.ceil(l.world.bottom - l.h + v.y + v.h) };
  }

  /** Bakes the ground again when the window, the land, the coops or the machines changed. */
  private rebake(): void {
    const b = this.bakeBox();
    const key = `${b.left},${b.top},${b.right},${b.bottom}|${this.landIds.join()}|${[...this.rising].join()}|${(this.farm?.unlocks ?? []).join()}|${(this.farm?.coops ?? []).map((c) => c.plot).join()}`;
    if (key === this.groundKey) return;
    this.groundKey = key;
    this.ground?.destroy(true);
    this.ground = this.bakeGround(b.left, b.top, b.right - b.left, b.bottom - b.top);
    this.layers.by.ground.addChild(this.ground);
    this.night.clear().rect(b.left, b.top, b.right - b.left, b.bottom - b.top).fill({ color: 0x3b4f7a, alpha: 0.24 });
  }

  /** Puts every fixed thing on its spot for the current layout. */
  private arrange(): void {
    const l = this.layout;
    this.moveTo(this.farmhouse, l.farmhouse);
    this.moveTo(this.sign, l.sign);
    this.moveTo(this.trough, l.trough);
    this.moveTo(this.sack, l.sack);
    this.moveTo(this.crate, l.crate);
    for (const c of this.coops.values()) {
      const plot = coopAt(l, c.plot);
      if (plot) this.moveTo(c.s, plot);
    }
    for (const [u, s] of this.machines) if (u !== 'conveyor') this.moveTo(s, l.machines[u]);
    if (this.belt.length) this.layBelt(false);
    // grass and straw that move, props, the rivals' signs
    for (const s of this.decor.splice(0)) {
      this.layers.by.groundAnim.removeChild(s);
      this.unplace(s);
    }
    const anim: [string, number, number][] = [
      ['grass-sway', 8, 64],
      ['grass-sway', l.w - 40, 96],
      ['grass-sway', Math.round(l.w / 2), 88],
      ['straw-flutter', l.yard.left + 40, l.yard.top + 30],
      ['straw-flutter', l.yard.right - 60, l.yard.top + 70],
      ['straw-flutter', Math.round((l.yard.left + l.yard.right) / 2) - 70, l.yard.bottom - 30],
    ];
    for (const [row, x, y] of anim) {
      const s = new FrameSprite(this.assets, ['23-farm-tileset'], row).desync();
      s.position.set(Math.round(x / TILE) * TILE + TILE / 2, Math.round(y / TILE) * TILE + TILE / 2);
      this.layers.add('groundAnim', s);
      this.animated.push(s);
      this.decor.push(s);
    }
    for (const p of l.props) this.decor.push(this.place(new FrameSprite(this.assets, ['24-farm-props'], p.row).desync(), p));
    // the land's props, and grass and straw that move on it
    for (const [name, o] of Object.entries(l.spec.objects)) if (name.startsWith('prop-')) this.decor.push(this.place(new FrameSprite(this.assets, ['24-farm-props'], o.row).desync(), o.at));
    for (const p of l.land) {
      for (const [row, x, y] of [
        ['grass-sway', p.box.left + 40, p.box.top + 24],
        ['straw-flutter', p.pasture.left + 30, p.pasture.top + 20],
        ['straw-flutter', p.pasture.right - 40, p.pasture.bottom - 16],
      ] as const) {
        const s = new FrameSprite(this.assets, ['23-farm-tileset'], row).desync();
        s.position.set(Math.round(x / TILE) * TILE + TILE / 2, Math.round(y / TILE) * TILE + TILE / 2);
        this.layers.add('groundAnim', s);
        this.animated.push(s);
        this.decor.push(s);
      }
    }
    const built = new Set((this.farm?.coops ?? []).map((c) => c.plot));
    for (const { plot, at } of coopSlots(l)) {
      if (!built.has(plot)) this.decor.push(this.place(new FrameSprite(this.assets, ['24-farm-props'], 'signpost').desync(), { x: at.x - 20, y: at.y - 6 }));
    }
    this.rivals.forEach((r, i) => {
      const at = l.rivals[i];
      if (at) this.moveTo(r.s, at);
    });
    this.drawLayoutDebug();
  }

  /**
   * The layout debug overlay: each object's art bounds (thin box), footprint (filled strip) and
   * anchor (white cross), its connection points (cyan), and every connection as a line, green when
   * it lines up within one world pixel and red when it does not. Shown only with ?debug=layout.
   */
  private drawLayoutDebug(): void {
    const g = this.debugLayer;
    if (!g) return;
    if (!g.parent) this.layers.by.fx.addChild(g);
    const l = this.layout;
    g.clear();
    g.rect(l.yard.left, l.yard.top, l.yard.right - l.yard.left, l.yard.bottom - l.yard.top).stroke({ color: 0xffe066, width: 0.5, alpha: 0.8 });
    if (l.guide.right > 0) g.rect(l.guide.left, l.guide.top, l.guide.right - l.guide.left, l.guide.bottom - l.guide.top).fill({ color: 0x000000, alpha: 0.12 });
    for (const o of Object.values(l.spec.objects)) {
      g.rect(o.box.left, o.box.top, o.box.right - o.box.left, o.box.bottom - o.box.top).stroke({ color: 0xffa300, width: 0.5, alpha: 0.9 });
      g.rect(o.footprint.left, o.footprint.top, o.footprint.right - o.footprint.left, o.footprint.bottom - o.footprint.top).fill({ color: 0xffa300, alpha: 0.45 });
      g.moveTo(o.at.x - 2, o.at.y).lineTo(o.at.x + 2, o.at.y).moveTo(o.at.x, o.at.y - 2).lineTo(o.at.x, o.at.y + 2).stroke({ color: 0xffffff, width: 1 });
      for (const p of Object.values(o.points)) g.rect(p.x - 1, p.y - 1, 2, 2).fill({ color: 0x3ff0ff });
    }
    for (const { c, gap } of connectionGaps(l)) {
      const color = gap <= 1 ? 0x37d65b : 0xff3030;
      const a = specPoint(l, c.kind === 'meet' ? c.a : c.point);
      const b = c.kind === 'meet' ? specPoint(l, c.b) : specPoint(l, c.span[0]);
      const b2 = c.kind === 'over' ? specPoint(l, c.span[1]) : null;
      if (!a || !b) continue;
      if (b2) g.moveTo(b.x, b.y).lineTo(b2.x, b2.y).stroke({ color, width: 1, alpha: 0.9 });
      g.moveTo(a.x, a.y).lineTo(b2 ? Math.max(Math.min(a.x, Math.max(b.x, b2.x)), Math.min(b.x, b2.x)) : b.x, b.y).stroke({ color, width: 1 });
      g.circle(a.x, a.y, 2.5).stroke({ color, width: 1 });
    }
  }

  /**
   * A thing's name label: shown while the pointer is over it, for a moment after a tap, and once
   * when a machine arrives; never more than one at a time, placed where it covers nothing else.
   */
  private showLabel(name: string, text: string, ms = 0): void {
    this.hideLabel();
    const plate = new Container();
    const tx = new Text({ text, style: { fontFamily: 'Silkscreen', fontSize: 8, fill: 0xf6e7c1 }, resolution: this.k });
    tx.roundPixels = true;
    const w = Math.ceil(tx.width) + 6;
    const spot = labelSpot(this.layout, name, w);
    if (!spot) return;
    const bg = new Graphics().rect(0, 0, w, 11).fill({ color: 0x2a160c, alpha: 0.85 });
    tx.position.set(3, 1);
    plate.addChild(bg, tx);
    plate.position.set(spot.left, spot.top);
    plate.label = `label:${name}`;
    this.layers.by.labels.addChild(plate);
    this.label = plate;
    if (ms) this.labelTimer = setTimeout(() => this.hideLabel(), ms);
  }

  private hideLabel(): void {
    if (this.labelTimer) clearTimeout(this.labelTimer);
    this.labelTimer = null;
    if (this.label && !this.label.destroyed) this.label.destroy({ children: true });
    this.label = null;
  }

  /** Grass, straw yard, path, machine pads and the fence with its gate, drawn once per window size. */
  private bakeGround(x0: number, y0: number, w: number, h: number): Sprite {
    const l = this.layout;
    const g = new Container();
    const tile = (cx: number, cy: number, x: number, y: number) => {
      const t = new Sprite(this.assets.region('23-farm-tileset', cx * 128, cy * 128, 128, 128));
      t.position.set(x - x0, y - y0);
      g.addChild(t);
    };
    const left = Math.floor(x0 / TILE) * TILE;
    const top = Math.floor(y0 / TILE) * TILE;
    // grass varies by position, not by chance, so a resize does not reshuffle the field
    for (let y = top; y < y0 + h; y += TILE) for (let x = left; x < x0 + w; x += TILE) tile(Math.abs((x * 7 + y * 13) / TILE) % 4, 0, x, y);
    const yl = Math.floor((l.yard.left - 8) / TILE) * TILE;
    const yt = Math.floor((l.yard.top - 8) / TILE) * TILE;
    for (let y = yt; y < l.yard.bottom + 12; y += TILE) for (let x = yl; x < l.yard.right + 12; x += TILE) tile(Math.abs((x * 3 + y * 5) / TILE) % 2, 3, x, y);
    // the land's straw pastures and the orchard's tilled beds
    for (const p of l.land) {
      const pl = Math.floor((p.pasture.left - 8) / TILE) * TILE;
      const pt = Math.floor((p.pasture.top - 8) / TILE) * TILE;
      for (let y = pt; y < p.pasture.bottom + 12; y += TILE) for (let x = pl; x < p.pasture.right + 12; x += TILE) tile(Math.abs((x * 3 + y * 5) / TILE) % 2, 3, x, y);
      for (const b of p.beds) for (let y = b.top; y < b.bottom; y += TILE) for (let x = b.left; x < b.right; x += TILE) tile(BED_TILE[0], BED_TILE[1], x, y);
    }
    // pads of packed dirt under the machines on the farm (the belt is its own station)
    for (const u of this.farm?.unlocks ?? []) {
      if (u === 'conveyor') continue;
      const pad = l.pads[u];
      const y = Math.floor(pad.top / TILE) * TILE;
      for (let x = Math.floor(pad.left / TILE) * TILE; x < pad.right; x += TILE) tile(Math.abs(x / TILE) % 2, 2, x, y);
    }
    // empty coop plots: a square of dirt waiting for a coop
    const built = new Set((this.farm?.coops ?? []).map((c) => c.plot));
    for (const { plot, at: p } of coopSlots(l)) {
      if (built.has(plot)) continue;
      const y0 = Math.round((p.y - 32) / TILE) * TILE;
      const x0 = Math.round((p.x - 32) / TILE) * TILE;
      for (const y of [y0, y0 + TILE]) for (let x = x0; x < x0 + 4 * TILE; x += TILE) tile(1, 2, x, y);
    }
    // the path from the farmhouse door down through the gate
    for (let y = Math.floor(l.path.top / TILE) * TILE; y < y0 + h; y += TILE) for (const x of [l.path.x - TILE, l.path.x]) tile(0, 2, x, y);
    // the fence along the outline, a gate where the path crosses it (tiles a new plot is still
    // putting up are left out: they pop up in its moment)
    for (const t of fenceTiles(l, left, x0 + w, top, y0 + h)) if (!this.rising.has(`${t.x},${t.y}`)) tile(t.tile[0], t.tile[1], t.x, t.y);
    const rt = RenderTexture.create({ width: Math.ceil(w), height: Math.ceil(h), scaleMode: 'nearest' });
    this.renderer.render({ container: g, target: rt });
    g.destroy({ children: true });
    const s = new Sprite(rt);
    s.position.set(x0, y0);
    s.label = 'ground';
    return s;
  }

  // ---- rivals ---------------------------------------------------------------------------------

  /** The rival farms' signs at the farm's edge: swaying while they trade, tipped over once bust. */
  setRivals(list: RivalSign[]): void {
    const want = list.slice(0, this.layout.rivals.length);
    if (want.length === this.rivals.length && want.every((r, i) => this.rivals[i]?.sign === r.sign && this.rivals[i]?.bust === r.bust)) return;
    for (const r of this.rivals) this.unplace(r.s);
    this.rivals = want.map((r, i) => {
      const s = this.place(new FrameSprite(this.assets, [r.sign], r.bust ? 'tip-over' : 'sway').desync(), this.layout.rivals[i]);
      if (r.bust) s.still('tip-over', 3);
      s.label = `rival:${r.name}`;
      return { s, sign: r.sign, bust: r.bust };
    });
  }

  // ---- state ----------------------------------------------------------------------------------

  sync(farm: FarmState): void {
    const first = this.farm === null;
    this.farm = farm;
    // land bought: the farm grows (its moment plays once the farm is in view)
    const land = farm.land ?? [];
    if (land.join() !== this.landIds.join()) {
      const before = this.layout;
      const fresh = land.filter((id) => !this.landIds.includes(id));
      this.landIds = [...land];
      if (!first) {
        // the new fence waits to go up in the moment
        const had = new Set(fenceTiles(before, -4096, 4096, -4096, 4096).map((t) => `${t.x},${t.y}`));
        const next = farmLayout(this.area.w, this.area.h, this.area.guide, this.landIds);
        for (const t of fenceTiles(next, -4096, 4096, -4096, 4096)) if (!had.has(`${t.x},${t.y}`)) this.rising.add(`${t.x},${t.y}`);
        this.pendingLand.push(...fresh);
      }
      this.relayout();
    }
    const l = this.layout;

    // hens: show up to MAX_VISIBLE_HENS, keeping the ones already on screen (they persist by id).
    // A hen new to the farm (bought, from the auction, at random) always gets a place, the longest
    // shown making room on a farm over the limit, and hatches from an egg at a coop's door.
    const present = new Set(farm.hens.map((h) => h.id));
    const before = this.lastHenIds;
    this.lastHenIds = present;
    const born = new Set(first || !before ? [] : farm.hens.filter((h) => !before.has(h.id)).map((h) => h.id));
    const keep = [...this.hens.keys()].filter((id) => present.has(id) && !born.has(id));
    const shown = [
      ...farm.hens.filter((h) => born.has(h.id)),
      ...farm.hens.filter((h) => keep.includes(h.id)),
      ...farm.hens.filter((h) => !keep.includes(h.id) && !born.has(h.id)),
    ].slice(0, MAX_VISIBLE_HENS);
    const ids = new Set(shown.map((h) => h.id));
    for (const [id, actor] of this.hens) {
      if (!ids.has(id)) {
        actor.sprite.destroy();
        this.hens.delete(id);
      }
    }
    const fresh: HenActor[] = [];
    for (const h of shown) {
      if (this.hens.has(h.id)) continue;
      const others = [...this.hens.values()].map((a) => a.position);
      const areas = this.areas;
      const actor = new HenActor(this.assets, h, freeSpot(areas, others));
      this.clickable(actor.sprite, () => ({ kind: 'hen', hen: this.farm?.hens.find((x) => x.id === h.id) ?? h }));
      actor.sprite.label = `hen:${h.id}`;
      this.hens.set(h.id, actor);
      this.layers.add('depth', actor.sprite);
      if (born.has(h.id)) fresh.push(actor);
    }
    // they wait, unseen, until the farm is in view (a page or the shop may still be open)
    for (const a of fresh) a.awaitHatch(this.areas.arrive);
    this.pendingHatch.push(...fresh);

    // coops: at rest the door is shut and nothing moves
    for (const c of farm.coops) {
      const have = this.coops.get(c.id);
      const plot = coopAt(l, c.plot) ?? l.plots[0];
      if (!plot) continue;
      if (!have) {
        const s = this.clickable(this.place(new FrameSprite(this.assets, [`15-coop-${c.kind}`], 'idle').still('idle', 0), plot), () => ({ kind: 'coop', coopId: c.id }));
        s.label = `coop:${c.id}`;
        this.coops.set(c.id, { s, kind: c.kind, plot: c.plot, swungAt: 0, nextCreak: performance.now() + 20_000 + Math.random() * 40_000 });
      } else if (have.kind !== c.kind) {
        have.kind = c.kind;
        have.s.setSheets([`15-coop-${c.kind}`]);
        have.s.still('idle', 0);
      }
    }

    // machines bought with unlocks
    for (const u of farm.unlocks) this.ensureMachine(u, false);
    for (const u of farm.unlocks) this.machineCondition(u);
    const plotsKey = farm.coops.map((c) => c.plot).join();
    if (plotsKey !== this.plotsKey) {
      this.plotsKey = plotsKey;
      this.rebake();
      this.arrange();
    } else this.rebake();

    this.trough.rest(this.troughRow());
    const sackId = `13-sack-${farm.feedTier}`;
    if (sackId !== this.sackId) {
      this.sackId = sackId;
      this.unplace(this.sack);
      this.sack = this.clickable(this.place(new FrameSprite(this.assets, [sackId], 'idle'), l.sack), () => ({ kind: 'feed' }));
    }
    this.crate.rest(this.crateRow());

    // eggs collected elsewhere (or already, after a reconnect) leave the ground
    for (const e of farm.layPlan) {
      const g = this.eggs.get(e.id);
      if (g && e.collected && !g.pending) {
        this.eggs.delete(e.id);
        this.flyToCrate(g.s, 0, () => undefined);
      }
    }
    // a new day's plan: yesterday's eggs still on the ground went into the crate at the close
    const plan = new Set(farm.layPlan.map((e) => e.id));
    let i = 0;
    for (const [id, g] of this.eggs) {
      if (plan.has(id) || g.pending) continue;
      this.eggs.delete(id);
      this.flyToCrate(g.s, 40 * i++, () => undefined);
    }
    for (const id of this.spawned) if (!plan.has(id)) this.spawned.delete(id);
  }

  /** Full while there is feed for the active tier (hens eat it at dawn), empty when it has run out. */
  private troughRow(): string {
    const f = this.farm;
    if (!f) return 'empty';
    return (f.feedGrams[f.feedTier] ?? 0) > 0 || f.fedToday > 0 ? 'full' : 'empty';
  }

  private crateRow(): string {
    const c = this.farm?.crate;
    const n = c ? c.white + c.cream + c.brown + c.golden : 0;
    return n === 0 ? 'empty' : n < 20 ? 'half' : n < 60 ? 'full' : 'overflow';
  }

  private get hasConveyor(): boolean {
    return this.farm?.unlocks.includes('conveyor') ?? false;
  }

  /** The belt: one continuous run of whole tiles from the field, under the grader, to the crate's side. */
  private layBelt(boot: boolean): void {
    for (const s of this.belt) s.destroy();
    this.belt = [];
    const c = this.layout.conveyor;
    for (let x = c.from; x < c.to; x += TILE) {
      const row = x === c.from ? 'start' : x + TILE >= c.to ? 'end' : 'horizontal';
      const s = new FrameSprite(this.assets, ['18b-conveyor-clean'], row);
      this.beltRow.set(s, row);
      s.position.set(x + TILE / 2, c.y);
      s.label = 'conveyor';
      this.clickable(s, () => ({ kind: 'machine', unlock: 'conveyor' }));
      this.layers.add('floor', s);
      this.belt.push(s);
      if (boot) {
        s.alpha = 0;
        animate(s, { alpha: 1, duration: 120, delay: (x - c.from) * 2, ease: steps(2) });
      }
    }
  }

  private ensureMachine(u: UnlockId, boot: boolean): void {
    if (u === 'conveyor') {
      if (this.belt.length) return;
      this.layBelt(boot);
      this.machines.set('conveyor', this.belt[0] as FrameSprite);
      this.machineLoops.set('conveyor', this.audio.loop('25-conveyor', { volume: 0.18, fadeMs: 800 }) as LoopHandle);
      if (boot) this.arrival('conveyor');
      return;
    }
    if (this.machines.has(u)) return;
    const m = MACHINE_ROWS[u];
    const at = this.layout.machines[u];
    const s = this.clickable(this.place(new FrameSprite(this.assets, [m.id], m.idle).desync(), at), () => ({ kind: 'machine', unlock: u }));
    s.label = `machine:${u}`;
    this.machines.set(u, s);
    if (u === 'grader') this.machineLoops.set('grader', this.audio.loop('26-sorter', { volume: 0.14, fadeMs: 800 }) as LoopHandle);
    if (!boot) return;
    // arrival: pop into place on its pad, puff steam, run one cycle, settle, and the pad glows
    const k = { s: 0.2 };
    animate(k, { s: [0.2, 1.2, 1], duration: 520, ease: 'outBack(2)', onUpdate: () => s.squash(k.s, k.s) });
    s.play(m.run, { restart: true });
    setTimeout(() => s.play(m.idle), 1600);
    this.fx.burst('steam-puff', at.x, at.y - 18, { count: 3, spread: 8, rise: 0.02 });
    this.arrival(u);
  }

  /** The machine's pad flashes a few times and its name shows, so the player sees where it went. */
  private arrival(u: UnlockId): void {
    this.showLabel(u, MACHINE_NAME[u], 3000);
    const pad = this.layout.pads[u];
    const ring = new Graphics().rect(pad.left - 2, pad.top - 2, pad.right - pad.left + 4, pad.bottom - pad.top + 4).stroke({ color: 0xf2c94c, width: 2 });
    this.layers.by.labels.addChild(ring);
    animate(ring, { alpha: [1, 0, 1, 0, 1, 0], duration: 1800, ease: steps(6), onComplete: () => ring.destroy() });
  }

  // ---- events ---------------------------------------------------------------------------------

  onEvent(e: ClientEvent): void {
    const l = this.layout;
    switch (e.kind) {
      case 'hensBought':
        // the new hens hatch in the yard (sync, which runs first, starts their eggs)
        break;
      case 'feedBought': {
        const hopper = this.machines.get('hopper');
        if (e.auto && hopper) {
          // the hopper pours grain into the trough
          hopper.play('refilling', { loop: false, restart: true, onDone: () => hopper.play('idle') });
          this.fx.burst('dust-puff', l.trough.x + 20, l.trough.y - 8, { count: 2, spread: 6 });
        } else {
          this.sack.play('tip', {
            loop: false,
            restart: true,
            onDone: () => {
              this.sack.play('pour');
              setTimeout(() => this.sack.play('idle'), 1300);
            },
          });
        }
        this.audio.play('28-grain');
        this.trough.play('spill', { loop: false, restart: true });
        break;
      }
      case 'coopBuilt': {
        const plot = coopAt(l, e.plot);
        const coop = this.coops.get(e.coopId);
        if (!plot || !coop) break;
        // a coop built on land out of view: the camera goes to look
        this.reveal({ left: plot.x - 40, top: plot.y - 90, right: plot.x + 40, bottom: plot.y + 20 });
        coop.s.play('build', { loop: false, restart: true, onDone: () => coop.s.still('idle', 0) });
        const k = { y: 0.1 };
        createTimeline()
          .add(k, { y: [0.1, 1.25], duration: 380, ease: 'outQuad', onUpdate: () => coop.s.squash(1 + (1 - k.y) * 0.4, k.y) })
          .add(k, {
            y: [1.25, 0.85, 1],
            duration: 420,
            ease: 'outElastic(1, .5)',
            onUpdate: () => coop.s.squash(1 + (1 - k.y) * 0.4, k.y),
            onBegin: () => {
              this.fx.burst('dust-puff', plot.x, plot.y, { count: 4, spread: 18 });
            },
          });
        this.audio.play('21-build');
        this.audio.play('07-chorus', { delayMs: 900, volume: 0.8 });
        let n = 0;
        for (const actor of this.hens.values()) {
          if (n++ > 6) break;
          actor.walkTo(travel(actor.position, nearestFree({ x: Math.round(plot.x + (Math.random() * 40 - 20)), y: Math.round(plot.y + 14 + Math.random() * 10) }, this.areas), this.areas));
        }
        break;
      }
      case 'landBought':
        // the moment plays in update() once nothing covers the farm (sync queued it)
        break;
      case 'coopUpgraded': {
        const coop = this.coops.get(e.coopId);
        if (!coop) break;
        coop.s.play('upgrade', { loop: false, restart: true, onDone: () => coop.s.still('idle', 0) });
        const plot = coopAt(l, coop.plot);
        if (plot) this.fx.burst('dust-puff', plot.x, plot.y, { count: 4, spread: 18 });
        this.audio.play('21-build');
        break;
      }
      case 'unlockBought':
        this.ensureMachine(e.unlock, true);
        this.audio.play('24-machine');
        break;
      case 'machineBroke': {
        // the breakdown: a last sputter, a clunk, smoke, and it stops
        const at = this.machineSpot(e.unlock);
        const s = this.machineSprites(e.unlock);
        for (const x of s) x.play(e.unlock === 'conveyor' ? 'horizontal' : MACHINE_ROWS[e.unlock].run, { restart: true });
        this.audio.play('22-boing', { volume: 0.7 });
        this.audio.play('32-collapse', { delayMs: 380, volume: 0.6 });
        setTimeout(() => {
          this.fx.burst('dust-puff', at.x, at.y - 10, { count: 4, spread: 12, rise: 0.03 });
          this.fx.burst('steam-puff', at.x, at.y - 22, { count: 3, spread: 8, rise: 0.04 });
          this.machineCondition(e.unlock);
        }, 400);
        break;
      }
      case 'machineRepaired': {
        // the repair: hammer taps, a shine, and it starts up again
        const at = this.machineSpot(e.unlock);
        for (const ms of [0, 220, 440]) this.audio.play('21-build', { delayMs: ms, volume: 0.5 });
        setTimeout(() => {
          this.fx.burst('sparkle', at.x, at.y - 20, { count: 6, spread: 14, rise: 0.02 });
          this.audio.play('24-machine', { volume: 0.7 });
          this.machineCondition(e.unlock);
          for (const x of this.machineSprites(e.unlock)) {
            const k = { s: 1 };
            animate(k, { s: [1, 1.12, 1], duration: 360, ease: 'outBack(2)', onUpdate: () => x.squash(k.s, k.s) });
          }
        }, 620);
        break;
      }
      case 'collected': {
        const g = this.eggs.get(e.eggId);
        if (!g) break;
        this.eggs.delete(e.eggId);
        if (!e.auto) {
          this.fx.burst('sparkle', g.s.x, g.s.y - 6);
          this.audio.play('08-egg-pop');
        }
        this.flyToCrate(g.s, 0, () => this.audio.play('12-crate', { volume: 0.5, minGapMs: 60 }));
        break;
      }
      case 'sold':
        this.saleMoment(e.totalMilli);
        break;
      case 'orderFilled':
        // a buy order filled from the crate (or the player's own offer bought): a sale like any other
        if (e.side === 'sell') this.saleMoment(e.qty * e.priceMilli);
        break;
      case 'cardResolved':
        if (e.auto) this.machines.get('clerk')?.play('stamping', { loop: false, restart: true, onDone: () => this.machines.get('clerk')?.play('idle') });
        break;
      case 'contractDelivered':
        this.cartTrip();
        break;
      case 'dayEnded':
        this.haul(e.summary.autoCollected);
        break;
      case 'newDay':
        this.audio.play('37-crow');
        this.audio.play('45-new-day', { delayMs: 700 });
        break;
      case 'crash':
        if (e.on) {
          this.audio.play('33-siren');
          this.audio.play('45-market-crash', { delayMs: 300 });
        }
        break;
      case 'rivalBust': {
        const r = this.rivals.find((x) => x.sign && !x.bust && x.s.label === `rival:${e.name}`);
        if (r) {
          r.bust = true;
          r.s.play('tip-over', { loop: false, restart: true, onDone: () => r.s.still('tip-over', 3) });
        }
        for (let i = 0; i < 8; i++) this.fx.burst('falling-feather', 40 + i * 58, 40 + (i % 3) * 14, { count: 1, gravity: 0.00002 });
        this.audio.play('32-collapse');
        this.audio.play('23-sign-fall', { delayMs: 250 });
        this.audio.play('45-rival-bust', { delayMs: 600 });
        break;
      }
      default:
        break;
    }
  }

  /**
   * A sale, the same every time whatever it pays: the crate's eggs drop out and it settles with one
   * small squash (only the crate moves), and the UI layer plays the rest (ui/sale.ts). Under a second.
   */
  private saleMoment(totalMilli: number): void {
    const l = this.layout;
    this.crate.play('egg-drop', { loop: false, restart: true });
    this.crateSettle?.pause();
    const k = { y: 0.88 };
    this.crateSettle = animate(k, { y: [0.88, 1.06, 1], duration: 260, ease: 'outQuad', onUpdate: () => this.crate.squash(1 + (1 - k.y) * 0.5, k.y), onComplete: () => (this.crateSettle = null) });
    this.hooks.sale(this.toStage({ x: l.crate.x, y: l.crate.y - 20 }), totalMilli / 1000);
  }

  /** The delivery cart: loaded, down the path to the gate, and back to its spot by the crate. */
  private cartTrip(): void {
    const cart = this.machines.get('cart');
    if (!cart || cart.busy) return;
    const home = this.layout.machines.cart;
    const gate = { x: this.layout.gate.x, y: this.layout.fence.y + 12 };
    const box = { y: home.y };
    cart.play('moving');
    this.audio.play('27-cart', { volume: 0.4 });
    createTimeline()
      .add(box, { y: gate.y, duration: 1600, ease: 'inOutSine', onUpdate: () => this.moveTo(cart, { x: home.x, y: box.y }) })
      .add(box, { y: home.y, duration: 1600, delay: 400, ease: 'inOutSine', onUpdate: () => this.moveTo(cart, { x: home.x, y: box.y }), onBegin: () => cart.face(-1) })
      .then(() => {
        cart.face(1);
        cart.play('unload', { loop: false, restart: true, onDone: () => cart.play('idle') });
      });
  }

  /** Day close: every egg on the ground streams into the crate; a big haul overflows it with confetti and coins. */
  private haul(count: number): void {
    const l = this.layout;
    const onGround = [...this.eggs.values()].filter((g) => !g.egg.broken);
    onGround.forEach((g, i) => {
      this.eggs.delete(g.egg.id);
      this.flyToCrate(g.s, i * 40, () => {
        if (i % 3 === 0) this.audio.play('12-crate', { volume: 0.5, minGapMs: 50 });
      });
    });
    const big = count >= 8;
    setTimeout(() => {
      this.crate.play(big ? 'overflow' : this.crateRow(), { restart: true });
      if (!big) return;
      this.fx.burst('confetti', l.crate.x, l.crate.y - 24, { count: 3, spread: 12 });
      this.hooks.coins(this.toStage({ x: l.crate.x, y: l.crate.y - 20 }), 6);
      this.audio.play('14-coins-large');
      setTimeout(() => this.crate.play(this.crateRow()), 1400);
    }, onGround.length * 40 + 420);
  }

  private flyToCrate(s: FrameSprite, delay: number, onLand: () => void): void {
    const l = this.layout;
    const from = { x: s.x, y: s.y };
    const to = { x: l.crate.x + (Math.random() * 10 - 5), y: l.crate.y - 14 };
    const box = { p: 0 };
    s.zIndex = 1_000_000;
    animate(box, {
      p: 1,
      delay,
      duration: 420,
      ease: 'inQuad',
      onUpdate: () => {
        if (s.destroyed) return;
        const p = box.p;
        s.position.set(Math.round(from.x + (to.x - from.x) * p), Math.round(from.y + (to.y - from.y) * p - 36 * 4 * p * (1 - p)));
      },
      onComplete: () => {
        if (!s.destroyed) s.destroy();
        onLand();
      },
    });
  }

  /**
   * An egg on a farm with a conveyor: it rolls down to the belt, rides it past the grader (which
   * flashes as it sorts) and drops into the crate. The server collects it as it lands.
   */
  private ride(g: GroundEgg): void {
    const l = this.layout;
    const s = g.s;
    g.pending = true;
    this.eggs.delete(g.egg.id);
    s.eventMode = 'none';
    const beltY = l.conveyor.y - 2;
    const startX = Math.max(l.conveyor.from + 8, Math.min(l.conveyor.to, s.x));
    const box = { x: s.x, y: s.y };
    const beltMs = Math.max(600, ((l.conveyor.to - startX) / 120) * 1000);
    const grader = this.machines.get('grader');
    createTimeline({ delay: 500 })
      .add(box, { x: startX, y: beltY, duration: 700, ease: 'inQuad', onUpdate: () => !s.destroyed && this.moveTo(s, box) })
      .add(box, { x: l.conveyor.to - 3, duration: Math.min(RIDE_MS - 1800, beltMs), ease: 'linear', onUpdate: () => !s.destroyed && this.moveTo(s, box) })
      .then(() => {
        if (grader) grader.play('sort-flash', { loop: false, restart: true, onDone: () => grader.play('idle') });
        this.audio.play('13-tray', { volume: 0.3, minGapMs: 200 });
        if (!s.destroyed) this.flyToCrate(s, 120, () => this.audio.play('12-crate', { volume: 0.4, minGapMs: 80 }));
      });
  }

  /**
   * New hens hatch: each egg drops into a free spot in the yard (clear of every object, the path
   * and the other hens), lands with a squash, wobbles, cracks and bursts, and the hen pops out,
   * shakes herself off and wanders. Several hatch a beat apart; three or more get the chorus.
   */
  /** While a page or modal covers the farm, new hens wait in their eggs; they hatch when it is in view. */
  setHeld(held: boolean): void {
    this.held = held;
  }

  /**
   * Where each new hen's egg lands: by the door of a coop with room (filling coops in plot order, the
   * farm's hens before them first), a little apart when several share a door, on free yard ground;
   * a spread-out yard spot when no door has free ground.
   */
  private hatchSpotsAtCoops(actors: HenActor[], others: Point[]): Point[] {
    const farm = this.farm;
    const coops = [...(farm?.coops ?? [])].sort((a, b) => a.plot - b.plot);
    const doors = coops.map((c) => ({ at: coopAt(this.layout, c.plot), room: coopCapacity([c.kind]) })).filter((d): d is { at: Point; room: number } => Boolean(d.at));
    const already = Math.max(0, (farm?.hens.length ?? 0) - actors.length);
    const taken: Point[] = [...others];
    const perDoor = new Map<number, number>();
    const fallback = hatchSpots(this.areas, others, actors.length);
    return actors.map((_, i) => {
      // the coop this hen belongs to: the first with room for her, else the roomiest
      let index = already + i;
      let k = doors.findIndex((d) => {
        if (index < d.room) return true;
        index -= d.room;
        return false;
      });
      if (k < 0) k = doors.reduce((best, d, j) => (d.room > (doors[best]?.room ?? 0) ? j : best), 0);
      const door = doors[k]?.at;
      const n = perDoor.get(k) ?? 0;
      perDoor.set(k, n + 1);
      if (door) {
        // in front of the door, then a step down the yard at a time until the ground is free
        const dx = [0, -22, 22, -11, 11][n % 5] ?? 0;
        for (let dy = 14 + Math.floor(n / 5) * 14; dy < 80; dy += 4) {
          const p = { x: Math.round(door.x + dx), y: Math.round(door.y + dy) };
          if (eggClear(p, this.areas) && taken.every((o) => Math.hypot(o.x - p.x, (o.y - p.y) * 1.6) >= 20)) {
            taken.push(p);
            return p;
          }
        }
      }
      const p = fallback[i] ?? freeSpot(this.areas, taken);
      taken.push(p);
      return p;
    });
  }

  private hatch(actors: HenActor[]): void {
    const others = [...this.hens.values()].filter((a) => !actors.includes(a)).map((a) => a.position);
    const spots = this.hatchSpotsAtCoops(actors, others);
    actors.forEach((actor, i) => {
      const at = spots[i] ?? freeSpot(this.areas, others);
      actor.awaitHatch(at);
      setTimeout(() => this.hatchOne(actor, at), 120 + i * HATCH_STAGGER_MS);
    });
    if (actors.length >= 3) this.audio.play('07-chorus', { delayMs: 120 + actors.length * HATCH_STAGGER_MS + 1400, volume: 0.8 });
  }

  private hatchOne(actor: HenActor, at: Point): void {
    if (actor.sprite.destroyed) return;
    const egg = this.place(new FrameSprite(this.assets, ['x-hatch-egg'], 'land').still('land', 0));
    egg.label = 'hatch-egg';
    this.hatchEggs.add(egg);
    // one pixel lower than the hen, so the shell halves sit in front of her as she pops out
    const ground = { x: Math.round(at.x), y: Math.round(at.y) + 1 };
    const drop = { y: ground.y - 46 };
    this.moveTo(egg, { x: ground.x, y: drop.y });
    const gone = () => egg.destroyed || actor.sprite.destroyed;
    const done = () => {
      this.hatchEggs.delete(egg);
      if (!egg.destroyed) this.unplace(egg);
    };
    animate(drop, {
      y: ground.y,
      duration: 280,
      ease: 'inQuad',
      onUpdate: () => !egg.destroyed && egg.position.set(ground.x, Math.round(drop.y)),
      onComplete: () => {
        if (gone()) return done();
        this.moveTo(egg, ground);
        this.fx.burst('dust-puff', ground.x, ground.y - 2, { count: 2, spread: 8 });
        egg.play('land', {
          loop: false,
          restart: true,
          onDone: () => {
            if (gone()) return done();
            egg.play('wobble');
            setTimeout(() => {
              if (gone()) return done();
              this.audio.play('09-crack', { volume: 0.8 });
              egg.play('crack', {
                loop: false,
                restart: true,
                onDone: () => {
                  if (gone()) return done();
                  this.audio.play(Math.random() < 0.5 ? '08-egg-pop' : '10-splat', { volume: 0.8 });
                  egg.play('burst', {
                    loop: false,
                    restart: true,
                    onDone: () => {
                      if (egg.destroyed) return;
                      egg.play('shell-bits', {
                        loop: false,
                        restart: true,
                        onDone: () => animate(egg, { alpha: 0, duration: 300, delay: 250, onComplete: done }),
                      });
                    },
                  });
                  setTimeout(() => {
                    if (actor.sprite.destroyed) return;
                    // out of the shell, then off into the yard
                    actor.popOut(() => actor.walkTo(travel(at, freeSpot(this.areas, [...this.hens.values()].map((a) => a.position), Math.random, 8, pickRegion(this.areas, at)), this.areas)));
                    this.fx.burst('feather-puff', ground.x, ground.y - 12, { count: 4, spread: 12, rise: 10 });
                    this.audio.play('01-cluck', { delayMs: 160, volume: 0.8 });
                  }, 130);
                },
              });
            }, 700 + Math.random() * 400);
          },
        });
      },
    });
  }

  private spawnEgg(egg: LaidEgg, at: Point, animated: boolean): void {
    const s = new FrameSprite(this.assets, [`11-egg-${egg.grade}`], egg.grade === 'golden' ? 'shimmer' : 'wobble').desync();
    s.label = `egg:${egg.id}`;
    s.position.set(Math.round(at.x), Math.round(at.y));
    this.layers.add('depth', s);
    if (egg.broken) {
      s.play('crack', {
        loop: false,
        onDone: () => s.play('splat', { loop: false, onDone: () => animate(s, { alpha: 0, duration: 600, delay: 900, onComplete: () => s.destroy() }) }),
      });
      if (animated) this.audio.play('09-crack', { delayMs: 200, volume: 0.8 });
      this.trackSprite(s);
      return;
    }
    const g: GroundEgg = { egg, s, pending: false };
    this.eggs.set(egg.id, g);
    s.eventMode = 'static';
    s.cursor = 'pointer';
    // eggs are small: a generous hit box so a tap on a phone finds them
    s.hitBox(3);
    s.on('pointerover', () => {
      s.filters = [HOVER];
    });
    s.on('pointerout', () => {
      s.filters = [];
    });
    s.on('pointertap', () => {
      if (g.pending || this.dragged) return;
      g.pending = true;
      void this.hooks.collect(egg.id).then((ok) => {
        if (ok) return;
        g.pending = false;
        animate(s, { x: [s.x - 2, s.x + 2, s.x], duration: 200, ease: 'linear' });
      });
    });
    this.trackSprite(s);
    if (animated) {
      // drop with squash and stretch
      const k = { y: -10 };
      animate(k, {
        y: 0,
        duration: 260,
        ease: 'inQuad',
        onUpdate: () => {
          if (!s.destroyed) s.y = Math.round(at.y + k.y);
        },
        onComplete: () => {
          const b = { sx: 1.35, sy: 0.65 };
          animate(b, { sx: 1, sy: 1, duration: 360, ease: 'outElastic(1, .45)', onUpdate: () => s.squash(b.sx, b.sy) });
        },
      });
      this.fx.burst('feather-puff', at.x, at.y - 10);
      this.audio.play('02-lay', { volume: 0.8 });
      this.audio.play('01-cluck', { delayMs: 180, volume: 0.6, minGapMs: 400 });
      if (egg.grade === 'golden') {
        this.audio.play('11-golden', { delayMs: 300 });
        this.fx.burst('sparkle', at.x, at.y - 8, { count: 3, spread: 6 });
      }
    }
    // with a conveyor, a fresh egg rides to the crate on its own
    if (this.hasConveyor && dayElapsed() - egg.atMs < 4000) this.ride(g);
  }

  private trackSprite(s: FrameSprite): void {
    this.loose.add(s);
    s.once('destroyed', () => this.loose.delete(s));
  }

  /** Lay events whose time has come: animate them on a hen (or drop them in place on load). */
  private processLays(): void {
    const farm = this.farm;
    if (!farm || !sameDay(farm)) return;
    const now = dayElapsed();
    const actors = [...this.hens.values()];
    for (const egg of farm.layPlan) {
      if (this.spawned.has(egg.id) || egg.atMs > now) continue;
      this.spawned.add(egg.id);
      if (egg.collected) continue;
      const fresh = now - egg.atMs < 4000;
      const actor = this.hens.get(egg.henId) ?? actors[Math.floor(Math.random() * actors.length)];
      if (fresh && actor && !actor.busy && !isNight()) {
        actor.lay((at) => this.spawnEgg(egg, at, true));
      } else {
        const at = actor ? actor.position : freeSpot(this.areas, []);
        this.spawnEgg(egg, { x: at.x + (Math.random() * 12 - 6), y: at.y + (Math.random() * 6 - 3) }, false);
      }
    }
  }

  private syncDayNight(): void {
    const night = isNight();
    if (night === this.nightOn) return;
    this.nightOn = night;
    animate(this.night, { alpha: night ? 1 : 0, duration: 2400, ease: steps(6) });
    this.farmhouse.play(night ? 'night' : 'day');
    if (night) {
      this.ambience.day?.stop(1500);
      this.ambience.night = this.audio.loop('38-night', { volume: 0.5, fadeMs: 1500 });
      this.ambience.snore = this.audio.loop('05-snore', { volume: 0.22, fadeMs: 3000 });
    } else {
      this.ambience.night?.stop(1500);
      this.ambience.snore?.stop(800);
      this.ambience.day = this.audio.loop('39-day', { volume: 0.45, fadeMs: 1500 });
    }
  }

  /** The coop nearest a point swings its door once (a hen going in or coming out). */
  private door(at: Point): void {
    let best: { s: FrameSprite; swungAt: number } | null = null;
    let bestD = Infinity;
    for (const c of this.coops.values()) {
      const d = Math.abs(c.s.x - at.x) + Math.abs(c.s.y - at.y);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (!best || bestD > 90) return;
    const now = performance.now();
    if (now - best.swungAt < 1500 || best.s.busy) return;
    best.swungAt = now;
    const s = best.s;
    s.play('idle', { loop: false, restart: true, onDone: () => s.still('idle', 0) });
  }

  update(dtMs: number): void {
    // new land's moment, and new hens hatching, once the farm is in view
    if (!this.held && this.pendingLand.length) this.landMoment(this.pendingLand.splice(0));
    if (!this.held && this.pendingHatch.length) {
      const ready = this.pendingHatch.filter((a) => !a.sprite.destroyed && this.hens.get(a.hen.id) === a);
      this.pendingHatch = [];
      if (ready.length) this.hatch(ready);
    }
    // the arrow keys and WASD look round the farm
    if ((this.steer.x || this.steer.y) && dtMs > 0) this.setCam({ x: this.cam.x + this.steer.x * KEY_PAN * dtMs, y: this.cam.y + this.steer.y * KEY_PAN * dtMs });
    this.processLays();
    this.syncDayNight();
    const l = this.layout;
    const fed = (this.farm?.fedToday ?? 0) > 0;
    const coopSpots = [...this.coops.values()].map((c) => coopAt(l, c.plot)).filter((p): p is Point => Boolean(p));
    const areas = this.areas;
    const spots = troughSpots(l).map((p) => nearestFree(p, areas));
    const positions = () => [...this.hens.values()].map((a) => a.position);
    const world = {
      night: this.nightOn,
      fed,
      troughSpot: (from: Point) => travel(from, spots[Math.floor(Math.random() * spots.length)] ?? nearestFree(l.trough, areas), areas),
      roost: (from: Point) => {
        const c = coopSpots[this.roostIndex++ % Math.max(1, coopSpots.length)] ?? { x: 100, y: 160 };
        return travel(from, nearestFree({ x: Math.round(c.x + (Math.random() * 44 - 22)), y: Math.round(c.y + 12 + Math.random() * 14) }, areas), areas);
      },
      spot: (from: Point) => travel(from, freeSpot(areas, positions(), Math.random, 8, pickRegion(areas, from)), areas),
      door: (at: Point) => this.door(at),
    };
    for (const a of this.hens.values()) {
      a.update(dtMs, world);
      WorldLayers.resort(a.sprite);
    }
    // a coop at rest creaks now and then: one swing of the door, then still again
    const now = performance.now();
    for (const c of this.coops.values()) {
      if (now < c.nextCreak || c.s.busy) continue;
      c.nextCreak = now + 25_000 + Math.random() * 50_000;
      c.s.play('idle', { loop: false, restart: true, onDone: () => c.s.still('idle', 0) });
    }
    for (const s of this.animated) s.update(dtMs);
    for (const s of this.belt) s.update(dtMs);
    for (const s of this.loose) if (!s.destroyed) s.update(dtMs);
    this.fx.update(dtMs);
  }

  /**
   * New land's moment: the camera goes to the new plot, its fence posts pop up one after another
   * round it with a hammer tap each (the build sound, pitched up) and a puff of dust now and then,
   * and the pasture sparkles. Reduce motion jumps the camera there instead of gliding.
   */
  private landMoment(ids: LandId[]): void {
    const l = this.layout;
    const plots = l.land.filter((p) => ids.includes(p.id));
    const first = plots[0];
    if (!first) {
      this.rising.clear();
      this.rebake();
      return;
    }
    this.reveal(first.box);
    // the fence tiles still to go up, in order round the plot (by angle from its middle)
    const mid = { x: (first.box.left + first.box.right) / 2, y: (first.box.top + first.box.bottom) / 2 };
    const tiles = fenceTiles(l, -4096, 4096, -4096, 4096)
      .filter((t) => this.rising.has(`${t.x},${t.y}`))
      .sort((a, b) => Math.atan2(a.y - mid.y, a.x - mid.x) - Math.atan2(b.y - mid.y, b.x - mid.x));
    const gap = Math.max(18, Math.min(60, Math.round(1600 / Math.max(1, tiles.length))));
    const start = 380;
    const posts: Sprite[] = [];
    tiles.forEach((t, i) => {
      setTimeout(() => {
        if (this.root.destroyed) return;
        const s = new Sprite(this.assets.region('23-farm-tileset', t.tile[0] * 128, t.tile[1] * 128, 128, 128));
        s.anchor.set(0.5, 1);
        s.position.set(t.x + TILE / 2, t.y + TILE);
        s.label = 'land-post';
        this.layers.by.floor.addChild(s);
        posts.push(s);
        const k = { y: 0 };
        animate(k, { y: [0, 1.3, 1], duration: 260, ease: 'outBack(2)', onUpdate: () => !s.destroyed && s.scale.set(1, k.y) });
        if (i % 3 === 0) this.audio.play('21-build', { volume: 0.35, pitch: 1.35 + (i % 2) * 0.15, minGapMs: 70 });
        if (i % 4 === 0) this.fx.burst('dust-puff', t.x + TILE / 2, t.y + TILE, { count: 2, spread: 6 });
      }, start + i * gap);
    });
    const done = start + tiles.length * gap + 320;
    setTimeout(() => {
      if (this.root.destroyed) return;
      // the posts stand in the baked ground now
      this.rising.clear();
      this.rebake();
      for (const s of posts) if (!s.destroyed) s.destroy();
      for (const p of plots) this.fx.burst('sparkle', (p.pasture.left + p.pasture.right) / 2, (p.pasture.top + p.pasture.bottom) / 2, { count: 6, spread: 30, rise: 0.02 });
      this.audio.play('07-chorus', { volume: 0.7 });
    }, done);
    this.audio.play('21-build', { delayMs: start, volume: 0.6 });
  }

  /** Where a machine stands (its feet), for its smoke and sparkles. */
  private machineSpot(u: UnlockId): Point {
    return u === 'conveyor' ? { x: Math.round((this.layout.conveyor.from + this.layout.conveyor.to) / 2), y: this.layout.conveyor.y + 6 } : this.layout.machines[u];
  }

  private machineSprites(u: UnlockId): FrameSprite[] {
    if (u === 'conveyor') return this.belt;
    const s = this.machines.get(u);
    return s ? [s] : [];
  }

  /**
   * A machine as its condition shows it: broken, its broken look (stopped, a puff of smoke rising),
   * its sound stopped, and now and then a puff from the effects; worn under half, its worn look
   * (rust and dents) with a wobble as it works; otherwise as built. Any work animation asked of a
   * worn or broken machine plays its worn or broken row.
   */
  private machineCondition(u: UnlockId): void {
    const st = this.farm?.machineState?.[u];
    const sprites = this.machineSprites(u);
    if (!st || !sprites.length) return;
    const look = st.broken ? 'broken' : st.condition < 0.5 ? 'worn' : 'normal';
    if (this.looks.get(u) !== look) {
      this.looks.set(u, look);
      for (const s of sprites) {
        // (the alias is set before the sheet changes: changing it replays the current row)
        if (u === 'conveyor') {
          const base = this.beltRow.get(s) ?? 'horizontal';
          const row = look === 'normal' ? base : `${look}-${base}`;
          s.alias = () => row;
          s.setSheets([look === 'normal' ? '18b-conveyor-clean' : '18c-conveyor-wear']);
          if (look === 'normal') s.alias = null;
        } else {
          const m = MACHINE_ROWS[u];
          const row = look === 'normal' ? m.idle : look;
          s.alias = () => row;
          s.setSheets([look === 'normal' ? m.id : WEAR_SHEET[u]]);
          if (look === 'normal') s.alias = null;
        }
      }
    }
    const smoking = this.smoke.has(u);
    if (st.broken && !smoking) {
      this.machineLoops.get(u)?.stop(400);
      this.machineLoops.delete(u);
      const at = this.machineSpot(u);
      this.smoke.set(
        u,
        setInterval(() => this.fx.burst('steam-puff', at.x + (Math.random() - 0.5) * 8, at.y - 22, { count: 1, spread: 4, rise: 0.03 }), 2600),
      );
    } else if (!st.broken && smoking) {
      clearInterval(this.smoke.get(u));
      this.smoke.delete(u);
      if (u === 'conveyor' && !this.machineLoops.has(u)) this.machineLoops.set('conveyor', this.audio.loop('25-conveyor', { volume: 0.18, fadeMs: 800 }) as LoopHandle);
      if (u === 'grader' && !this.machineLoops.has(u)) this.machineLoops.set('grader', this.audio.loop('26-sorter', { volume: 0.14, fadeMs: 800 }) as LoopHandle);
    }
    // worn: a wobble while it works (not the belt, not when broken)
    const worn = look === 'worn' && u !== 'conveyor';
    if (worn && !this.wobble.has(u)) {
      const s = sprites[0] as FrameSprite;
      const k = { r: 0 };
      this.wobble.set(u, animate(k, { r: [-0.025, 0.025], duration: 260, alternate: true, loop: true, ease: 'inOutSine', onUpdate: () => (s.rotation = k.r) }));
    } else if (!worn && this.wobble.has(u)) {
      this.wobble.get(u)?.pause();
      this.wobble.delete(u);
      for (const s of sprites) s.rotation = 0;
    }
  }

  destroy(): void {
    this.camTween?.pause();
    farmCamera.set({ on: false, x: 0, y: 0 });
    for (const id of this.smoke.values()) clearInterval(id);
    for (const w of this.wobble.values()) w.pause();
    this.ambience.day?.stop(600);
    this.ambience.night?.stop(600);
    this.ambience.snore?.stop(600);
    for (const l of this.machineLoops.values()) l?.stop(600);
    this.root.destroy({ children: true });
  }
}

/**
 * The fence's tiles inside a box of the world: each rail's row (the gate where the path crosses
 * it) and each column of posts, on whole tiles.
 */
export function fenceTiles(l: FarmLayout, x0: number, x1: number, y0: number, y1: number): { x: number; y: number; tile: [number, number] }[] {
  const out: { x: number; y: number; tile: [number, number] }[] = [];
  const seen = new Set<string>();
  const put = (x: number, y: number, tile: [number, number]) => {
    const key = `${x},${y}`;
    if (seen.has(key) || x + TILE <= x0 || x >= x1 || y + TILE <= y0 || y >= y1) return;
    seen.add(key);
    out.push({ x, y, tile });
  };
  for (const r of l.fences.rails) {
    const from = Math.max(Math.floor(x0 / TILE) * TILE, Number.isFinite(r.left) ? r.left : -Infinity);
    const to = Math.min(x1, r.right);
    for (let x = Math.ceil(from / TILE) * TILE; x < to; x += TILE) put(x, r.y, r.y === l.fence.y && (x === l.path.x - TILE || x === l.path.x) ? GATE_TILE : RAIL_TILE);
  }
  for (const p of l.fences.posts) for (let y = p.top; y < p.bottom; y += TILE) put(p.x, y, POST_TILE);
  return out;
}
