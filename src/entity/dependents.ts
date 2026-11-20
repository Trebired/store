import type { EntityRegistry } from "#y31thwq3bdf0";
import { resolveEntityName } from "./registry.js";

function buildCacheDependents(registry: EntityRegistry): Map<string, string[]> {
  const dependents = new Map<string, string[]>();
  for (const [name, definition] of Object.entries(registry)) {
    for (const dependency of definition.cacheDependsOn || []) {
      const resolved = resolveEntityName(registry, dependency);
      if (!resolved) {
        throw new Error(`Store entity "${name}" lists unknown cacheDependsOn entity "${dependency}".`);
      }
      const list = dependents.get(resolved) || [];
      if (!list.includes(name)) list.push(name);
      dependents.set(resolved, list);
    }
  }
  return dependents;
}

function cacheInvalidationTargets(entity: string, dependents: Map<string, string[]>): string[] {
  const seen = new Set<string>([entity]);
  const queue = [entity];
  while (queue.length) {
    const next = queue.shift() as string;
    for (const dependent of dependents.get(next) || []) {
      if (seen.has(dependent)) continue;
      seen.add(dependent);
      queue.push(dependent);
    }
  }
  return [...seen];
}

export { buildCacheDependents, cacheInvalidationTargets };
