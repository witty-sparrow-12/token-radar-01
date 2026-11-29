// LaunchLens: a token-launch radar over one sealed DefiLlama snapshot.
//
// The idea in one paragraph. A protocol that records no token cannot be priced by a market, so we
// price it the way an underwriter would: look at what the market already pays for *comparable live
// protocols in the same category*, then adjust for this protocol's own momentum, maturity and
// reach. Every input comes from the snapshot itself — TVL, 7-day TVL change, listing age, chain
// list, and the market-cap-to-TVL ratios of live peers. No protocol name is ever special-cased;
// one function scores every row, and the model card in the dashboard states the whole method.
//
//   peerMultiple(category) = median mcap/TVL of live, non-exchange protocols in that category,
//                            blended 65/35 with the global live median, clamped to [0.15, 2.5]
//   base                   = tvl_usd x peerMultiple
//   growthMultiplier       = 1 + 0.5 x tanh(clamp(change_7d, -80, 200) / 50)
//   maturityMultiplier     = 0.55 + 0.45 x log1p(age_days) / log1p(1460)   (age unknown: 240)
//   breadthMultiplier      = 1 + 0.025 x min(chains - 1, 4)
//   implied_value_usd      = round(base x growth x maturity x breadth), at least 1
//
// The board is the snapshot's watchlist in full, plus the strongest early protocols below the
// watchlist floor, ranked by implied value. Live-token protocols are never ranked; the dashboard
// shows them apart, at the market's own values.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, stated on the dashboard's model card. */
export interface ModelConstants {
  peer_blend_category: number;
  peer_multiple_min: number;
  peer_multiple_max: number;
  peer_min_sample: number;
  growth_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  growth_scale_pct: number;
  maturity_base: number;
  maturity_span: number;
  maturity_horizon_days: number;
  unknown_age_days: number;
  breadth_per_chain: number;
  breadth_max_extra_chains: number;
}

export const MODEL: ModelConstants = {
  peer_blend_category: 0.65,
  peer_multiple_min: 0.15,
  peer_multiple_max: 2.5,
  peer_min_sample: 3,
  growth_weight: 0.5,
  growth_floor_pct: -80,
  growth_cap_pct: 200,
  growth_scale_pct: 50,
  maturity_base: 0.55,
  maturity_span: 0.45,
  maturity_horizon_days: 1460,
  unknown_age_days: 240,
  breadth_per_chain: 0.025,
  breadth_max_extra_chains: 4,
};

/** The model's version label, named in the dashboard and the dossier. */
export const MODEL_VERSION = 'launchlens-1';

/** How many early (below-floor) protocols the board carries on top of the watchlist. */
export const EARLY_ROWS = 200;

/** How many live-token protocols the dashboard's Live view carries, by market cap. */
export const LIVE_ROWS = 24;

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    category_multiple: number | null;
    global_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one ranked row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  peer_multiple: number;
  category_multiple: number | null;
  global_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  watchlist: boolean;
  farm_steps: string[];
}

/** A live-token protocol: already priced by a market, shown apart and never ranked. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when a date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list, or null for an empty one. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whether a protocol records no token at all in the snapshot. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol may be ranked: records no token, is not an exchange, is not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/**
 * What the market pays for live protocols, per unit of TVL: one multiple per category with enough
 * live peers, plus a global one. Exchanges are excluded — their market caps price a business the
 * snapshot's TVL does not describe. Derived only from the snapshot's own live rows.
 */
export interface PeerMultiples {
  global: number;
  byCategory: Map<string, number>;
}

export function peerMultiples(snapshot: Snapshot, model: ModelConstants): PeerMultiples {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    if (p.category !== null) {
      const list = ratiosByCategory.get(p.category) ?? [];
      list.push(ratio);
      ratiosByCategory.set(p.category, list);
    }
  }
  const globalRaw = median(all) ?? 0.35;
  const byCategory = new Map<string, number>();
  for (const [category, ratios] of ratiosByCategory) {
    if (ratios.length < model.peer_min_sample) continue;
    const m = median(ratios);
    if (m !== null) byCategory.set(category, clamp(m, model.peer_multiple_min, model.peer_multiple_max));
  }
  return { global: clamp(globalRaw, model.peer_multiple_min, model.peer_multiple_max), byCategory };
}

/** The blended peer multiple one protocol is priced with, and its parts. */
export function peerMultipleFor(
  p: SnapshotProtocol,
  peers: PeerMultiples,
  model: ModelConstants,
): { multiple: number; categoryMultiple: number | null } {
  const categoryMultiple = p.category !== null ? (peers.byCategory.get(p.category) ?? null) : null;
  if (categoryMultiple === null) return { multiple: peers.global, categoryMultiple: null };
  const blended = model.peer_blend_category * categoryMultiple + (1 - model.peer_blend_category) * peers.global;
  return { multiple: clamp(blended, model.peer_multiple_min, model.peer_multiple_max), categoryMultiple };
}

/** One protocol's full scoring: the implied value and every multiplier that produced it. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  peers: PeerMultiples,
  model: ModelConstants,
): {
  implied: number;
  peerMultiple: number;
  categoryMultiple: number | null;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const { multiple, categoryMultiple } = peerMultipleFor(protocol, peers, model);
  const growthPct = clamp(finite(protocol.change_7d, 0), model.growth_floor_pct, model.growth_cap_pct);
  const growthMult = 1 + model.growth_weight * Math.tanh(growthPct / model.growth_scale_pct);
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_base + model.maturity_span * (Math.log1p(Math.max(ageForModel, 0)) / Math.log1p(model.maturity_horizon_days));
  const extraChains = clamp(protocol.chains.length - 1, 0, model.breadth_max_extra_chains);
  const breadthMult = 1 + model.breadth_per_chain * extraChains;
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growthMult * maturityMult * breadthMult));
  return { implied, peerMultiple: multiple, categoryMultiple, growthPct, growthMult, maturityMult, breadthMult, age };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** A rough gas band for working on a chain, from the chain's name alone. */
function gasBand(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return '$6 to $15 of ETH in gas across the plan';
  if (c.includes('solana')) return 'a few cents of SOL in fees across the plan';
  if (c.includes('bitcoin')) return '$2 to $6 of BTC in fees across the plan';
  if (c.includes('base') || c.includes('arbitrum') || c.includes('optimism') || c.includes('zksync') || c.includes('linea') || c.includes('scroll') || c.includes('mantle') || c.includes('blast') || c.includes('mode')) return 'under $1 of gas across the plan on this layer-2';
  return '$1 to $3 of gas across the plan';
}

/** How much capital one farm position needs, scaled to the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 300;
  if (p.tvl_usd >= 1_000_000_000) return 200;
  if (p.tvl_usd >= 250_000_000) return 120;
  if (p.tvl_usd >= 50_000_000) return 80;
  return 50;
}

/** How long to hold: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 120) return 75;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

/** Which family a category belongs to, for action wording. */
function familyOf(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lending';
  if (c.includes('dex') || c.includes('swap') || c.includes('aggregator')) return 'dex';
  if (c.includes('bridge')) return 'bridge';
  if (c.includes('staking') || c.includes('restak')) return 'staking';
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return 'derivatives';
  if (c.includes('curator') || c.includes('allocator')) return 'curator';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('insurance')) return 'insurance';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('stable')) return 'stablecoin';
  if (c.includes('yield') || c.includes('farm')) return 'yield';
  return 'general';
}

/** The core position a farmer opens, in the family's own terms. */
function coreAction(family: string, p: SnapshotProtocol, capital: number, chain: string): string {
  const name = p.name;
  switch (family) {
    case 'lending':
      return `Supply $${capital} of USDC as collateral in ${name} on ${chain}; supplied collateral is the activity most lending markets record.`;
    case 'dex':
      return `Add $${capital} of liquidity to ${name}'s deepest USDC pair on ${chain} and keep the LP position open rather than swapping in and out.`;
    case 'bridge':
      return `Bridge $${capital} of USDC to ${chain} through ${name}, then put the bridged funds to work in one app on the far side so the trip is not one-way.`;
    case 'staking':
      return `Stake $${capital} worth of the chain's staking asset through ${name} on ${chain} and keep the liquid receipt token in the same wallet.`;
    case 'derivatives':
      return `Deposit $${capital} of USDC as margin on ${name} and hold one small, hedged position; volume with a hedge counts without directional risk.`;
    case 'curator':
      return `Deposit $${capital} into one curated ${name} vault on ${chain} and keep the vault shares; curator vaults record depositors, not traders.`;
    case 'rwa':
      return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} through its own app and hold it in the farming wallet.`;
    case 'insurance':
      return `Buy $${capital} of cover from ${name} on ${chain} for a protocol you already use, and keep the policy NFT in the wallet.`;
    case 'prediction':
      return `Fund the wallet with $${capital} and take one position in a liquid market on ${name}, sized so a total loss is acceptable.`;
    case 'stablecoin':
      return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold the balance rather than rotating it.`;
    case 'yield':
      return `Deposit $${capital} of USDC into ${name}'s main vault on ${chain} and keep the shares for the full holding window below.`;
    default:
      return `Deposit $${capital} of USDC into ${name} on ${chain} through its own app and keep the position open for the full holding window below.`;
  }
}

/** The second, reinforcing action for a family: the step that separates a farmer from a passer-by. */
function secondAction(family: string, p: SnapshotProtocol, chain: string): string {
  const name = p.name;
  switch (family) {
    case 'lending':
      return `Borrow a small amount against the collateral — under 30% of its value — and repay it once, so the wallet shows both sides of the market.`;
    case 'dex':
      return `Route two ordinary swaps a week through ${name} on ${chain} instead of another venue, so the wallet builds a trading history, not just a deposit.`;
    case 'bridge':
      return `Make one return trip of a smaller amount a few weeks later; round trips are the pattern bridge point systems usually reward.`;
    case 'staking':
      return `Restake or redeposit the receipt token once inside ${name}'s own ecosystem if it offers one, and keep the second receipt too.`;
    case 'derivatives':
      return `Close and reopen the hedge once a week at the same size; steady, boring volume is what fee-based reward programs measure.`;
    case 'curator':
      return `Split a second, smaller deposit into a different ${name} vault on ${chain} so the wallet appears in more than one vault's records.`;
    case 'rwa':
      return `Claim the asset's yield once from ${name}'s own page during the window, so the wallet has an on-record interaction beyond minting.`;
    case 'insurance':
      return `Renew or extend the cover once before it lapses; a lapsed policy reads as a one-off, a renewal reads as a customer.`;
    case 'prediction':
      return `Settle the position at expiry from the same wallet and take one further position the following week at the same small size.`;
    case 'stablecoin':
      return `Use the stable asset once inside ${name}'s own app — a payment, a swap or a vault deposit — rather than only holding it.`;
    case 'yield':
      return `Compound the vault's yield once midway through the window by redepositing it in ${name} on ${chain}, and note the date in the farm log.`;
    default:
      return `Repeat ${name}'s core action once more, at half size, two weeks later, so the wallet shows a pattern rather than a single visit.`;
  }
}

/**
 * A protocol's farm plan: seven steps, written from the protocol's own record — its category's
 * actions, its first chain's gas band, capital scaled to its TVL, a holding window scaled to its
 * age, and a multi-chain note when it runs on more than one chain. The same generator writes every
 * plan; only the record changes.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const family = familyOf(p);
  const gas = gasBand(chain);
  const multi =
    p.chains.length > 1
      ? ` ${p.name} runs on ${p.chains.length} chains in the snapshot; stay on ${chain} for the whole plan so the activity is not scattered.`
      : '';
  const steps = [
    `Set up one fresh wallet for this farm and fund it from your main wallet in a single transfer; keep the seed phrase offline and never reuse this wallet for unrelated protocols. Cost: one transfer fee. Time: 10 minutes.`,
    `${coreAction(family, p, capital, chain)}${multi} Cost: $${capital} of capital plus gas. Time: 20 minutes to set up.`,
    `${secondAction(family, p, chain)} Cost: ${gas}. Time: 15 minutes.`,
    `Return once a week for a small qualifying action — a deposit top-up, a claim, a vote or a swap — so the wallet appears active in several weekly snapshots, not just one. Cost: about $2 of gas a week on ${chain}. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days. ${age !== null && age < 365 ? `${p.name} records ${age} days in the snapshot, a young listing, so a longer window separates committed wallets from launch-week tourists.` : `A ${hold}-day window covers several snapshot cycles and is long enough for points programs to count the wallet.`} Cost: the $${capital} stays in the position. Time: ${hold} days.`,
    `Check rewards only on ${p.name}'s own site or its verified social account, and claim only from a link published there; never pay a fee to claim and never sign a blind approval. Cost: nothing to check. Time: 10 minutes.`,
    `Log the wallet, chain, dates and transaction hashes in a farm log, and unwind in the reverse order you entered — withdraw, repay, unbridge — once the window ends or the protocol announces its token terms. Cost: ${gas}. Time: 30 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const peers = peerMultiples(snapshot, model);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const scoredAll = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, score: impliedValue(p, snapshot.as_of, peers, model).implied }))
    .sort((a, b) => b.score - a.score || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  for (const { p } of scoredAll.slice(0, EARLY_ROWS)) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => ({ p, v: impliedValue(p, snapshot.as_of, peers, model) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      peer_multiple: round4(s.v.peerMultiple),
      category_multiple: s.v.categoryMultiple === null ? null : round4(s.v.categoryMultiple),
      global_multiple: round4(peers.global),
      growth_pct: Math.round(s.v.growthPct * 100) / 100,
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      breadth_multiplier: round4(s.v.breadthMult),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

function radarRow(row: BoardRow, watch: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    peer_multiple: row.model.peer_multiple,
    category_multiple: row.model.category_multiple,
    global_multiple: row.model.global_multiple,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
    watchlist: watch.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const watch = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watch.has(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map((row) => radarRow(row, watch)),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. Same checks the scorer runs, restated. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board repeats a slug';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not in the snapshot`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value: a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has no name`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
