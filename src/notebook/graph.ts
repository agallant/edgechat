/**
 * marimo's rules for a notebook, worked out from what each cell defines and reads:
 * each global name is defined in one cell, a cell runs after the cells whose names it reads, and
 * there are no cycles. Names starting with `_` stay in their cell and never link cells.
 */

export interface CellNames {
  id: string;
  /** Global names the cell defines (assigns, imports, def, class). */
  defs: string[];
  /** Global names the cell reads that it doesn't define itself. */
  refs: string[];
}

export interface Graph {
  /** For each cell, the cells it reads names from. */
  parents: Map<string, Set<string>>;
  /** For each cell, the cells that read its names. */
  children: Map<string, Set<string>>;
  /** Cells that can't run, and why. */
  errors: Map<string, string>;
  /** Every runnable cell, parents before children, in notebook order where there's a choice. */
  order: string[];
}

const isPrivate = (name: string) => name.startsWith('_');

export function buildGraph(cells: CellNames[]): Graph {
  const parents = new Map<string, Set<string>>(cells.map((c) => [c.id, new Set<string>()]));
  const children = new Map<string, Set<string>>(cells.map((c) => [c.id, new Set<string>()]));
  const errors = new Map<string, string>();
  const definedBy = new Map<string, string[]>();
  for (const c of cells) for (const d of c.defs) if (!isPrivate(d)) definedBy.set(d, [...(definedBy.get(d) ?? []), c.id]);

  for (const [name, ids] of definedBy) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      const others = ids.filter((x) => x !== id).length;
      errors.set(id, `\`${name}\` is defined in ${others === 1 ? 'another cell' : `${others} other cells`} too. Each name can be defined in one cell only.`);
    }
  }
  for (const c of cells) {
    for (const r of c.refs) {
      if (isPrivate(r)) continue;
      for (const p of definedBy.get(r) ?? []) {
        if (p === c.id) continue;
        parents.get(c.id)!.add(p);
        children.get(p)!.add(c.id);
      }
    }
  }

  // Kahn's algorithm, taking the earliest cell in the notebook whenever several are ready.
  const index = new Map(cells.map((c, i) => [c.id, i]));
  const waiting = new Map(cells.map((c) => [c.id, parents.get(c.id)!.size]));
  const ready = cells.filter((c) => waiting.get(c.id) === 0).map((c) => c.id);
  const order: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => index.get(a)! - index.get(b)!);
    const id = ready.shift()!;
    order.push(id);
    for (const ch of children.get(id)!) {
      const n = waiting.get(ch)! - 1;
      waiting.set(ch, n);
      if (n === 0) ready.push(ch);
    }
  }
  // What's left is in a cycle, or downstream of one.
  for (const c of cells) {
    if (order.includes(c.id) || errors.has(c.id)) continue;
    errors.set(c.id, inCycle(c.id, parents) ? 'This cell is part of a cycle: cells read names from each other in a loop.' : 'This cell reads names from a cell in a cycle.');
  }
  // A cell with an error, and everything that reads from it, doesn't run.
  const blocked = new Set(errors.keys());
  for (const id of order) if ([...parents.get(id)!].some((p) => blocked.has(p))) blocked.add(id);
  return { parents, children, errors, order: order.filter((id) => !blocked.has(id)) };
}

function inCycle(start: string, parents: Map<string, Set<string>>): boolean {
  const seen = new Set<string>();
  const stack = [...(parents.get(start) ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === start) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(parents.get(id) ?? []));
  }
  return false;
}

/** The cells to run after `changed` change: those cells and everything downstream, in order. */
export function affected(graph: Graph, changed: string[]): string[] {
  const out = new Set<string>();
  const stack = [...changed];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    stack.push(...(graph.children.get(id) ?? []));
  }
  return graph.order.filter((id) => out.has(id));
}

/**
 * The cells whose outputs depend on `names` once those are gone: the cells reading them, the
 * cells reading what those define, and so on. Private names link no cells here either.
 */
export function readersOf(cells: Iterable<CellNames>, names: Iterable<string>, skip?: string): Set<string> {
  const list = [...cells].filter((c) => c.id !== skip);
  const dropped = new Set([...names].filter((n) => !isPrivate(n)));
  const hit = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of list) {
      if (hit.has(c.id) || !c.refs.some((r) => dropped.has(r))) continue;
      hit.add(c.id);
      for (const d of c.defs) if (!isPrivate(d)) dropped.add(d);
      grew = true;
    }
  }
  return hit;
}
