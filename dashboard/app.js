'use strict';
/* LaunchLens dashboard: renders window.RADAR (written by main.ts as ../data.js). No fetch, no
   network, no framework. Views: the ranked board with filters, one detail page per protocol with
   its model breakdown and farm plan, the live-token set shown apart, and the model card. */

const R = window.RADAR;
const app = document.getElementById('app');
const meta = document.getElementById('meta');
const tabs = document.getElementById('tabs');

const bySlug = new Map(R.rows.map((r) => [r.slug, r]));

const state = { q: '', category: '', chain: '', minTvl: 0, sort: 'rank', dir: 1 };

function fmtUsd(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}
function fmtPct(v) {
  if (v === null || v === undefined) return '<span class="flat">no data</span>';
  const cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
  const sign = v > 0 ? '+' : '';
  return `<span class="${cls}">${sign}${v.toFixed(2)}%</span>`;
}
function fmtMult(v) {
  return v === null || v === undefined ? '—' : '×' + v.toFixed(3);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function chips(items) {
  return `<span class="chips">${items.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</span>`;
}

meta.innerHTML =
  `Snapshot <b>${esc(R.as_of)}</b> · source <b>DefiLlama</b><br>` +
  `Model <b>${esc(R.model_version)}</b> · <b>${R.board_size}</b> ranked · <b>${R.live_size}</b> live set aside`;

tabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (!btn) return;
  location.hash = btn.dataset.view === 'board' ? '' : btn.dataset.view;
});
function markTabs(view) {
  tabs.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
}

/* ---------- board view ---------- */

function categories() {
  return [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
}
function chainNames() {
  return [...new Set(R.rows.flatMap((r) => r.chains))].sort();
}
function visibleRows() {
  let rows = R.rows.filter((r) => {
    if (state.q && !(r.name.toLowerCase().includes(state.q) || r.slug.includes(state.q))) return false;
    if (state.category && r.category !== state.category) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    if (state.minTvl && r.tvl_usd < state.minTvl) return false;
    return true;
  });
  const key = state.sort;
  rows.sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    return (av < bv ? -1 : av > bv ? 1 : a.rank - b.rank) * state.dir;
  });
  return rows;
}

function renderBoard() {
  markTabs('board');
  const totalImplied = R.rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const top = R.rows[0];
  app.innerHTML = `
    <section class="strip">
      <div class="stat"><div class="k">Protocols ranked</div><div class="v">${R.board_size}</div><div class="s">${R.watchlist_size} watchlist · ${R.early_size} early finds</div></div>
      <div class="stat"><div class="k">Combined implied value</div><div class="v">${fmtUsd(totalImplied)}</div><div class="s">model estimate, not a market price</div></div>
      <div class="stat"><div class="k">Strongest signal</div><div class="v">${esc(top.name)}</div><div class="s">implied ${fmtUsd(top.implied_value_usd)} on ${fmtUsd(top.tvl_usd)} TVL</div></div>
      <div class="stat"><div class="k">Watchlist floor</div><div class="v">${fmtUsd(R.floor_usd)}</div><div class="s">every watchlist protocol is ranked</div></div>
    </section>
    <section class="filters">
      <label>Search <input type="search" id="f-q" placeholder="name or slug" value="${esc(state.q)}"></label>
      <label>Category <select id="f-cat"><option value="">All categories</option>${categories().map((c) => `<option ${c === state.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Chain <select id="f-chain"><option value="">All chains</option>${chainNames().map((c) => `<option ${c === state.chain ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Min TVL <select id="f-tvl">
        <option value="0">Any</option>
        <option value="10000000" ${state.minTvl === 1e7 ? 'selected' : ''}>$10M+</option>
        <option value="50000000" ${state.minTvl === 5e7 ? 'selected' : ''}>$50M+</option>
        <option value="250000000" ${state.minTvl === 2.5e8 ? 'selected' : ''}>$250M+</option>
      </select></label>
      <span class="count" id="f-count"></span>
    </section>
    <div id="board-table"></div>`;

  const draw = () => {
    const rows = visibleRows();
    document.getElementById('f-count').textContent = `${rows.length} of ${R.board_size} shown`;
    const box = document.getElementById('board-table');
    if (rows.length === 0) {
      box.innerHTML = '<div class="empty">No protocol matches those filters. Loosen one and the radar sweeps again.</div>';
      return;
    }
    const arrow = (k) => (state.sort === k ? (state.dir === 1 ? ' ↑' : ' ↓') : '');
    box.innerHTML = `<table><thead><tr>
      <th class="sortable" data-k="rank">#${arrow('rank')}</th><th>Protocol</th><th>Category</th><th>Chains</th>
      <th class="num sortable" data-k="tvl_usd">TVL${arrow('tvl_usd')}</th>
      <th class="num sortable" data-k="change_7d">7d change${arrow('change_7d')}</th>
      <th class="num sortable" data-k="implied_value_usd">Implied value${arrow('implied_value_usd')}</th>
      <th class="num">Peer ×</th>
    </tr></thead><tbody>
      ${rows.map((r) => `<tr data-slug="${esc(r.slug)}">
        <td class="rank">${r.rank}</td>
        <td><span class="name">${esc(r.name)}</span>${r.watchlist ? '<span class="watch">watchlist</span>' : ''}</td>
        <td>${esc(r.category ?? '—')}</td>
        <td>${chips(r.chains.slice(0, 3))}${r.chains.length > 3 ? ` <span class="chip">+${r.chains.length - 3}</span>` : ''}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num">${fmtPct(r.change_7d)}</td>
        <td class="num implied">${fmtUsd(r.implied_value_usd)}</td>
        <td class="num">${fmtMult(r.peer_multiple)}</td>
      </tr>`).join('')}
    </tbody></table>`;
    box.querySelectorAll('tbody tr').forEach((tr) => tr.addEventListener('click', () => { location.hash = 'p/' + tr.dataset.slug; }));
    box.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.k;
      if (state.sort === k) state.dir = -state.dir;
      else { state.sort = k; state.dir = k === 'rank' ? 1 : -1; }
      draw();
    }));
  };
  document.getElementById('f-q').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); draw(); });
  document.getElementById('f-cat').addEventListener('change', (e) => { state.category = e.target.value; draw(); });
  document.getElementById('f-chain').addEventListener('change', (e) => { state.chain = e.target.value; draw(); });
  document.getElementById('f-tvl').addEventListener('change', (e) => { state.minTvl = Number(e.target.value); draw(); });
  draw();
}

/* ---------- detail view ---------- */

function renderDetail(slug) {
  const r = bySlug.get(slug);
  if (!r) { renderBoard(); return; }
  markTabs('board');
  const base = r.tvl_usd * r.peer_multiple;
  app.innerHTML = `
    <button class="back" id="back">← Back to the board</button>
    <div class="detail-head">
      <div>
        <h2>${esc(r.name)}${r.watchlist ? '<span class="watch">watchlist</span>' : ''}</h2>
        <div class="sub">Rank #${r.rank} of ${R.board_size} · ${esc(r.category ?? 'Uncategorised')} · records no token in the ${esc(R.as_of)} snapshot</div>
      </div>
      <div class="big-implied"><div class="k">Implied launch value</div><div class="v">${fmtUsd(r.implied_value_usd)}</div></div>
    </div>
    <div class="cards">
      <section class="card">
        <h3>Snapshot record</h3>
        <div class="kv"><span class="k">Total value locked</span><span class="v">${fmtUsd(r.tvl_usd)}</span></div>
        <div class="kv"><span class="k">TVL change, 7 days</span><span class="v">${fmtPct(r.change_7d)}</span></div>
        <div class="kv"><span class="k">Listed for</span><span class="v">${r.age_days === null ? 'age not recorded' : r.age_days + ' days'}${r.listed_at ? ` (since ${esc(r.listed_at)})` : ''}</span></div>
        <div class="kv"><span class="k">Chains</span><span class="v">${r.chains.map(esc).join(', ') || '—'}</span></div>
        <div class="kv"><span class="k">Token record</span><span class="v">none — no market cap, no CoinGecko id, no symbol</span></div>
      </section>
      <section class="card">
        <h3>How the model prices it</h3>
        <div class="kv"><span class="k">TVL × peer multiple ${fmtMult(r.peer_multiple)}</span><span class="v">${fmtUsd(base)}</span></div>
        <div class="kv"><span class="k">Peer multiple from</span><span class="v">${r.category_multiple === null ? 'global live median (category sample too small)' : `${esc(r.category ?? '')} live median ${fmtMult(r.category_multiple)} blended with global ${fmtMult(r.global_multiple)}`}</span></div>
        <div class="kv"><span class="k">× growth (7d momentum)</span><span class="v">${fmtMult(r.growth_multiplier)}</span></div>
        <div class="kv"><span class="k">× maturity (listing age)</span><span class="v">${fmtMult(r.maturity_multiplier)}</span></div>
        <div class="kv"><span class="k">× breadth (chain reach)</span><span class="v">${fmtMult(r.breadth_multiplier)}</span></div>
        <div class="kv"><span class="k">= implied value</span><span class="v implied">${fmtUsd(r.implied_value_usd)}</span></div>
        <p>The peer multiple is what the market already pays, per dollar of TVL, for live protocols in the same line of business. The other three factors nudge that anchor for this protocol's own momentum, age and reach — nothing else enters the price.</p>
      </section>
      <section class="card wide">
        <h3>Farm plan — if it launches a token</h3>
        <p>Seven steps generated from this protocol's own record: its category's actions, its main chain's costs, capital scaled to its TVL and a holding window scaled to its age. A plan is a checklist for being a genuine early user, not a guarantee of any reward.</p>
        <ol class="plan">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      </section>
    </div>`;
  document.getElementById('back').addEventListener('click', () => { location.hash = ''; });
  window.scrollTo(0, 0);
}

/* ---------- live view ---------- */

function renderLive() {
  markTabs('live');
  app.innerHTML = `
    <p class="note">These protocols already trade, so the radar does not rank them — it shows the market's own values.
    They matter here for one reason: their market-cap-to-TVL ratios are the anchors the model prices pre-token protocols with.</p>
    <table><thead><tr><th>Protocol</th><th>Category</th><th>Chains</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">MCap / TVL</th><th class="num">7d change</th></tr></thead>
    <tbody>${R.live.map((p) => `<tr>
      <td><span class="name">${esc(p.name)}</span></td>
      <td>${esc(p.category ?? '—')}</td>
      <td>${chips(p.chains.slice(0, 3))}</td>
      <td class="num">${fmtUsd(p.tvl_usd)}</td>
      <td class="num">${fmtUsd(p.mcap_usd)}</td>
      <td class="num">${p.mcap_usd && p.tvl_usd ? fmtMult(p.mcap_usd / p.tvl_usd) : '—'}</td>
      <td class="num">${fmtPct(p.change_7d)}</td>
    </tr>`).join('')}</tbody></table>`;
}

/* ---------- model card ---------- */

function renderModel() {
  markTabs('model');
  const m = R.model;
  app.innerHTML = `
    <div class="model-grid">
      <section class="card">
        <h3>The method, in one formula</h3>
        <div class="formula">implied value = TVL × peer multiple × growth × maturity × breadth

peer multiple = ${m.peer_blend_category} × category live median MCap/TVL
              + ${(1 - m.peer_blend_category).toFixed(2)} × global live median MCap/TVL
              (clamped to [${m.peer_multiple_min}, ${m.peer_multiple_max}];
               categories with fewer than ${m.peer_min_sample} live peers
               fall back to the global median;
               exchanges are excluded as anchors)

growth   = 1 + ${m.growth_weight} × tanh(clamp(7d TVL change, ${m.growth_floor_pct}%, ${m.growth_cap_pct}%) / ${m.growth_scale_pct})
maturity = ${m.maturity_base} + ${m.maturity_span} × log(1 + age in days) / log(1 + ${m.maturity_horizon_days})
           (age not recorded → ${m.unknown_age_days} days assumed)
breadth  = 1 + ${m.breadth_per_chain} × min(chains − 1, ${m.breadth_max_extra_chains})</div>
        <p>Model version <b>${esc(R.model_version)}</b>. One function scores every protocol; no name is special-cased, and nothing outside the sealed snapshot is consulted — no prices, no social signals, no outside knowledge of any protocol.</p>
      </section>
      <section class="card">
        <h3>Why price it this way</h3>
        <p><b>Peer-anchored, not TVL-flat.</b> A flat multiple of TVL pretends a dollar locked in a lending market is worth what a dollar in a derivatives venue is worth. Live markets disagree, category by category — so the anchor is each category's own live median.</p>
        <p><b>Momentum with a ceiling.</b> The tanh curve rewards a strong week without letting a 4,000% spike on a small base buy the top of the board; growth can move a price by at most ±50%.</p>
        <p><b>Age is evidence.</b> A protocol that has held TVL for three years has survived conditions a three-week listing has not met. The log curve pays for that survival, with diminishing returns.</p>
        <p><b>Reach is worth a little.</b> Each extra chain is distribution a token launch can activate — worth a few percent, never a ranking on its own.</p>
      </section>
      <section class="card">
        <h3>What the board includes</h3>
        <p>Every protocol on the snapshot's watchlist is ranked — coverage is a promise, not a sample. Below the ${fmtUsd(R.floor_usd)} floor, the board adds the strongest early protocols that record no token, are not exchanges and are not versioned pools of another protocol: ${R.early_size} of them, ${R.board_size} rows in all.</p>
        <p>Protocols that already trade are never ranked. They appear in the Live tokens view at the market's own values.</p>
      </section>
      <section class="card">
        <h3>Limits, stated plainly</h3>
        <p>The snapshot is one day (${esc(R.as_of)}) and ten fields per protocol. The model cannot see revenue, users, code quality, audits, team or intent — all of which move real launch values. A protocol "records no token" in this data; some may have tokens the snapshot does not capture, and many will never launch one. Treat the board as a triage instrument: where to look first, not what anything is worth.</p>
      </section>
    </div>`;
}

/* ---------- router ---------- */

function route() {
  const h = location.hash.replace(/^#\/?/, '');
  if (h.startsWith('p/')) renderDetail(decodeURIComponent(h.slice(2)));
  else if (h === 'live') renderLive();
  else if (h === 'model') renderModel();
  else renderBoard();
}
window.addEventListener('hashchange', route);
route();
