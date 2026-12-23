/* Styles of the panel: design tokens, the shell, and the components. */

export const STYLE = `
  /* Design tokens. Colours come from the Home Assistant theme, so light, dark and custom
   * themes apply; the fallbacks are only for running outside Home Assistant. */
  :host {
    --ebag-surface: var(--card-background-color, #fff);
    --ebag-text: var(--primary-text-color, #212121);
    --ebag-muted: var(--secondary-text-color, #727272);
    --ebag-border: var(--divider-color, #dcdcdc);
    --ebag-subtle: var(--secondary-background-color, #eee);
    --ebag-accent: var(--primary-color, #03a9f4);
    --ebag-on-accent: var(--text-primary-color, #fff);
    --ebag-danger: var(--error-color, #b00020);
    --ebag-success: var(--success-color, #2e7d32);
    --ebag-warning: var(--warning-color, #b26a00);
    --ebag-space-1: 4px; --ebag-space-2: 8px; --ebag-space-3: 12px; --ebag-space-4: 16px; --ebag-space-5: 24px;
    --ebag-radius: 12px; --ebag-radius-sm: 8px;
    --ebag-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.2));
    --ebag-touch: 44px;
    --ebag-up: #dc3c3d; --ebag-down: #0aac23; /* a price that rose, a price that fell */
    display: block; padding: var(--ebag-space-4); color: var(--ebag-text);
    font-family: var(--paper-font-body1_-_font-family, var(--ha-font-family-body, sans-serif));
    box-sizing: border-box;
  }
  /* The shell: an app bar, the sections, and the page. Narrow screens stack them; wide ones
   * put the sections in a column on the left. */
  .shell { max-width: 1180px; margin: 0 auto; display: grid; gap: var(--ebag-space-3);
    grid-template-columns: minmax(0, 1fr); }
  .app-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ebag-space-3); }
  .app-bar h1 { margin: 0; flex: 1 1 auto; }
  .app-bar .account { display: flex; align-items: center; gap: var(--ebag-space-2); }
  .nav { display: flex; gap: var(--ebag-space-2); overflow-x: auto; position: sticky; top: 0; z-index: 2;
    padding: var(--ebag-space-1) 0; background: var(--primary-background-color, transparent); }
  .nav button { flex: 1 0 auto; white-space: nowrap; font-weight: 500; }
  .nav button[aria-current="page"] { background: var(--ebag-accent); color: var(--ebag-on-accent); border-color: transparent; }
  .page { min-width: 0; }
  .grid { display: grid; gap: var(--ebag-space-3); grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); margin-bottom: var(--ebag-space-3); }
  .stat { background: var(--ebag-surface); border-radius: var(--ebag-radius); padding: var(--ebag-space-3);
    box-shadow: var(--ebag-shadow); min-width: 0; }
  .stat .label { font-size: 13px; color: var(--ebag-muted); }
  .stat .value { font-size: 24px; font-weight: 600; overflow-wrap: anywhere; }
  .stat .note { font-size: 12px; color: var(--ebag-muted); }
  .avatar-lg { width: 48px; height: 48px; border-radius: 50%; object-fit: cover; flex: none; background: var(--ebag-subtle); }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; background: var(--ebag-muted); }
  .dot.ok { background: var(--ebag-success); }
  .flow-state { font-size: 13px; color: var(--ebag-muted); margin: 0 0 var(--ebag-space-2); }
  .flow-state.awaiting_confirmation, .flow-state.adding, .flow-state.unmapped { color: var(--ebag-text); font-weight: 600; }
  .flow-state.success { color: var(--ebag-success); font-weight: 600; }
  .flow-state.failed { color: var(--ebag-danger); font-weight: 600; }
  .card.failure { border: 1px solid var(--ebag-danger); }
  .toolbar { display: grid; gap: var(--ebag-space-2); grid-template-columns: minmax(0, 1fr); margin: var(--ebag-space-2) 0; }
  .toolbar input, .toolbar select { width: 100%; min-width: 0; }
  .empty { padding: var(--ebag-space-3) 0; }
  @media (min-width: 700px) { .toolbar { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr); } }
  .toolbar.single { grid-template-columns: minmax(0, 1fr); }
  .find { margin-top: var(--ebag-space-3, 16px); padding-top: var(--ebag-space-2); border-top: 1px solid var(--ebag-border); }
  .find h3 { margin: 0 0 var(--ebag-space-1, 4px); font-size: 15px; }
  .catalog-toolbar { grid-template-columns: minmax(0, 1fr); }
  @media (min-width: 700px) { .catalog-toolbar { grid-template-columns: minmax(0, 2fr) minmax(0, 1.5fr) minmax(0, 1fr); } }
  details.more { margin: var(--ebag-space-1) 0; }
  details.more summary { cursor: pointer; font-size: 13px; color: var(--ebag-muted); min-height: var(--ebag-touch); display: flex; align-items: center; }
  .desc { font-size: 13px; white-space: pre-line; overflow-wrap: anywhere; margin-top: var(--ebag-space-1); }
  ul.plain { list-style: none; margin: 0; padding: 0; }
  ul.plain li { border-top: 1px solid var(--ebag-border); }
  ul.plain li:first-child { border-top: 0; }
  .dot.bad { background: var(--ebag-danger); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible {
    outline: 3px solid var(--ebag-accent); outline-offset: 2px; }
  button, select, input { min-height: var(--ebag-touch); }
  input[type=checkbox] { min-height: 0; }
  @media (min-width: 900px) {
    :host { padding: var(--ebag-space-5); }
    .shell { grid-template-columns: 200px minmax(0, 1fr); align-items: start; }
    .app-bar { grid-column: 1 / -1; }
    .nav { flex-direction: column; overflow: visible; position: sticky; top: var(--ebag-space-4); }
    .nav button { text-align: left; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
  }
  h1 { font-size: 22px; margin: 0 0 12px; }
  h2 { font-size: 16px; margin: 20px 0 8px; }
  .card { background: var(--ebag-surface); border-radius: 12px; padding: 12px;
    box-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.2)); margin-bottom: 12px; }
  .viewfinder { position: relative; overflow: hidden; border-radius: 8px; line-height: 0; background: #000; }
  video { width: 100%; height: auto; display: block; }
  .guide { position: absolute; left: 3%; top: 30%; width: 94%; height: 40%; box-sizing: border-box;
    border: 3px solid rgba(255,255,255,.95); border-radius: 10px; pointer-events: none;
    box-shadow: 0 0 0 2px rgba(0,0,0,.45), inset 0 0 0 2px rgba(0,0,0,.25); }
  .guide.hit { border-color: #4caf50; }
  .coach { position: absolute; left: 0; right: 0; bottom: 0; padding: 8px 10px; line-height: 1.3;
    font-size: 14px; color: #fff; background: rgba(0,0,0,.7); text-align: center; }
  .coach.dark { background: rgba(190,90,0,.9); }
  .coach.ok { background: rgba(46,125,50,.92); }
  .live { font: 12px monospace; color: var(--ebag-muted); margin: 6px 0; overflow-wrap: anywhere; }
  .read { font-weight: 500; margin: 4px 0; overflow-wrap: anywhere; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0; }
  button, select, input { font: inherit; padding: 8px 12px; border-radius: 8px;
    border: 1px solid var(--ebag-border); background: var(--ebag-surface);
    color: var(--ebag-text); }
  button.primary { background: var(--ebag-accent); color: var(--ebag-on-accent); border: 0; }
  button.danger { color: var(--ebag-danger); }
  input { flex: 1; min-width: 120px; }
  .status { padding: 8px 12px; border-radius: 8px; margin: 8px 0; background: var(--ebag-subtle); }
  .status.ok { background: var(--ebag-success); color: #fff; }
  .status.error { background: var(--ebag-danger); color: #fff; }
  .item { display: flex; gap: 12px; align-items: center; padding: 8px 0;
    border-top: 1px solid var(--ebag-border); }
  .item:first-child { border-top: 0; }
  .thumb { width: 56px; height: 56px; border-radius: 6px; overflow: hidden; flex: none;
    background: var(--ebag-subtle); }
  .thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .swipe { position: relative; overflow: hidden; border-top: 1px solid var(--ebag-border); }
  .swipe .item { border-top: 0; padding: 8px 0; }
  .swipe-bg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: flex-end;
    padding-right: 24px; background: var(--ebag-danger); color: #fff; font-weight: 600; }
  .swipe-fg { position: relative; background: var(--ebag-surface); touch-action: pan-y; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
    transition: transform .2s; }
  .swipe-fg.dragging { transition: none; }
  .summary { font-size: 18px; font-weight: 600; margin: 2px 0; }
  .status button { margin-left: 8px; }
  .stepper button { min-width: 44px; font-size: 18px; }
  .check { display: block; margin: 8px 0; font-size: 14px; }
  input[type=checkbox] { flex: none; min-width: 0; }
  input[type=range] { flex: 1; min-width: 80px; padding: 0; }
  .item .info { flex: 1; min-width: 0; }
  .item .name { font-weight: 500; overflow-wrap: anywhere; }
  .item .meta { font-size: 13px; color: var(--ebag-muted); overflow-wrap: anywhere; }
  .unavailable { color: var(--ebag-danger); font-weight: 500; }
  .hint { font-size: 13px; color: var(--ebag-muted); }
  .sheet { border: 2px solid var(--ebag-accent); }
  .tabs { display: flex; gap: 8px; margin: 0 0 12px; }
  .tabs button { flex: 1; font-weight: 500; }
  .tabs button.active { background: var(--ebag-accent); color: var(--ebag-on-accent); border: 0; }
  .nopic { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
    color: var(--ebag-danger); font-weight: 700; }
  .avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; flex: none; }
  .trend { font-size: 13px; font-weight: 500; }
  .trend.higher { color: var(--ebag-danger); }
  .trend.lower { color: var(--ebag-success); }
  .trend.same { color: var(--ebag-muted); font-weight: 400; }
  .item .code { font-family: monospace; }
  input.qty { flex: 0 1 80px; min-width: 60px; text-align: center; }
  .thumb.has-prices { cursor: pointer; }
  .thumb.has-prices:hover, .thumb.has-prices:focus-visible { outline: 2px solid var(--ebag-accent); outline-offset: 1px; }
  .price-backdrop { position: fixed; inset: 0; z-index: 20; background: rgba(0,0,0,.45); display: flex;
    align-items: center; justify-content: center; padding: var(--ebag-space-3); }
  .price-pop { background: var(--ebag-surface); color: var(--ebag-text); border-radius: var(--ebag-radius);
    box-shadow: 0 6px 24px rgba(0,0,0,.35); padding: var(--ebag-space-3); box-sizing: border-box;
    width: min(380px, 100%); max-height: min(560px, 100%); overflow: auto;
    resize: both; min-width: min(280px, 100%); min-height: 200px; }
  .price-pop.hover { position: fixed; z-index: 20; width: min(340px, calc(100vw - 16px)); max-height: 420px; }
  .price-pop.sized { width: min(var(--pop-w), 100%); height: min(var(--pop-h), 100%); max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px); }
  .price-pop.hover.sized { width: min(var(--pop-w), calc(100vw - 16px)); height: min(var(--pop-h), calc(100vh - 16px));
    max-height: calc(100vh - 16px); }
  .price-head { display: flex; align-items: center; gap: var(--ebag-space-2); }
  .price-head h2 { flex: 1; margin: 0 0 var(--ebag-space-1); font-size: 16px; overflow-wrap: anywhere; }
  @media (max-width: 600px) {
    .price-backdrop { align-items: flex-end; padding: 0; }
    .price-pop.pinned { width: 100%; max-width: 100%; border-radius: var(--ebag-radius) var(--ebag-radius) 0 0;
      max-height: 85vh; resize: none; }
    .price-pop.pinned.sized { width: 100%; height: min(var(--pop-h), 92vh); max-height: 92vh; }
  }
  .past-lines { max-height: 420px; overflow: auto; margin: var(--ebag-space-2) 0; }
  .past-lines .item.cannot-buy { opacity: .75; }
  .past-totals { margin: var(--ebag-space-2) 0; }
  .past-totals .trend { font-size: 14px; }
  .price-chart > .spend-wrap { flex-basis: 240px; }
  .spend-chart > button { align-self: flex-start; margin-top: var(--ebag-space-2); }
  .spend-plot { position: absolute; left: 0; top: 0; display: block; overflow: visible; }
  .spend-plot .grid { stroke: var(--ebag-border); stroke-width: 1; }
  .spend-plot .axis { stroke: var(--ebag-muted); stroke-width: 1; opacity: .6; }
  .spend-plot .tick { fill: var(--ebag-muted); font-size: 10px; }
  .spend-plot .plabel { fill: var(--ebag-text); font-size: 10px; font-weight: 500; }
  .spend-plot .bar { fill: var(--ebag-accent); stroke: var(--ebag-surface); stroke-width: 1; }
  .spend-plot .bar.open { fill-opacity: .45; stroke: var(--ebag-accent); stroke-dasharray: 3 2; }
  .spend-plot .bar.selected { stroke: var(--ebag-text); stroke-width: 2; stroke-dasharray: none; }
  .swatch { display: inline-block; width: 14px; height: 10px; border-radius: 2px; background: var(--ebag-accent); opacity: .45;
    border: 1px dashed var(--ebag-accent); box-sizing: border-box; }
  .swatch.full { opacity: 1; border-style: solid; }
  .spend-card .spend-head { display: flex; align-items: center; gap: var(--ebag-space-2); }
  .spend-card .spend-head h2 { flex: 1; margin: 0; }
  .icon .icon-fill { fill: var(--ebag-accent); }
  .icon .icon-ring { stroke: var(--ebag-accent); }
  .icon .icon-mark { stroke: var(--ebag-on-accent); }
  .spend-line { display: flex; justify-content: space-between; gap: var(--ebag-space-3); padding: 6px 0;
    border-top: 1px solid var(--ebag-border); }
  .spend-line:first-of-type { border-top: 0; }
  .spend-line .figure { font-weight: 600; white-space: nowrap; text-align: right; }
  .spend-line .figure .note { display: block; font-weight: 400; font-size: 12px; color: var(--ebag-muted); white-space: normal; }
  .price-now .big { font-size: 22px; font-weight: 600; }
  .price-pop { display: flex; flex-direction: column; }
  .price-pop > * { flex-shrink: 0; }
  .price-pop > .price-chart { flex: 1 0 auto; display: flex; flex-direction: column; }
  .price-chart > * { flex-shrink: 0; }
  .price-chart > .price-plot-wrap { flex: 1 1 170px; min-height: 150px; }
  .price-plot-wrap { position: relative; touch-action: pan-y; -webkit-user-select: none; user-select: none; margin: var(--ebag-space-2) 0 0; }
  .price-plot { position: absolute; left: 0; top: 0; display: block; overflow: visible; }
  .price-plot .plabel { fill: var(--ebag-text); font-size: 11px; font-weight: 500; }
  .price-plot .grid { stroke: var(--ebag-border); stroke-width: 1; }
  .price-plot .axis { stroke: var(--ebag-muted); stroke-width: 1; opacity: .6; }
  .price-plot .tick { fill: var(--ebag-muted); font-size: 10px; }
  .price-plot .seg { stroke-width: 2; stroke-linecap: round; fill: none; }
  .price-plot .seg.higher { stroke: var(--ebag-up); }
  .price-plot .seg.lower { stroke: var(--ebag-down); }
  .price-plot .seg.same, .price-plot .seg.first { stroke: var(--ebag-muted); }
  .price-plot .mark { stroke: var(--ebag-surface); stroke-width: 2; stroke-linejoin: round; paint-order: stroke; }
  .price-plot .mark.higher { fill: var(--ebag-up); }
  .price-plot .mark.lower { fill: var(--ebag-down); }
  .price-plot .mark.same, .price-plot .mark.first { fill: var(--ebag-muted); }
  .price-plot .cross { stroke: var(--ebag-muted); stroke-width: 1; stroke-dasharray: 3 3; }
  .price-plot-wrap:focus-visible { outline: 3px solid var(--ebag-accent); outline-offset: 2px; }
  .price-readout { min-height: 2.6em; margin: var(--ebag-space-1) 0; font-size: 14px; font-weight: 500; overflow-wrap: anywhere; }
  .legend { display: flex; flex-wrap: wrap; gap: var(--ebag-space-1) var(--ebag-space-3); font-size: 12px; color: var(--ebag-muted); }
  .legend-item { display: inline-flex; align-items: center; gap: 4px; }
  .key { font-size: 12px; }
  .key.higher { color: var(--ebag-up); }
  .key.lower { color: var(--ebag-down); }
  .key.same, .key.first { color: var(--ebag-muted); }
  details.price-list { margin-top: var(--ebag-space-2); }
  details.price-list summary { cursor: pointer; font-size: 13px; color: var(--ebag-muted); min-height: var(--ebag-touch); display: flex; align-items: center; }
  .table-wrap { overflow-x: auto; max-height: 240px; overflow-y: auto; }
  .price-table { border-collapse: collapse; width: 100%; font-size: 13px; }
  .price-table th, .price-table td { text-align: left; padding: 4px 8px 4px 0; border-top: 1px solid var(--ebag-border); vertical-align: top; }
  .price-table th { font-weight: 600; color: var(--ebag-muted); position: sticky; top: 0; background: var(--ebag-surface); }
  button:disabled, input:disabled, select:disabled { opacity: .5; }
`;
