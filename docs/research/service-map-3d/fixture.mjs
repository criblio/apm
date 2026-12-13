// Invented incident, stable art-directed coordinates. No homelab data.
// [service, x, y, p95 ms, previous p95, req/s, errors %, prior errors %]
const blocks = [
  ['gateway', -12, 1.4, 96, 91, 884, 0.17, 0.18],
  ['frontend', -7, -0.6, 158, 144, 721, 0.31, 0.3],
  ['checkout', -0.9, 0.4, 486, 161, 184, 2.7, 0.22],
  ['payment', 5.3, -0.5, 842, 106, 126, 6.4, 0.4],
  ['shipping', 9.3, 1.4, 121, 119, 65, 0.08, 0.09],
  ['currency', -7, 4.5, 47, 43, 320, 0, 0],
  ['accounting', -2.2, 5.4, 73, 80, 78, 0.1, 0.13],
  ['fraud-check', 2.6, 5.8, 141, 123, 75, 0, 0],
  ['email', 6.55, 4.1, 91, 79, 64, 0.35, 0.33],
  ['recommendation', -11.6, -3.2, 67, 66, 97, 0.31, 0.33],
  ['catalog', -6.1, -4.8, 88, 95, 430, 0.06, 0.06],
  ['cart', -1.45, -4.45, 130, 131, 286, 0.12, 0.12],
  ['quote', 9.4, -4.2, 33, 29, 103, 0, 0],
  ['inventory-db', -9, -6.3, 23, 26, 310, 0.04, 0.04],
  ['cart-cache', 2.8, -5.9, 8, 9, 256, 0.07, 0.07],
];

export const entities = blocks.map(([id, x, y, p95, prior, rate, error, baseline], i) => {
  const peer = i >= 13;
  const hot = id === 'payment';
  const rise = hot || id === 'checkout';
  const instances = peer
    ? []
    : Array.from({ length: 3 }, (_, j) => {
        const host = ((i * 5 + j) % 17) + 1;
        const straggler = hot && j === 1;
        // Repeated host ids share the same host measurements.
        const machine = hot ? [4, 7, 9][j] : host;
        return {
          id: id + '-' + (j + 1).toString().padStart(2, '0'),
          runtime: [
            'envoy',
            'node',
            'go',
            'node',
            'rust',
            'node',
            'dotnet',
            'java',
            'python',
            'java',
            'go',
            'dotnet',
            'php',
          ][i],
          pid: 1200 + i * 17 + j * 61,
          host: 'worker-' + String(machine).padStart(2, '0'),
          hostCPU: machine === 7 ? 96 : 31 + ((machine * 13) % 29),
          memory: machine === 7 ? 78 : 40 + ((machine * 11) % 28),
          cpu: straggler ? 93 : 14 + ((i * 3 + j * 19) % 30),
          p95: hot ? [97, 1240, 112][j] : Math.round(p95 * [0.87, 1.09, 0.95][j]),
          error: hot ? [0.2, 18.6, 0.4][j] : error,
        };
      });
  const trend = Array.from({ length: 30 }, (_, n) => {
    const y = [0, 0.04, 0.11, 0.12, 0.38, 0.68, 0.55, 0.75, 0.64, 0.84, 0.88, 0.69, 0.87, 0.85, 0.94, 1][
      n - 14
    ];
    const value = rise ? prior + (p95 - prior) * (y || 0) : p95;
    return Math.round(value * (1 + Math.sin(i + n * 1.9) * 0.085));
  });
  trend[29] = p95;
  return { id, x, y, p95, prior, error, baseline, rate, instances, peer, trend };
});

export const links = [
  ['gateway', 'frontend'],
  ['frontend', 'checkout'],
  ['checkout', 'payment'],
  ['frontend', 'currency'],
  ['checkout', 'currency'],
  ['checkout', 'shipping'],
  ['checkout', 'accounting', 'messaging'],
  ['checkout', 'fraud-check', 'messaging'],
  ['checkout', 'email'],
  ['shipping', 'quote'],
  ['frontend', 'recommendation'],
  ['recommendation', 'catalog'],
  ['frontend', 'catalog'],
  ['checkout', 'cart'],
  ['cart', 'cart-cache', 'database'],
  ['catalog', 'inventory-db', 'database'],
  ['checkout', 'catalog'],
  ['frontend', 'cart'],
].map(([parent, child, kind = 'rpc']) => ({ parent, child, kind }));

export const byId = new Map(entities.map((e) => [e.id, e]));
export const names = [...byId.keys()];

export function defaultInstance(id) {
  const a = byId.get(id).instances;
  return a.reduce((pick, r, index) => (r.p95 > a[pick].p95 ? index : pick), 0);
}

export function callers(id) {
  const reach = new Set([id]);
  for (const next of reach) {
    for (const e of links) if (next === e.child) reach.add(e.parent);
  }
  return reach;
}

// Z separates request stages. This fixture is a DAG. Bound the pass and
// reject cycles rather than presenting an invented call order.
export function stages(nodes, edges) {
  const depth = new Map(nodes.map((n) => [n, 0]));
  for (let i = 0; i < nodes.length; i++) {
    let stable = true;
    for (const { parent, child } of edges) {
      if (depth.get(parent) >= depth.get(child)) {
        depth.set(child, depth.get(parent) + 1);
        stable = false;
      }
    }
    if (stable) return depth;
  }
  throw new Error('Collapse cyclic services before ordering request stages');
}
export const depth = stages(names, links);

export function residents(host) {
  return entities.flatMap(({ id, instances }) =>
    instances.flatMap((item, index) => (item.host === host ? [{ id, index, item }] : [])),
  );
}

export const stops = { services: 0, callers: 0, placement: 50, host: 100 };
export const progress = (view) => view.position ?? stops[view.mode];
export const nearest = (position) => (position < 25 ? 'services' : position < 75 ? 'placement' : 'host');
