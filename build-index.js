#!/usr/bin/env node
// Scans all *.Build.cs files under the Unreal Engine tree and emits
// data/modules.json — a precomputed adjacency map of module dependencies.
//
// The goal is to support the "Modules" tab of DepExplore. Other tabs
// (UClass inheritance, #include graph) will have their own scanners.

const fs = require('fs');
const path = require('path');
const fg = require('fast-glob');

const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(__dirname, 'data', 'modules.json');

// Each list kind has semantic meaning — we keep them separate so the UI
// can style edges differently (hard link deps vs include-path-only vs
// dynamically loaded plugins).
const DEP_KINDS = {
  PublicDependencyModuleNames: 'publicDeps',
  PrivateDependencyModuleNames: 'privateDeps',
  PublicIncludePathModuleNames: 'publicIncludes',
  PrivateIncludePathModuleNames: 'privateIncludes',
  DynamicallyLoadedModuleNames: 'dynamicDeps',
};

function categorize(relPath) {
  const p = relPath.replace(/\\/g, '/');
  if (p.startsWith('Engine/Source/Runtime/')) return 'Runtime';
  if (p.startsWith('Engine/Source/Editor/')) return 'Editor';
  if (p.startsWith('Engine/Source/Developer/')) return 'Developer';
  if (p.startsWith('Engine/Source/ThirdParty/')) return 'ThirdParty';
  if (p.startsWith('Engine/Source/Programs/')) return 'Programs';
  if (p.startsWith('Engine/Plugins/')) return 'Plugin';
  if (p.startsWith('Engine/Restricted/')) return 'Restricted';
  return 'Other';
}

// Extract all quoted module names from the argument body of a single
// `.Add(...)` or `.AddRange(new string[] { ... })` call. We ignore the
// surrounding C# control flow (platform `if` blocks, ternaries, etc.)
// and just collect every string literal — this gives us "possibly
// depends on" rather than "depends on for this specific target," which
// is what we want for a cross-platform overview.
function extractNames(argText) {
  const out = [];
  const re = /"([A-Za-z_][\w]*)"/g;
  let m;
  while ((m = re.exec(argText)) !== null) out.push(m[1]);
  return out;
}

// Matches `XxxModuleNames . (Add|AddRange) ( ... )` including multi-line
// AddRange blocks. The argument body is captured non-greedily up to the
// balancing close-paren. `.Build.cs` files don't nest parens inside
// these calls in practice, so greedy-to-first-close is safe.
function findDepCalls(src, kindName) {
  const re = new RegExp(
    String.raw`\b${kindName}\s*\.\s*(?:Add|AddRange|AddRangeIfValidSDK)\s*\(([\s\S]*?)\)\s*;`,
    'g'
  );
  const hits = [];
  let m;
  while ((m = re.exec(src)) !== null) hits.push(m[1]);
  return hits;
}

function parseBuildCs(filePath, relPath) {
  const name = path.basename(filePath).replace(/\.Build\.cs$/, '');
  const src = fs.readFileSync(filePath, 'utf8');

  const record = {
    name,
    path: relPath.replace(/\\/g, '/'),
    category: categorize(relPath),
    publicDeps: [],
    privateDeps: [],
    publicIncludes: [],
    privateIncludes: [],
    dynamicDeps: [],
  };

  for (const [kindName, fieldName] of Object.entries(DEP_KINDS)) {
    const calls = findDepCalls(src, kindName);
    const bag = new Set();
    for (const body of calls) {
      for (const n of extractNames(body)) bag.add(n);
    }
    record[fieldName] = [...bag].sort();
  }

  return record;
}

async function main() {
  const t0 = Date.now();
  process.stdout.write('Scanning .Build.cs files... ');

  const patterns = [
    'Engine/Source/**/*.Build.cs',
    'Engine/Plugins/**/*.Build.cs',
    'Engine/Restricted/**/*.Build.cs',
  ];
  const files = await fg(patterns, {
    cwd: REPO_ROOT,
    absolute: false,
    dot: false,
    onlyFiles: true,
  });
  process.stdout.write(`found ${files.length}\n`);

  const modules = {};
  const duplicates = [];
  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel);
    try {
      const rec = parseBuildCs(abs, rel);
      if (modules[rec.name]) duplicates.push(rec.name);
      modules[rec.name] = rec;
    } catch (err) {
      console.warn(`skip ${rel}: ${err.message}`);
    }
  }

  // Compute reverse edges (who depends on me) — small up front cost,
  // saves the client doing it every render.
  const reverseDeps = {};
  for (const [name, rec] of Object.entries(modules)) {
    const allDeps = new Set([
      ...rec.publicDeps,
      ...rec.privateDeps,
      ...rec.publicIncludes,
      ...rec.privateIncludes,
      ...rec.dynamicDeps,
    ]);
    for (const dep of allDeps) {
      (reverseDeps[dep] ||= []).push(name);
    }
  }
  for (const [name, rec] of Object.entries(modules)) {
    rec.dependents = (reverseDeps[name] || []).sort();
  }

  const unresolved = new Set();
  for (const rec of Object.values(modules)) {
    for (const dep of [
      ...rec.publicDeps,
      ...rec.privateDeps,
      ...rec.publicIncludes,
      ...rec.privateIncludes,
      ...rec.dynamicDeps,
    ]) {
      if (!modules[dep]) unresolved.add(dep);
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    sourceRoot: path.basename(REPO_ROOT),
    moduleCount: Object.keys(modules).length,
    unresolvedCount: unresolved.size,
    modules,
  };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out));
  const sizeKb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `Wrote ${OUT_FILE} — ${out.moduleCount} modules, ` +
    `${unresolved.size} unresolved names, ${sizeKb} KB, ${dt}s`
  );
  if (duplicates.length) {
    console.log(`  (${duplicates.length} duplicate names — last one wins)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
