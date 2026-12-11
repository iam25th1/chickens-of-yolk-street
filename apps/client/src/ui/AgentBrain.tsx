// HOW AGENTS THINK (/brain): a public, read-only page on the agents' four Graph Sharding graphs. The
// graphs are drawn as the game draws its panels (cream boxes, blocky shadows): script steps in grass,
// Jev decision steps in straw, agent steps in sky. Beside them, the latest agent decisions as the
// server recorded them (GET /api/brain). Picking one lights the exact path it took through its graph,
// step by step (anime.js), with each step's output, model and cost; an agent-day OFFER then hands off
// to the haggle-round it was chained into. A strip of today's totals: runs, the share of steps that
// ran as code, model calls, and spend against the daily cap. Paged, never scrolled, at every size.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CHAIN_SENTENCE, GRAPH_NAMES, GRAPHS, type BrainPage, type BrainRun, type GraphName, type NodeType } from '@coys/shared';
import { uiSound, useServices } from '../app/services';
import { useViewport } from '../app/Stage';
import { motion } from '../motion/ui';
import { Paged } from './Paged';

/** Each step type's colour, from the game's palette. */
export const TYPE_COLOUR: Record<NodeType, string> = { script: '#5c9e3a', decision: '#f2c94c', agent: '#5aa7d8' };
const TYPE_WORD: Record<NodeType, string> = { script: 'CODE', decision: 'JEV DECISION', agent: 'AGENT' };
const PATH_WORD: Record<BrainRun['path'], string> = { graph: 'GRAPH', plain: 'PLAIN SERV', rules: 'RULES' };
const UNLIT = '#e3cc96';

const usd = (x: number): string => (x === 0 ? '0' : x < 0.0001 ? '<0.0001' : x < 0.01 ? x.toFixed(4) : x.toFixed(2));
const upper = (s: string): string => s.toUpperCase();

/** The page's data, loaded again every 10 s. */
function useBrain(): { data: BrainPage | null; failed: boolean } {
  const [data, setData] = useState<BrainPage | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/brain');
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as BrainPage);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);
  return { data, failed };
}

/** The nodes a run went through, in order, that belong to its graph. */
const litNodes = (run: BrainRun | null, graph: GraphName): string[] => {
  if (!run || run.graph !== graph) return [];
  const ids = new Set(GRAPHS[graph].nodes.map((n) => n.id));
  return run.steps.map((s) => s.node).filter((n) => ids.has(n));
};

/**
 * One graph, its nodes on a grid: left to right in a wide window, top to bottom in a tall one. The
 * nodes of `lit` light up in order when it changes (the run's path), with the edges between them.
 */
function GraphView({ graph, lit, vertical, width, onDone }: { graph: GraphName; lit: string[]; vertical: boolean; width: number; onDone?: () => void }) {
  const design = GRAPHS[graph];
  const host = useRef<HTMLDivElement>(null);
  const cols = Math.max(...design.nodes.map((n) => n.col)) + 1;
  const rows = 2;
  const gapMain = 12;
  const gapCross = 6;
  /** Room beside the nodes for an edge that skips over others (it runs in a lane, never behind a node). */
  const LANE = 10;
  // node size: fills the width along the flow (wide) or across it (tall)
  const nodeW = vertical ? Math.floor((width - gapCross - LANE) / rows) : Math.floor((width - gapMain * (cols - 1)) / cols);
  const nodeH = vertical ? 18 : 24;
  const boxW = width;
  const boxH = vertical ? cols * nodeH + (cols - 1) * gapMain : rows * nodeH + gapCross + LANE;
  const at = (n: { col: number; row: number }) => (vertical ? { x: n.row * (nodeW + gapCross), y: n.col * (nodeH + gapMain) } : { x: n.col * (nodeW + gapMain), y: n.row * (nodeH + gapCross) });
  const byId = new Map(design.nodes.map((n) => [n.id, n]));
  const edges = design.edges.flatMap((e) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return [];
    const pa = at(a);
    const pb = at(b);
    // leave from the side facing the flow, arrive on the side facing back; one elbow between. An
    // edge that skips over nodes of its own row runs in the lane beside them.
    const skips = a.row === b.row && Math.abs(a.col - b.col) > 1;
    const lane = vertical ? rows * (nodeW + gapCross) - gapCross + LANE / 2 : rows * nodeH + gapCross + LANE / 2;
    const d = skips
      ? vertical
        ? `M ${pa.x + nodeW} ${pa.y + nodeH / 2} H ${lane} V ${pb.y + nodeH / 2} H ${pb.x + nodeW}`
        : `M ${pa.x + nodeW / 2} ${pa.y + nodeH} V ${lane} H ${pb.x + nodeW / 2} V ${pb.y + nodeH}`
      : vertical
        ? `M ${pa.x + nodeW / 2} ${pa.y + nodeH} V ${(pa.y + nodeH + pb.y) / 2} H ${pb.x + nodeW / 2} V ${pb.y}`
        : `M ${pa.x + nodeW} ${pa.y + nodeH / 2} H ${(pa.x + nodeW + pb.x) / 2} V ${pb.y + nodeH / 2} H ${pb.x}`;
    return [{ id: `${e.from}>${e.to}`, d, from: e.from, to: e.to }];
  });
  const litKey = lit.join(',');
  useEffect(() => {
    const el = host.current;
    if (!el || !lit.length) return;
    const nodes = lit.map((id) => el.querySelector<HTMLElement>(`[data-node="${id}"]`)).filter((n): n is HTMLElement => n !== null);
    const pairs = lit.slice(1).map((id, i) => el.querySelector<SVGPathElement>(`[data-edge="${lit[i]}>${id}"]`));
    const colours = lit.map((id) => TYPE_COLOUR[byId.get(id)?.type ?? 'script']);
    const tl = motion.lightPath(nodes, pairs, colours, onDone);
    return () => {
      tl.pause();
    };
    // the path is the run's: it plays again only when the run or the graph changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, litKey]);
  return (
    <div ref={host} className="brain-graph" style={{ width: boxW, height: boxH }} data-ui="brain-graph" data-graph={graph}>
      <svg width={boxW} height={boxH} className="brain-edges" aria-hidden="true">
        {edges.map((e) => (
          <path key={e.id} d={e.d} data-edge={e.id} />
        ))}
      </svg>
      {design.nodes.map((n) => {
        const p = at(n);
        return (
          <div
            key={n.id}
            className="brain-node"
            data-node={n.id}
            data-type={n.type}
            title={`${n.label}: ${TYPE_WORD[n.type]}${n.model ? ` (${n.model})` : ''}. ${n.does}`}
            style={{ left: p.x, top: p.y, width: nodeW, height: nodeH, background: UNLIT }}
          >
            <i style={{ background: TYPE_COLOUR[n.type] }} />
            <span>{n.label}</span>
          </div>
        );
      })}
    </div>
  );
}

/** A decision in the feed. */
function RunRow({ run, picked, onPick }: { run: BrainRun; picked: boolean; onPick: () => void }) {
  return (
    <button className={`btn brain-run ${picked ? 'red' : ''}`} data-ui="brain-run" data-path={run.path} aria-pressed={picked} onClick={onPick}>
      <span className="brain-run-head">
        <b>{upper(run.agent)}</b>
        <span className={`brain-path ${run.path}`}>{PATH_WORD[run.path]}</span>
      </span>
      <span>
        DAY {run.day}, {GRAPHS[run.graph].title}
        {run.chained.length ? `, THEN ${run.chained.map((c) => GRAPHS[c.graph].title).join(', ')}` : ''}
      </span>
      <span>{upper(run.summary)}</span>
    </button>
  );
}

/** The steps of one run, in order. */
function stepItems(run: BrainRun): ReactNode[] {
  const head = (
    <div key="head" className="col" style={{ gap: 2 }} data-ui="brain-run-head">
      <span>
        <b>{upper(run.agent)}</b>, DAY {run.day}: {GRAPHS[run.graph].title} BY {PATH_WORD[run.path]}
      </span>
      <span>WHY: {upper(run.why)}</span>
      <span>
        {run.tokens.prompt + run.tokens.completion} TOKENS, {usd(run.usd)} USD, {(run.ms / 1000).toFixed(1)} S
      </span>
    </div>
  );
  const steps = run.steps.map((s, i) => (
    <div key={`${s.node}-${i}`} className="brain-step" data-ui="brain-step" data-type={s.type}>
      <span className="brain-step-head">
        <i style={{ background: TYPE_COLOUR[s.type] }} />
        <b>
          {i + 1}. {GRAPHS[run.graph].nodes.find((n) => n.id === s.node)?.label ?? upper(s.node)}
        </b>
        <span>
          {TYPE_WORD[s.type]}
          {s.model ? `, ${upper(s.model)}` : ''}, {s.estimated ? '~' : ''}
          {usd(s.usd ?? 0)} USD{s.ms !== null ? `, ${s.ms < 1000 ? `${Math.round(s.ms)} MS` : `${(s.ms / 1000).toFixed(1)} S`}` : ''}
        </span>
      </span>
      <span>{s.pick ? `PICKED ${s.pick}: ` : ''}{upper(s.out)}</span>
    </div>
  ));
  return [head, ...steps];
}

export function AgentBrain({ onClose, closeLabel }: { onClose: () => void; closeLabel: string }) {
  const { audio } = useServices();
  const v = useViewport();
  const { data, failed } = useBrain();
  const [graph, setGraph] = useState<GraphName>('agent-day');
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** The run on show: the picked one, or a chained run of it (the hand-off). */
  const [showChild, setShowChild] = useState(false);
  const [tab, setTab] = useState<'feed' | 'steps'>('feed');
  const wide = !v.portrait;

  useEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-ui="brain-page"]');
    if (el) motion.enter(el);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runs = useMemo(() => data?.runs ?? [], [data]);
  const picked = runs.find((r) => r.id === pickedId) ?? null;
  const shown = picked && showChild ? (picked.chained[0] ?? picked) : picked;
  const click = (fn: () => void) => () => {
    uiSound(audio, 'click');
    fn();
  };
  const pick = (r: BrainRun) => {
    setPickedId(r.id);
    setShowChild(false);
    setGraph(r.graph);
    if (!wide) setTab('steps');
  };
  // once the day's path has lit, an OFFER hands off to its haggle-round
  const handOff = useCallback(() => {
    if (!picked?.chained.length || showChild) return;
    setTimeout(() => {
      setShowChild(true);
      setGraph(picked.chained[0]?.graph ?? 'haggle-round');
    }, 700);
  }, [picked, showChild]);

  const t = data?.totals;
  const codeShare = t && t.steps ? Math.round((t.codeSteps / t.steps) * 100) : 0;
  const totals = (
    <div className="row brain-totals" data-ui="brain-totals">
      {t ? (
        <>
          <span>
            TODAY {t.runs} DECISIONS ({t.graphRuns} GRAPH, {t.plainRuns} PLAIN, {t.rulesRuns} RULES)
          </span>
          <span>{codeShare}% OF STEPS RAN AS CODE</span>
          <span>{t.held} AGENT DAYS HELD BY CODE (NO CALL)</span>
          <span>
            {t.backed} OF {t.target} MODEL-BACKED DECISIONS
          </span>
          <span>{t.modelCalls} MODEL CALLS</span>
          <span>
            {usd(t.spendUsd)} OF {t.capUsd.toFixed(2)} USD CAP
          </span>
        </>
      ) : (
        <span>{failed ? 'THE PAGE COULD NOT LOAD. TRYING AGAIN.' : 'LOADING'}</span>
      )}
    </div>
  );

  const chips = (
    <div className="row" style={{ gap: 3, flexWrap: 'wrap', alignItems: 'center' }} data-ui="brain-graphs">
      {GRAPH_NAMES.map((g) => (
        <button
          key={g}
          className={`btn ${graph === g ? 'red' : ''}`}
          aria-pressed={graph === g}
          title={GRAPHS[g].blurb}
          onClick={click(() => {
            setGraph(g);
            if (picked && picked.graph !== g && picked.chained[0]?.graph === g) setShowChild(true);
          })}
        >
          {GRAPHS[g].title}
          {data && !data.graphs[g] ? ' (SOON)' : ''}
        </button>
      ))}
      <span className="row brain-legend" data-ui="brain-legend">
        {(['script', 'decision', 'agent'] as const).map((k) => (
          <span key={k}>
            <i style={{ background: TYPE_COLOUR[k] }} />
            {TYPE_WORD[k]}
          </span>
        ))}
      </span>
    </div>
  );

  const graphWidth = Math.floor(v.uiW - 22);
  const graphBlock = (
    <div className="col" style={{ gap: 3, flex: 'none' }}>
      <span className="brain-blurb" data-ui="brain-blurb">
        {GRAPHS[graph].title}: {upper(GRAPHS[graph].blurb)}
        {shown && shown.graph === graph && picked && showChild ? ' HANDED OFF FROM AGENT DAY.' : ''}
        {shown && shown.graph !== graph ? ' (THE PICKED DECISION RAN ANOTHER GRAPH.)' : ''}
      </span>
      <GraphView key={`${graph}-${shown?.id ?? 'none'}`} graph={graph} lit={litNodes(shown, graph)} vertical={!wide} width={graphWidth} onDone={handOff} />
    </div>
  );

  const feed = runs.length ? (
    <Paged fill gap={3} ui="brain-feed" resetKey={runs[0]?.id} items={runs.map((r) => <RunRow key={r.id} run={r} picked={r.id === pickedId} onPick={click(() => pick(r))} />)} />
  ) : (
    <span data-ui="brain-empty">{data ? 'NO AGENT DECISIONS YET TODAY. THEY COME AT EACH DAY CLOSE THAT MATTERS.' : ''}</span>
  );
  const steps = shown ? (
    <Paged fill gap={3} ui="brain-steps" resetKey={shown.id} items={stepItems(shown)} />
  ) : (
    <span data-ui="brain-pick">PICK A DECISION TO LIGHT ITS PATH THROUGH ITS GRAPH, STEP BY STEP.</span>
  );
  const handOffChips =
    picked && picked.chained.length ? (
      <div className="row" style={{ gap: 3 }} data-ui="brain-chain">
        <button className={`btn ${!showChild ? 'red' : ''}`} onClick={click(() => (setShowChild(false), setGraph(picked.graph)))}>
          {GRAPHS[picked.graph].title}
        </button>
        {picked.chained.map((c) => (
          <button key={c.id} className={`btn ${showChild ? 'red' : ''}`} onClick={click(() => (setShowChild(true), setGraph(c.graph)))}>
            THEN {GRAPHS[c.graph].title}
          </button>
        ))}
      </div>
    ) : null;

  return (
    <div
      className="panel"
      data-ui="brain-page"
      role="dialog"
      aria-label="How agents think"
      style={{ left: 4, top: 4, width: v.uiW - 8, height: v.uiH - 8, display: 'flex', flexDirection: 'column', gap: 4, boxSizing: 'border-box', padding: 7, zIndex: 30 }}
    >
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <h2 className="panel-title" style={{ margin: 0 }}>
          HOW AGENTS THINK
        </h2>
        <span style={{ flex: 1 }} />
        <button className="btn" data-ui="brain-close" onClick={click(onClose)}>
          {closeLabel}
        </button>
      </div>
      <p className="meaning" data-ui="brain-line">
        {upper(CHAIN_SENTENCE)}
      </p>
      {totals}
      {chips}
      {graphBlock}
      {wide ? (
        <div className="row" style={{ flex: 1, minHeight: 0, gap: 8, alignItems: 'stretch' }}>
          <div className="col" style={{ width: Math.floor((v.uiW - 30) * 0.45), flex: 'none', minHeight: 0, gap: 3 }}>
            <h3 className="panel-title small" style={{ fontSize: 8, lineHeight: '8px', margin: 0 }}>
              LATEST DECISIONS
            </h3>
            {feed}
          </div>
          <div className="col" style={{ flex: 1, minWidth: 0, minHeight: 0, gap: 3 }}>
            {handOffChips}
            {steps}
          </div>
        </div>
      ) : (
        <div className="col" style={{ flex: 1, minHeight: 0, gap: 3 }}>
          <div className="row" style={{ gap: 3 }} data-ui="brain-tabs">
            <button className={`btn ${tab === 'feed' ? 'red' : ''}`} onClick={click(() => setTab('feed'))}>
              LATEST DECISIONS
            </button>
            <button className={`btn ${tab === 'steps' ? 'red' : ''}`} disabled={!shown} onClick={click(() => setTab('steps'))}>
              STEPS
            </button>
          </div>
          {tab === 'steps' && handOffChips}
          {tab === 'feed' ? feed : steps}
        </div>
      )}
    </div>
  );
}
