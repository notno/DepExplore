// DepExplore — Modules tab.
//
// Data flow: fetch /api/modules once (the full precomputed adjacency map),
// keep it in memory, but only materialize Cytoscape nodes/edges as the
// user expands them. This gives us snappy per-click expansion without
// dumping thousands of nodes onto the canvas.

const CATEGORY_COLORS = {
  Runtime: '#4c9aff',
  Editor: '#f59e0b',
  Developer: '#a78bfa',
  Plugin: '#34d399',
  ThirdParty: '#f472b6',
  Programs: '#fb923c',
  Restricted: '#ef4444',
  Other: '#64748b',
};

const EDGE_KIND_STYLE = {
  publicDeps:       { lineStyle: 'solid',  width: 2.2, opacity: 0.9, label: 'public' },
  privateDeps:      { lineStyle: 'dashed', width: 2.0, opacity: 0.8, label: 'private' },
  dynamicDeps:      { lineStyle: 'dotted', width: 2.0, opacity: 0.8, label: 'dynamic' },
  publicIncludes:   { lineStyle: 'solid',  width: 1.0, opacity: 0.5, label: 'public-include' },
  privateIncludes:  { lineStyle: 'dashed', width: 1.0, opacity: 0.5, label: 'private-include' },
};

const state = {
  modules: null,     // { [name]: moduleRecord } from the server
  meta: null,        // { moduleCount, generatedAt, ... }
  expanded: new Set(),
  cy: null,
};

cytoscape.use(cytoscapeDagre);

async function boot() {
  const res = await fetch('/api/modules');
  if (!res.ok) {
    document.getElementById('meta').textContent = 'failed to load modules.json — run `npm run build`.';
    return;
  }
  const data = await res.json();
  state.modules = data.modules;
  state.meta = data;

  document.getElementById('meta').textContent =
    `${data.moduleCount} modules · ${data.unresolvedCount} external refs · indexed ${new Date(data.generatedAt).toLocaleString()}`;

  populateDatalist();
  initCytoscape();
  wireControls();
  setSeed('Core');
}

function populateDatalist() {
  const dl = document.getElementById('moduleList');
  const frag = document.createDocumentFragment();
  for (const name of Object.keys(state.modules).sort()) {
    const opt = document.createElement('option');
    opt.value = name;
    frag.appendChild(opt);
  }
  dl.appendChild(frag);
}

function initCytoscape() {
  state.cy = cytoscape({
    container: document.getElementById('cy'),
    minZoom: 0.15,
    maxZoom: 3,
    wheelSensitivity: 0.2,
    style: [
      {
        selector: 'node',
        style: {
          'background-color': (ele) => CATEGORY_COLORS[ele.data('category')] || CATEGORY_COLORS.Other,
          'label': 'data(label)',
          'color': '#e6edf3',
          'font-size': 11,
          'font-family': 'ui-monospace, monospace',
          'text-valign': 'center',
          'text-halign': 'center',
          'text-outline-color': '#0f1115',
          'text-outline-width': 2,
          'border-width': 1,
          'border-color': 'rgba(255,255,255,0.2)',
          'width': 'label',
          'height': 24,
          'padding': '8px',
          'shape': 'round-rectangle',
        },
      },
      {
        selector: 'node.expanded',
        style: {
          'border-color': '#ffffff',
          'border-width': 2,
        },
      },
      {
        selector: 'node.seed',
        style: {
          'border-color': '#58a6ff',
          'border-width': 3,
        },
      },
      {
        selector: 'node:selected',
        style: {
          'border-color': '#ffd166',
          'border-width': 3,
        },
      },
      {
        selector: 'node.unresolved',
        style: {
          'background-color': '#2b2f3a',
          'border-color': 'rgba(255,255,255,0.3)',
          'border-style': 'dashed',
          'color': '#8b949e',
        },
      },
      {
        selector: 'edge',
        style: {
          'curve-style': 'bezier',
          'target-arrow-shape': 'triangle',
          'target-arrow-color': (ele) => edgeColor(ele),
          'line-color': (ele) => edgeColor(ele),
          'line-style': (ele) => EDGE_KIND_STYLE[ele.data('kind')]?.lineStyle || 'solid',
          'width': (ele) => EDGE_KIND_STYLE[ele.data('kind')]?.width || 1.5,
          'opacity': (ele) => EDGE_KIND_STYLE[ele.data('kind')]?.opacity || 0.7,
          'arrow-scale': 1.0,
        },
      },
    ],
  });

  state.cy.on('tap', 'node', (evt) => toggleNode(evt.target));
  state.cy.on('select', 'node', (evt) => showDetail(evt.target.data('id')));
}

function edgeColor(ele) {
  // Tint edge by the target module's category so you can see at a glance
  // what kind of dependency is being pulled in.
  const targetCat = ele.target().data('category') || 'Other';
  return CATEGORY_COLORS[targetCat];
}

function wireControls() {
  document.getElementById('seedBtn').addEventListener('click', () => {
    const name = document.getElementById('seedInput').value.trim();
    if (name) setSeed(name);
  });
  document.getElementById('seedInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const name = e.target.value.trim();
      if (name) setSeed(name);
    }
  });
  document.getElementById('resetBtn').addEventListener('click', () => {
    const seed = state.cy.nodes('.seed').first();
    if (seed.length) setSeed(seed.data('id'));
  });
  document.getElementById('relayoutBtn').addEventListener('click', relayout);
}

function makeNodeData(name) {
  const rec = state.modules[name];
  if (rec) {
    return {
      id: name,
      label: name,
      category: rec.category,
      resolved: true,
    };
  }
  return {
    id: name,
    label: name,
    category: 'Other',
    resolved: false,
  };
}

function addNode(name) {
  const existing = state.cy.getElementById(name);
  if (existing.length) return existing;
  const node = state.cy.add({ group: 'nodes', data: makeNodeData(name) });
  if (!state.modules[name]) node.addClass('unresolved');
  return node;
}

function setSeed(name) {
  state.cy.elements().remove();
  state.expanded.clear();
  const node = addNode(name);
  node.addClass('seed');
  relayout();
  state.cy.animate({ fit: { eles: node, padding: 200 } }, { duration: 200 });
  showDetail(name);
}

// Expand: materialize direct dependencies of the clicked node and wire
// up edges. Collapse: remove nodes that were only reachable through
// this one (BFS from all other "live" roots).
function toggleNode(node) {
  const name = node.data('id');
  if (state.expanded.has(name)) {
    collapseNode(name);
  } else {
    expandNode(name);
  }
}

function expandNode(name) {
  const rec = state.modules[name];
  if (!rec) return;
  const cy = state.cy;
  cy.batch(() => {
    const allKinds = ['publicDeps', 'privateDeps', 'publicIncludes', 'privateIncludes', 'dynamicDeps'];
    for (const kind of allKinds) {
      for (const dep of rec[kind] || []) {
        addNode(dep);
        const eid = `${name}->${dep}:${kind}`;
        if (!cy.getElementById(eid).length) {
          cy.add({
            group: 'edges',
            data: { id: eid, source: name, target: dep, kind },
          });
        }
      }
    }
  });
  state.expanded.add(name);
  cy.getElementById(name).addClass('expanded');
  relayout();
}

function collapseNode(name) {
  // Strategy: remove every node that becomes unreachable from any
  // currently-expanded-or-seed node after we "forget" this node's
  // expansion. Do it with a reachability sweep rather than tracking
  // which edges each expand operation created — that way overlapping
  // expansions don't leave dangling nodes.
  state.expanded.delete(name);
  const cy = state.cy;
  cy.getElementById(name).removeClass('expanded');

  const roots = new Set();
  cy.nodes('.seed').forEach((n) => roots.add(n.data('id')));
  for (const n of state.expanded) roots.add(n);

  const keep = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    const curName = queue.shift();
    if (!state.expanded.has(curName) && !cy.getElementById(curName).hasClass('seed')) continue;
    const rec = state.modules[curName];
    if (!rec) continue;
    const kinds = ['publicDeps', 'privateDeps', 'publicIncludes', 'privateIncludes', 'dynamicDeps'];
    for (const kind of kinds) {
      for (const dep of rec[kind] || []) {
        if (!keep.has(dep)) {
          keep.add(dep);
          queue.push(dep);
        }
      }
    }
  }

  cy.batch(() => {
    cy.nodes().forEach((n) => {
      if (!keep.has(n.data('id'))) n.remove();
    });
  });
  relayout();
}

function relayout() {
  if (!state.cy || state.cy.nodes().length === 0) return;
  state.cy.layout({
    name: 'dagre',
    rankDir: 'LR',
    nodeSep: 22,
    rankSep: 60,
    edgeSep: 10,
    animate: true,
    animationDuration: 250,
  }).run();
}

function showDetail(name) {
  const body = document.getElementById('detailBody');
  const rec = state.modules[name];
  if (!rec) {
    body.innerHTML = `
      <div class="kv">
        <dt>name</dt><dd>${escapeHtml(name)}</dd>
        <dt>status</dt><dd>external / unresolved (not a Build.cs target)</dd>
      </div>
    `;
    return;
  }
  const list = (label, arr) => arr.length
    ? `<details class="dep-list" open><summary>${label} (${arr.length})</summary><ul>${arr.map(n => `<li data-mod="${escapeHtml(n)}">${escapeHtml(n)}</li>`).join('')}</ul></details>`
    : '';
  body.innerHTML = `
    <div class="kv">
      <dt>name</dt><dd>${escapeHtml(rec.name)}</dd>
      <dt>category</dt><dd>${escapeHtml(rec.category)}</dd>
      <dt>path</dt><dd><code>${escapeHtml(rec.path)}</code></dd>
    </div>
    ${list('Public deps', rec.publicDeps)}
    ${list('Private deps', rec.privateDeps)}
    ${list('Dynamic deps', rec.dynamicDeps)}
    ${list('Public include-path', rec.publicIncludes)}
    ${list('Private include-path', rec.privateIncludes)}
    ${list('Dependents (reverse)', rec.dependents || [])}
  `;
  body.querySelectorAll('li[data-mod]').forEach((li) => {
    li.style.cursor = 'pointer';
    li.addEventListener('click', () => {
      const mod = li.getAttribute('data-mod');
      const existing = state.cy.getElementById(mod);
      if (existing.length) {
        state.cy.$(':selected').unselect();
        existing.select();
        state.cy.animate({ center: { eles: existing }, zoom: 1.2 }, { duration: 250 });
      } else {
        // Not in the graph yet — add it as a child of the currently-detailed node.
        addNode(mod);
        const srcName = Object.keys(state.modules).find((n) => n === name) || name;
        const eid = `${srcName}->${mod}:manual`;
        if (!state.cy.getElementById(eid).length) {
          state.cy.add({ group: 'edges', data: { id: eid, source: srcName, target: mod, kind: 'publicDeps' } });
        }
        relayout();
      }
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

boot();
