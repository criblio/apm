import { Button } from '@capra/core';
import type { Instance } from '../../api/placement';
import { formatDurationUs } from '../../utils/spans';
import { processLabel, type Entity, type Selection, type World } from './model';
import s from './SpatialMap.module.css';

const duration = (row: Instance) => (row.p95 === undefined ? '—' : formatDurationUs(row.p95 * 1000));
const clusterLabel = (k: NonNullable<Instance['kube']>) =>
  k.cluster || (k.clusterId ? 'Cluster ' + k.clusterId.slice(0, 8) : 'Cluster unknown');

function scopeName(row: Instance) {
  const k = row.kube;
  if (!k) return 'Hosts and instances';
  const owner = k.owners[0];
  return [
    row.env,
    clusterLabel(k),
    k.namespace || 'Namespace unknown',
    owner ? owner.kind + ' ' + owner.name : 'Workload unknown',
  ]
    .filter(Boolean)
    .join(' / ');
}

export function RuntimeScope({
  entity,
  active,
  go,
}: {
  entity: Entity;
  active: Instance;
  go: (next: Selection) => void;
}) {
  const scopes = new Map<string, Instance>();
  for (const row of entity.instances) {
    const key = row.kube?.workloadKey ?? 'native';
    if (!scopes.has(key)) scopes.set(key, row);
  }
  if (scopes.size < 2) return null;
  return (
    <select
      aria-label="Runtime scope"
      className={s.scope}
      value={active.kube?.workloadKey ?? 'native'}
      onChange={(e) => go({ id: entity.id, key: scopes.get(e.target.value)!.key, mode: 'placement' })}
    >
      {[...scopes].map(([key, row]) => (
        <option value={key} key={key}>
          {scopeName(row)}
        </option>
      ))}
    </select>
  );
}

export function Gauges({ row }: { row: Instance }) {
  const host = row.kube ? 'Node' : 'Host';
  const gauges = [
    [host + ' CPU', row.hostCPU],
    [host + ' memory', row.memory],
    ['Process CPU', row.cpu],
  ] as const;
  if (row.kube && gauges.every(([, n]) => n === undefined)) return <p>No matching utilization samples.</p>;
  return (
    <dl className={s.gauges}>
      {gauges.map(([name, n]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{n === undefined ? 'No sample' : n + '%'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function KubernetesPanel({
  placement,
  view,
  go,
}: {
  placement: World['placement'];
  view: Selection;
  go: (next: Selection) => void;
}) {
  const { active, scope, members, siblings, byNode } = placement;
  if (!active?.kube) return null;
  const k = active.kube,
    pod = view.mode === 'pod';
  const jump = (r: Instance, mode: Selection['mode']) => go({ id: r.id, key: r.key, mode, byNode });
  return (
    <>
      <h3>Kubernetes</h3>
      <dl className={s.lineage}>
        {active.env && (
          <div>
            <dt>Environment</dt>
            <dd>{active.env}</dd>
          </div>
        )}
        <div>
          <dt>Cluster</dt>
          <dd title={k.clusterId}>{k.cluster || k.clusterId.slice(0, 8) || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Namespace</dt>
          <dd>{k.namespace || 'Unknown'}</dd>
        </div>
        {k.owners.map((c) => (
          <div key={c.kind}>
            <dt>{c.kind}</dt>
            <dd title={c.uid}>{c.name}</dd>
          </div>
        ))}
        {k.pod && (
          <div>
            <dt>Pod</dt>
            <dd>{k.pod}</dd>
          </div>
        )}
        {k.node && (
          <div>
            <dt>Node</dt>
            <dd>{k.node}</dd>
          </div>
        )}
      </dl>
      {k.pod && (
        <Button size="sm" block variant="secondary" onClick={() => jump(active, pod ? 'placement' : 'pod')}>
          {pod ? 'Compare pods' : 'Inside pod'}
        </Button>
      )}
      <h3>
        {pod ? 'Container and process data' : k.pod ? 'Observed pods' : 'Instances'}{' '}
        <span>{pod ? 'Entry span p95' : scope.length}</span>
      </h3>
      {!pod && siblings.length < scope.length && (
        <p>
          The scene shows {siblings.length} of {scope.length}. Select a row to refocus.
        </p>
      )}
      {pod && members.length > 12 && <p>The scene shows 12 of {members.length} observations.</p>}
      <div className={s.list}>
        {(pod ? members : scope).map((r) => {
          const count = placement.podSizes?.get(r.kube?.podKey || r.key) ?? 1;
          return (
            <button
              type="button"
              key={r.key}
              aria-pressed={r === active}
              onClick={() => jump(r, pod ? 'pod' : 'placement')}
            >
              <span>
                {pod ? processLabel(r) : r.kube?.pod || r.label}
                <small>
                  {pod
                    ? r.instance !== r.kube?.container && r.kube?.container
                      ? r.instance
                      : ''
                    : r.kube?.node}
                </small>
              </span>
              <b>{!pod && count > 1 ? count + ' instances' : duration(r)}</b>
            </button>
          );
        })}
      </div>
      <p>
        {processLabel(active)} · {active.requests.toLocaleString()} requests ·{' '}
        {active.errors.toLocaleString()} errors
      </p>
      <Gauges row={active} />
    </>
  );
}
