import { useViewScope, viewService } from '../../hooks/useViewScope';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, IconButton, TextField, ToggleButtonGroup } from '@capra/core';
import { ArrowLeft, Copilot, HomeOutlined, Minus, Pause, Play, Plus } from '@capra/icons';
import type { DependencyEdge, ServiceBucket, ServiceSummary } from '../../api/types';
import { loadPlacement, type Inventory } from '../../api/placement';
import { formatDurationUs } from '../../utils/spans';
import { buildNodeSeed } from '../../utils/nodeSeed';
import { HEALTH } from '../../utils/health';
import ServiceTrends from '../ServiceTrends';
import InvestigateButton from '../InvestigateButton';
import { mount, type Preview } from './camera';
import { pathError } from './paths';
import { RuntimeScope, KubernetesPanel, Gauges } from './RuntimePanel';
import { guideMap, suggestions, suggestMap, type Suggestion } from './guide';
import {
  inside,
  catalog,
  layout,
  placement,
  progress,
  type Entity,
  type Selection,
  type World,
} from './model';
import s from './SpatialMap.module.css';

interface Props {
  edges: DependencyEdge[];
  services: Map<string, ServiceSummary>;
  previous: Map<string, ServiceSummary>;
  buckets: Map<string, ServiceBucket[]>;
  range: string;
  onLoss: () => void;
}

const ms = (v?: number) => (v === undefined ? '—' : formatDurationUs(v * 1000));
type Navigate = (selection: Selection) => void;

function EntityStatus({ entity }: { entity: Entity }) {
  return (
    <span className={s.health} data-health={entity.peer ? 'peer' : entity.bucket}>
      <i style={{ background: entity.peer ? 'var(--map-peer)' : HEALTH[entity.bucket].color }} />
      {entity.status}
    </span>
  );
}

function Inspector({
  entity: e,
  world,
  view,
  go,
  edges,
  range,
  buckets,
  inventory,
  retry,
}: Pick<Props, 'edges' | 'range' | 'buckets'> & {
  entity: Entity;
  world: World;
  view: Selection;
  go: Navigate;
  inventory?: Inventory;
  retry: () => void;
}) {
  const scope=useViewScope();
  const summary = e.summary;
  const { active, members, siblings, groups } = world.placement;
  const detail = progress(view) > 0;
  const connections = edges.filter(
    (edge) => edge.parent !== edge.child && (edge.parent === e.id || edge.child === e.id),
  );
  return (
    <aside className={s.inspector} aria-label="Selected map entity">
      <div className={s.heading}>
        <span>{e.peer ? 'Database peer' : 'Service'}</span>
        <EntityStatus entity={e} />
      </div>
      <h2>{e.id}</h2>
      {summary && (
        <>
          <ServiceTrends summary={summary} buckets={buckets.get(e.id) ?? []} compact />
          {e.previous && (
            <p>
              Prior window · {e.previous.p95Us > 0 ? formatDurationUs(e.previous.p95Us) : '—'} p95 ·{' '}
              {e.previous.requests > 0 ? (e.previous.errorRate * 100).toFixed(2) + '%' : '—'} errors
            </p>
          )}
        </>
      )}
      {!e.peer ? (
        <div className={s.actions}>
          <Link to={scope?viewService(scope,e.id,range):'/service/' + encodeURIComponent(e.id) + '?range=' + encodeURIComponent(range)}>
            View service
          </Link>
          {!scope && <InvestigateButton seed={buildNodeSeed(e.id, summary, e.previous, null, range)} />}
        </div>
      ) : (
        <p>These timings come from clients. Server placement is unknown.</p>
      )}
      {detail && active && (
        <section>
          <RuntimeScope entity={e} active={active} go={go} />
          {active.kube ? (
            <KubernetesPanel placement={world.placement} view={view} go={go} />
          ) : (
            <>
              <h3>
                Instances <span>Entry span p95</span>
              </h3>
              {siblings.length < world.placement.scope.length && (
                <p>
                  Showing {siblings.length} of {world.placement.scope.length}. Select another instance to
                  bring it into view.
                </p>
              )}
              {inventory?.missing.has(e.id) && <p>Some requests have no instance identity.</p>}
              <div className={s.list}>
                {world.placement.scope.map((r) => (
                  <button
                    type="button"
                    key={r.key}
                    aria-pressed={active === r}
                    onClick={() => go({ id: e.id, key: r.key, mode: 'placement' })}
                  >
                    <span>{r.label}</span>
                    <b>{ms(r.p95)}</b>
                  </button>
                ))}
              </div>
              {(active.namespace || active.env) && (
                <p>{[active.env, active.namespace].filter(Boolean).join(' · ')}</p>
              )}
              <p>
                {active.requests.toLocaleString()} requests · {active.errors.toLocaleString()} errors
              </p>
              <h3>{active.host || 'Host unknown'}</h3>
              {!active.hostKey ? (
                <p>No stable host identity. Shared placement is unavailable.</p>
              ) : (
                <>
                  <Gauges row={active} />
                  <Button
                    size="sm"
                    variant="secondary"
                    block
                    onClick={() =>
                      go({ id: e.id, key: active.key, mode: view.mode === 'host' ? 'placement' : 'host' })
                    }
                  >
                    {view.mode === 'host' ? 'Compare instances' : 'Inside host'}
                  </Button>
                  <h3>
                    Also on this host <span>{members.length - 1}</span>
                  </h3>
                  {members.length > groups[0].visible.length && (
                    <p>
                      The scene shows {groups[0].visible.length} of {members.length} instances.
                    </p>
                  )}
                  {members.length === 1 && <p>No other instances observed at the same time.</p>}
                  <div className={s.list}>
                    {members
                      .filter((r) => r !== active)
                      .map((r) => (
                        <button
                          key={r.key}
                          type="button"
                          onClick={() => go({ id: r.id, key: r.key, mode: 'host' })}
                        >
                          <span>
                            {r.id}
                            <small>{r.label}</small>
                          </span>
                          <b>{ms(r.p95)}</b>
                        </button>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
          {inventory?.metricError && (
            <p role="alert">
              {inventory.metricError}{' '}
              <button className={s.link} onClick={retry}>
                Retry
              </button>
            </p>
          )}
        </section>
      )}
      <section>
        <h3>
          Dependencies <span>{connections.length}</span>
        </h3>
        {!connections.length && <p>No connected services in this window.</p>}
        <div className={s.list}>
          {connections.map((edge, i) => {
            const upstream = edge.child === e.id;
            const id = upstream ? edge.parent : edge.child;
            const error = pathError(edge);
            return (
              <button type="button" key={i} onClick={() => go({ id, mode: 'services' })}>
                <span>
                  {error && <i className={s.errorMark} style={{ background: error.color }} />}
                  {upstream ? 'From' : 'To'} {id}
                  <small>
                    {edge.kind ?? 'rpc'}
                    {edge.topic && ' · ' + edge.topic} · {edge.callCount.toLocaleString()} calls ·{' '}
                    {edge.errorCount.toLocaleString()} errors
                    {error &&
                      ' (' +
                        (edge.errorCount / edge.callCount).toLocaleString(undefined, {
                          style: 'percent',
                          maximumSignificantDigits: 3,
                        }) +
                        ')'}
                  </small>
                </span>
                <b>{edge.p95DurUs > 0 ? formatDurationUs(edge.p95DurUs) : '—'} p95</b>
              </button>
            );
          })}
        </div>
      </section>
    </aside>
  );
}

function Viewport({
  buckets,
  world,
  view,
  go,
  onLoss,
}: {
  buckets: Props['buckets'];
  world: World;
  view: Selection;
  go: Navigate;
  onLoss: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    pins = useRef<HTMLDivElement>(null);
  const engine = useRef<ReturnType<typeof mount> | null>(null);
  const select = useRef(go);
  const [playing, setPlaying] = useState(false);
  const [flowing, setFlowing] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const visibleLinks =
    view.mode === 'callers'
      ? world.links.filter((e) => world.route.has(e.parent) && world.route.has(e.child))
      : world.links;
  const paths = progress(view) === 0 && visibleLinks.some((e) => e.callCount > 0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const hovered = preview && world.data.find((e) => e.id === preview.id);
  useEffect(() => {
    select.current = go;
  }, [go]);
  useEffect(() => {
    try {
      const api = mount(canvas.current!, pins.current!, (next) => select.current(next), onLoss, setPreview);
      engine.current = api;
      return () => {
        api.destroy();
        engine.current = null;
      };
    } catch {
      onLoss();
    }
  }, [onLoss]);
  useEffect(() => {
    engine.current?.show(world, view);
  }, [world, view]);
  useEffect(() => {
    engine.current?.play(playing);
  }, [playing, onLoss]);
  useEffect(() => {
    engine.current?.setFlow(flowing);
  }, [flowing, onLoss]);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => {
      if (media.matches) {
        setFlowing(false);
        setPlaying(false);
      }
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const host = view.mode === 'host';
  const [labels, setLabels] = useState(false);
  useEffect(() => {
    engine.current?.setAllLabels(labels);
  }, [labels]);
  const active = world.placement.active;
  return (
    <div className={s.viewport}>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="3D service map. Use arrow keys to orbit, plus or minus to zoom, and Home to reset."
      />
      <div className={s.pins} ref={pins} />
      {preview && hovered && (
        <div
          className={s.preview}
          role="tooltip"
          id="map-service-preview"
          style={{
            [preview.x < 0.5 ? 'left' : 'right']:
              'clamp(8px, calc(' + Math.min(preview.x, 1 - preview.x) * 100 + '% + 24px), 100% - 288px)',
            top: preview.y * 100 + '%',
            transform: 'translateY(-' + preview.y * 100 + '%)',
          }}
        >
          <strong>{hovered.id}</strong>
          <EntityStatus entity={hovered} />
          {hovered.summary && (
            <ServiceTrends summary={hovered.summary} buckets={buckets.get(hovered.id) ?? []} compact />
          )}
        </div>
      )}
      <div className={s.controls}>
        {view.mode === 'services' && world.data.length > 10 && (
          <Button size="sm" variant="secondary" onClick={() => setLabels(!labels)}>
            {labels ? 'Focus labels' : 'All labels'}
          </Button>
        )}
        {paths && (
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={flowing ? Pause : Play}
            aria-label={flowing ? 'Pause traffic' : 'Play traffic'}
            onClick={() => setFlowing(!flowing)}
          >
            Traffic
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={playing ? Pause : Play}
          aria-label={playing ? 'Pause orbit' : 'Play orbit'}
          onClick={() => setPlaying(!playing)}
        >
          Orbit
        </Button>
        <IconButton
          size="sm"
          icon={Minus}
          aria-label="Zoom out"
          onClick={() => engine.current?.zoom(1 / 1.2)}
        />
        <IconButton size="sm" icon={Plus} aria-label="Zoom in" onClick={() => engine.current?.zoom(1.2)} />
        <IconButton
          size="sm"
          icon={HomeOutlined}
          aria-label="Reset camera"
          onClick={() => engine.current?.reset()}
        />
      </div>
      <div className={s.hint}>
        {paths ? (
          <div className={s.pathKey} role="group" aria-label="Dependency paths">
            <span>
              <svg aria-hidden="true" viewBox="0 0 28 12">
                <path d="M1 6H27" />
                <circle cx="18" cy="6" r="3" fill="currentColor" />
              </svg>
              Faster dots · more calls
            </span>
            <span>
              <svg aria-hidden="true" viewBox="0 0 28 12">
                <path d="M1 6Q4 -3 7 6T14 6T21 6T27 6" />
              </svg>
              Bigger waves · higher p95
            </span>
            <span>
              Errors
              <i style={{ background: HEALTH.watch.color }} /> &gt;0%
              <i style={{ background: HEALTH.warn.color }} /> ≥1%
              <i style={{ background: HEALTH.critical.color }} /> ≥5%
            </span>
            {visibleLinks.some((e) => e.kind === 'messaging') && <span>┄ Messaging</span>}
          </div>
        ) : view.mode === 'pod' ? (
          active?.kube?.pod
        ) : host ? (
          active?.host
        ) : view.mode === 'placement' ? (
          active?.kube ? (
            active.kube.pod ? (
              'Observed placement · Select a pod to inspect it'
            ) : (
              'Pod identity unavailable · Showing observed instances'
            )
          ) : (
            'Instance p95 · Host CPU when available'
          )
        ) : view.mode === 'callers' ? (
          'Upstream of ' + view.id
        ) : (
          'Drag to orbit · Calls run left to right · Dashed lines show messaging'
        )}
      </div>
    </div>
  );
}

function MapSuggestions({
  world,
  view,
  go,
  undo,
  paused,
}: {
  world: World;
  view: Selection;
  go: Navigate;
  undo?: () => void;
  paused: boolean;
}) {
  const [enabled, setEnabled] = useState(false);
  const [result, setResult] = useState<{ at: Selection; ideas?: Suggestion[]; failed?: boolean }>();
  const { id, mode, key, byNode } = view;
  // A zoom, orbit or slider tick within a stage conveys no new evidence.
  const at = useMemo(() => ({ id, mode, key, byNode, world }), [id, mode, key, byNode, world]);
  useEffect(() => {
    if (!enabled || paused) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void suggestMap(world, at, controller.signal)
        .then((ideas) => {
          if (!controller.signal.aborted) setResult({ at, ideas });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ at, failed: true });
        });
    }, 750);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [world, at, enabled, paused]);
  const current = enabled && result?.at === at ? result : undefined;
  const ai = current?.ideas?.length ? current.ideas : null;
  const ideas = ai ?? suggestions(world, view);
  return (
    <>
      <div className={s.shortcuts}>
        <strong>
          <Copilot />
          Map guide
        </strong>
        <div className={s.ideas}>
          {ideas.map(({ label, target }, i) => (
            <button type="button" key={i} title={label} onClick={() => go(target)}>
              {label}
            </button>
          ))}
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setResult(undefined);
            setEnabled(!enabled);
          }}
        >
          {enabled ? 'Stop AI suggestions' : 'Enable AI suggestions'}
        </Button>
        <IconButton size="sm" icon={ArrowLeft} aria-label="Undo navigation" disabled={!undo} onClick={undo} />
      </div>
      {enabled && (
        <p role="status">
          {ai
            ? 'Suggested by Copilot'
            : current?.failed
              ? 'Copilot unavailable. Showing map data.'
              : paused
                ? 'Suggestions paused.'
                : current
                  ? 'No new Copilot suggestions. Showing map data.'
                  : 'Copilot is reviewing this view…'}
        </p>
      )}
    </>
  );
}

export default function SpatialMap({ edges, services, previous, buckets, range, onLoss }: Props) {
  const [requested, setRequested] = useState<Selection>();
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState('');
  const [asking, setAsking] = useState(false);
  const agent = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<Selection[]>([]);
  const dragging = useRef(false);
  const all = useMemo(
    () => catalog(services, previous, edges, inventory),
    [services, previous, edges, inventory],
  );
  const selected = all.find((n) => n.id === requested?.id) ?? all[0];
  const key = requested?.key;
  const byNode = requested?.byNode;
  const graph = useMemo(() => (selected ? layout(all, edges, selected) : null), [all, edges, selected]);
  const world = useMemo(
    () =>
      selected && graph
        ? { ...graph, placement: placement(inventory?.items ?? [], selected, key, byNode) }
        : null,
    [graph, selected, key, inventory, byNode],
  );
  const active = world?.placement.active;
  const wantsDetail =
    requested?.id === selected?.id &&
    (requested?.mode === 'placement' ||
      requested?.mode === 'host' ||
      requested?.mode === 'pod' ||
      requested?.position !== undefined);
  const scope=useViewScope();
  const needLoad = !scope && wantsDetail && !selected?.peer && !inventory;
  useEffect(() => {
    if (!needLoad) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');
    loadPlacement(range, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setInventory(result);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('Instance search failed. Check Search dataset access, then retry.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [range, needLoad, attempt]);
  function reload() {
    setInventory(undefined);
    retry((a) => a + 1);
  }
  const cancel = useCallback(() => {
    agent.current?.abort();
    setAsking(false);
    setNotice('');
  }, []);
  useEffect(() => {
    cancel();
    return () => agent.current?.abort();
  }, [world, cancel]);
  if (!selected || !world) return null;
  const atOverview: Selection = { id: selected.id, mode: 'services' };
  const view: Selection =
    !requested || requested.id !== selected.id || (wantsDetail && !active)
      ? atOverview
      : (requested.mode === 'host' || requested.mode === 'pod') && inside(active) !== requested.mode
        ? { id: selected.id, mode: 'placement', key }
        : requested;
  const go = (next: Selection) => {
    cancel();
    if (!dragging.current) setHistory((prior) => [...prior.slice(-19), view]);
    dragging.current = next.position !== undefined;
    setRequested(next);
  };
  const position = progress(view);
  const change = (mode: Selection['mode']) => go({ id: selected.id, mode, key: active?.key, byNode });
  const deep = inside(active);
  const kube = active?.kube;

  const limited =
    world.data.length < all.length || world.links.length < edges.filter((e) => e.parent !== e.child).length;
  async function ask() {
    if (!question.trim() || !world) return;
    cancel();
    const controller = new AbortController();
    agent.current = controller;
    setAsking(true);
    try {
      const result = await guideMap(question, world, view, controller.signal);
      if (controller.signal.aborted) return;
      if (result) {
        go(result);
        setQuestion('');
      } else setNotice('No matching map action. Try a visible service name or use the picker.');
    } catch {
      if (!controller.signal.aborted)
        setNotice('Copilot navigation failed. Check Copilot access or use the map controls.');
    } finally {
      if (!controller.signal.aborted) setAsking(false);
    }
  }
  return (
    <div className={s.root}>
      <div className={s.main}>
        <div className={s.bar}>
          <select
            className={s.select}
            aria-label="Find map entity"
            title={selected.id}
            value={selected.id}
            onChange={(e) => go({ id: e.currentTarget.value, mode: 'services' })}
          >
            {[...all]
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id}
                </option>
              ))}
          </select>
          <ToggleButtonGroup
            aria-label="Explore service"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([view.mode === 'host' || view.mode === 'pod' ? 'placement' : view.mode])}
            onSelectionChange={(keys) => {
              const mode = [...keys][0];
              if (mode === 'services' || mode === 'callers' || mode === 'placement') change(mode);
            }}
            items={[
              { key: 'services', text: 'Services' },
              { key: 'callers', text: 'Callers' },
              ...(selected.peer || scope ? [] : [{ key: 'placement', text: 'Placement' }]),
            ]}
          />
          {kube?.node && kube.pod && view.mode === 'placement' && (
            <>
              <span className={s.fill} />
              <ToggleButtonGroup
                aria-label="Group pods by"
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={new Set([byNode ? 'nodes' : 'workload'])}
                onSelectionChange={(keys) =>
                  go({
                    id: selected.id,
                    key: active?.key,
                    mode: 'placement',
                    byNode: [...keys][0] === 'nodes',
                  })
                }
                items={[
                  { key: 'workload', text: 'Workload' },
                  { key: 'nodes', text: 'Nodes' },
                ]}
              />
            </>
          )}
        </div>
        {limited && !wantsDetail && (
          <p className={s.message}>
            Showing {world.data.length} of {all.length} entities and {world.links.length} links. Pick a
            service to refocus.
          </p>
        )}
        {wantsDetail && (
          <div role="status" className={s.message}>
            {loading ? (
              'Loading placement…'
            ) : error ? (
              <>
                {error}{' '}
                <button className={s.link} onClick={reload}>
                  Retry
                </button>
              </>
            ) : !active ? (
              'No identifiable instances in this time range.'
            ) : kube ? (
              [
                kube.cluster || (kube.clusterId ? 'Cluster ' + kube.clusterId.slice(0, 8) : ''),
                kube.namespace,
                ...kube.owners.map((o) => o.kind + ' ' + o.name),
                view.mode === 'pod' ? kube.pod : '',
              ]
                .filter(Boolean)
                .join('  ›  ') || 'Kubernetes placement'
            ) : view.mode === 'host' ? (
              world.placement.members.length + ' instances with overlapping observations'
            ) : (
              'Follow observed instances from service to host.'
            )}
            {inventory?.truncated && ' Inventory limited to 1,000 groups.'}
          </div>
        )}
        <Viewport buckets={buckets} world={world} view={view} go={go} onLoss={onLoss} />
        {active && wantsDetail && (
          <div className={s.travel}>
            <button onClick={() => change('services')}>Services</button>
            <button onClick={() => change('placement')}>{kube ? 'Kubernetes' : 'Placement'}</button>
            {deep !== 'placement' && (
              <button onClick={() => change(deep)}>{kube ? 'Pod details' : 'Inside ' + active.host}</button>
            )}
            <input
              type="range"
              aria-label="Placement depth"
              min={0}
              max={deep !== 'placement' ? 100 : 50}
              value={position}
              onChange={(event) => {
                const pos = Number(event.currentTarget.value);
                go({
                  id: selected.id,
                  key: active.key,
                  mode: pos < 29 ? 'services' : pos < 73 ? 'placement' : deep,
                  byNode,
                  position: pos,
                });
              }}
              onBlur={() => {
                dragging.current = false;
              }}
              onPointerUp={() => {
                dragging.current = false;
              }}
              onKeyUp={() => {
                dragging.current = false;
              }}
              onPointerCancel={() => {
                dragging.current = false;
              }}
            />
          </div>
        )}
        {!scope && <div className={s.guide} role="region" aria-label="Map guide">
          <MapSuggestions
            world={world}
            view={view}
            go={go}
            paused={loading || asking || (!!error && wantsDetail)}
            undo={
              history.length
                ? () => {
                    cancel();
                    setRequested(history.at(-1));
                    setHistory(history.slice(0, -1));
                  }
                : undefined
            }
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void ask();
            }}
          >
            <TextField
              aria-label="Map question"
              placeholder={
                kube && wantsDetail
                  ? 'Which replica should I inspect?'
                  : view.mode === 'callers'
                    ? 'Where did upstream errors increase?'
                    : 'What changed around this service?'
              }
              value={question}
              onChange={setQuestion}
            />
            {asking ? (
              <Button type="button" size="sm" variant="secondary" onClick={cancel}>
                Cancel
              </Button>
            ) : (
              <Button type="submit" size="sm" disabled={!question.trim() || question.length > 500}>
                Ask Copilot
              </Button>
            )}
          </form>
          <p>
            AI suggestions send map service names, links and metrics to Copilot as you navigate. Ask Copilot
            also sends your question.
          </p>
          {notice && <p role="status">{notice}</p>}
        </div>}
      </div>
      {/* Start each new selection at its trends. Keep scroll position during refresh. */}
      <Inspector
        key={selected.id}
        entity={selected}
        world={world}
        view={view}
        go={go}
        range={range}
        edges={edges}
        buckets={buckets}
        inventory={inventory}
        retry={reload}
      />
    </div>
  );
}
