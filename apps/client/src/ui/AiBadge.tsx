// The AI tag: every AI farm and agent wears it wherever its name is shown (the Market page's farms,
// cast, orders and trades, and the ticker). Inline and a few pixels wide, so it never widens a row.
// Its tooltip, and every other line that says how the AI decides, follows the mode the server reports
// (MarketState.aiMode, or one agent's own AgentView.brain): while it is the rules, nothing says a model
// decides; while the graphs answer, it says how the decisions are split across them.
import { CHAIN_SENTENCE, type AiMode } from '@coys/shared';
import { game } from '../state/game';
import { useStore } from '../state/store';


/** The agents' mode as the server last reported it; the rules until it says otherwise. */
export function useAiMode(): AiMode {
  return useStore(game, (s) => s.market?.aiMode ?? 'rules');
}

/** The AI tag's tooltip. */
export function aiTooltip(mode: AiMode): string {
  if (mode === 'rules') return 'Run by an AI agent: rule-based strategy with its own wallet, memory and personality';
  if (mode === 'serv') return 'Run by an AI agent with its own wallet, memory and personality: decides with a plain SERV Reasoning call on the days that matter, by its rule-based strategy on the rest';
  return `Run by an AI agent with its own wallet, memory and personality. ${CHAIN_SENTENCE}`;
}

/** How the AI decides, for the How to play guide. */
export function aiHowLine(mode: AiMode): string {
  if (mode === 'rules') return 'EACH AI PLAYS ITS OWN RULE-BASED STRATEGY, WITH ITS OWN COINS, MEMORY AND PERSONALITY.';
  if (mode === 'serv') return 'EACH AI PLAYS ITS OWN STRATEGY, WITH ITS OWN COINS, MEMORY AND PERSONALITY, AND DECIDES WITH SERV REASONING (AN AI MODEL) WHEN THE MARKET TURNS.';
  return 'EACH AI PLAYS ITS OWN STRATEGY, WITH ITS OWN COINS, MEMORY AND PERSONALITY, AND DECIDES WHEN THE MARKET TURNS THROUGH SERV REASONING GRAPHS: CODE, JEV DECISIONS AND SMALL AI AGENTS, EACH STEP ON ITS OWN MODEL.';
}

/** An AI farm's line on its public profile. */
export function aiFarmLine(mode: AiMode): string {
  if (mode === 'rules') return 'AN AI FARM: ITS AGENT PLAYS A RULE-BASED STRATEGY';
  if (mode === 'serv') return 'AN AI FARM: ITS AGENT DECIDES WITH SERV REASONING WHEN IT MATTERS';
  return 'AN AI FARM: ITS AGENT DECIDES THROUGH SERV REASONING GRAPHS WHEN IT MATTERS';
}

/** The AI tag. `brain` is one agent's own mode (the cast list); without it, the agents' mode. */
export function AiBadge({ brain }: { brain?: AiMode }) {
  const mode = useAiMode();
  return (
    <span className="ai-badge" aria-label="AI" title={aiTooltip(brain ?? mode)}>
      AI
    </span>
  );
}

/** The GUEST tag: a player farm started with PLAY and not signed in yet (the AI tag's size, in straw). */
export function GuestTag() {
  return (
    <span className="ai-badge guest-tag" aria-label="Guest" title="A guest farm: started with PLAY, not signed in yet">
      GUEST
    </span>
  );
}

/** The How to play guide's line on how the AI decides, following the mode. */
export function AiHowLine() {
  return <>{aiHowLine(useAiMode())}</>;
}
