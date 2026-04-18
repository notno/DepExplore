# DepExplore

A lazy-expand dependency graph explorer for the [Unreal Engine](https://www.unrealengine.com/) source tree.

UE5 ships with ~2,300 modules wired together through `*.Build.cs` files. DepExplore parses those files, builds an adjacency map, and lets you explore the graph one click at a time in the browser — start from a seed module (default: `Core`), expand to see its direct dependencies, keep drilling.

![DepExplore — Core expanded one layer](docs/screenshot.png)

## Why

Reading dependency lists in raw `.Build.cs` files loses the graph shape. Dumping all ~2,300 nodes at once produces hairball soup. DepExplore meets in the middle: a precomputed adjacency map on the server, but only the nodes you've clicked are materialized on the canvas. You can trace paths outward from any starting point without drowning in the whole engine.

## Quick start

```bash
# clone this repo INSIDE your Unreal Engine checkout, as a sibling of Engine/
#   <UnrealEngine>/
#     Engine/
#     DepExplore/   ← here
git clone https://github.com/notno/DepExplore.git
cd DepExplore
npm install
npm run dev           # scans *.Build.cs, starts server at :4173
```

Open http://localhost:4173.

Subsequent runs:
```bash
npm start             # just serve; no rescan
npm run build         # just rescan data/modules.json
```

## How it works

### Backend — `build-index.js`

A one-shot scanner. It walks `Engine/Source/**/*.Build.cs` and `Engine/Plugins/**/*.Build.cs`, then for each file extracts:

| Field                       | Edge meaning                     |
| --------------------------- | -------------------------------- |
| `PublicDependencyModuleNames`  | Hard link-time dep, exposed publicly |
| `PrivateDependencyModuleNames` | Hard link-time dep, implementation only |
| `PublicIncludePathModuleNames` | Public include path only (weaker — no link) |
| `PrivateIncludePathModuleNames`| Private include path only |
| `DynamicallyLoadedModuleNames` | Loaded at runtime (plugins, editor-only) |

The parser collects every quoted string inside each call, so cross-platform conditionals (`if (Target.Platform == ...)`) collapse into "possibly depends on" — good for an overview, not good for reasoning about a specific cook target.

Output: `data/modules.json` — ~1.4 MB for the full engine + plugins. Reverse edges (`dependents`) are precomputed.

### Frontend — `public/app.js`

[Cytoscape.js](https://js.cytoscape.org/) + [dagre](https://github.com/dagrejs/dagre) for a left-to-right layered layout. The `modules.json` payload is loaded once into memory, but nodes/edges are only added to the canvas as the user expands them.

Interactions:
- **Click a collapsed node** → materialize all of its direct dependencies (all five edge kinds), re-run dagre.
- **Click an expanded node** → collapse. Uses a reachability sweep from all remaining roots (seed + other expanded nodes) so overlapping expansions don't leave orphans.
- **Seed picker** → reset graph to a single node of your choice.
- **Detail panel** → click any dependency name to jump to it (or add it to the graph if it's not already there).

Edge styling encodes dep kind:

| Style  | Kind |
| ------ | ---- |
| solid, thick  | Public dep |
| dashed, thick | Private dep |
| dotted, thick | Dynamic load |
| solid, thin   | Public include-path only |
| dashed, thin  | Private include-path only |

Edge color = target module's category (Runtime / Editor / Developer / Plugin / ThirdParty / Programs / Other).

## Layout

```
DepExplore/
├── build-index.js     # .Build.cs scanner → data/modules.json
├── server.js          # Express static host + /api/modules
├── data/              # generated (gitignored)
├── public/
│   ├── index.html
│   ├── app.js         # Cytoscape lazy-expand logic
│   └── style.css
├── package.json
└── README.md
```

## Planned

Currently only the **Modules** tab is implemented. Two more sit stubbed in the UI:

- **UClasses** — `UCLASS` inheritance tree, parsed from `.h` files.
- **Includes** — `#include` graph, per header.

Both will likely use on-demand scanning rather than a precomputed dump (the raw graphs are much larger than the module graph).

Other rough edges:
- 5 `.Build.cs` files with duplicate module names — last-one-wins.
- 90 dependency names reference modules outside the scanned roots (third-party externals, restricted platforms not in this tree) — rendered as dashed-outline "external" nodes.
- Collapse is a full reachability sweep; fine up to hundreds of visible nodes.

## License

MIT.
