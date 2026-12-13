import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, IconButton, TextField, ToggleButtonGroup } from '@capra/core';
import { ArrowLeft, Copilot, HomeOutlined, Minus, Pause, Play, Plus } from '@capra/icons';
import type { DependencyEdge, ServiceBucket, ServiceSummary } from '../../api/types';
import { loadPlacement, type Inventory } from '../../api/placement';
import { formatDurationUs } from '../../utils/spans';
import { buildNodeSeed } from '../../utils/nodeSeed';
import Sparkline from '../Sparkline';
import InvestigateButton from '../InvestigateButton';
import { mount } from './camera';
import { guideMap } from './guide';
import { catalog, layout, placement, progress, type Entity, type Selection, type World } from './model';
import s from './SpatialMap.module.css';

interface Props {
  edges: DependencyEdge[];
  services: Map<string, ServiceSummary>;
  previous: Map<string, ServiceSummary>;
  buckets: Map<string, ServiceBucket[]>;
  range: string;
  onLoss: () => void;
}

const formatPct = (v?: number) => (v === undefined ? 'No sample' : v + '%');
const ms = (v?: number) => (v === undefined ? '—' : formatDurationUs(v * 1000));
type Navigate = (selection: Selection) => void;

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
  const summary = e.summary;
  const { active, members, siblings, groups } = world.placement;
  const detail = progress(view) > 0;
  const trend = (buckets.get(e.id) ?? []).map((b) => ({ t: b.bucketMs, v: b.p95Us }));
  const connections = edges.filter(
    (edge) => edge.parent !== edge.child && (edge.parent === e.id || edge.child === e.id),
  );
  return (
    <aside className={s.inspector} aria-label="Selected map entity">
      <div className={s.heading}>
        <span>{e.peer ? 'Database peer' : 'Service'}</span>
        <span className={s.health} data-health={e.bucket}>
          {e.status}
        </span>
      </div>
      <h2>{e.id}</h2>
      {summary && (
        <>
          <dl className={s.summary}>
            <div>
              <dt>Requests</dt>
              <dd>{summary.requests.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Errors</dt>
              <dd>{(100 * summary.errorRate).toFixed(2)}%</dd>
            </div>
            <div>
              <dt>p95</dt>
              <dd>{formatDurationUs(summary.p95Us)}</dd>
            </div>
          </dl>
          {trend.length > 1 && (
            <div className={s.trend}>
              <Sparkline
                data={trend}
                width={270}
                height={42}
                color="currentColor"
                fill
                ariaLabel="p95 latency over time"
              />
            </div>
          )}
          {e.previous && (
            <p>
              Prior window · {formatDurationUs(e.previous.p95Us)} p95 ·{' '}
              {(e.previous.errorRate * 100).toFixed(2)}% errors
            </p>
          )}
        </>
      )}
      {!e.peer ? (
        <div className={s.actions}>
          <Link to={'/service/' + encodeURIComponent(e.id) + '?range=' + encodeURIComponent(range)}>
            View service
          </Link>
          <InvestigateButton seed={buildNodeSeed(e.id, summary, e.previous, null, range)} />
        </div>
      ) : (
        <p>These timings come from clients. Server placement is unknown.</p>
      )}
      {detail && active && (
        <section>
          <h3>
            Instances <span>Entry span p95</span>
          </h3>
          {siblings.length < e.instances.length && (
            <p>
              Showing {siblings.length} of {e.instances.length}. Select another instance to bring it into
              view.
            </p>
          )}
          {inventory?.missing.has(e.id) && <p>Some requests have no instance identity.</p>}
          <div className={s.list}>
            {e.instances.map((r) => (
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
              <dl className={s.gauges}>
                {[
                  ['Host CPU', active.hostCPU],
                  ['Host memory', active.memory],
                  ['Process CPU', active.cpu],
                ].map(([name, n]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{formatPct(n as number | undefined)}</dd>
                  </div>
                ))}
              </dl>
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
            return (
              <button type="button" key={i} onClick={() => go({ id, mode: 'services' })}>
                <span>
                  {upstream ? 'From' : 'To'} {id}
                  <small>
                    {edge.kind ?? 'rpc'} · {edge.callCount.toLocaleString()} calls ·{' '}
                    {edge.errorCount.toLocaleString()} errors
                  </small>
                </span>
                <b>{formatDurationUs(edge.p95DurUs)} p95</b>
              </button>
            );
          })}
        </div>
      </section>
    </aside>
  );
}

function Viewport({
  world,
  view,
  go,
  onLoss,
}: {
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
  useEffect(() => {
    select.current = go;
  }, [go]);
  useEffect(() => {
    try {
      const api = mount(canvas.current!, pins.current!, (next) => select.current(next), onLoss);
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
  }, [playing]);
  const host = view.mode === 'host';
  const active = world.placement.active;
  return (
    <div className={s.viewport}>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="3D service map. Use arrow keys to orbit, plus or minus to zoom, and Home to reset."
      />
      <div className={s.pins} ref={pins} />
      <div className={s.controls}>
        <IconButton
          size="sm"
          icon={playing ? Pause : Play}
          aria-label={playing ? 'Pause motion' : 'Play motion'}
          onClick={() => setPlaying(!playing)}
        />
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
        {host
          ? active?.host
          : view.mode === 'placement'
            ? 'Instance p95 · Host CPU when available'
            : view.mode === 'callers'
              ? 'Upstream of ' + view.id
              : 'Depth follows calls · Dashed links show messaging'}
      </div>
    </div>
  );
}

export default function SpatialMap({ edges, services, previous, buckets, range, onLoss }: Props) {
  const [requested, setRequested] = useState<Selection>();
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copilot, setCopilot] = useState(false);
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState('');
  const [asking, setAsking] = useState(false);
  const agent = useRef<AbortController | null>(null);
  const history = useRef<Selection[]>([]);
  const dragging = useRef(false);
  const all = useMemo(
    () => catalog(services, previous, edges, inventory),
    [services, previous, edges, inventory],
  );
  const selected = all.find((n) => n.id === requested?.id) ?? all[0];
  const key = requested?.key;
  const world = useMemo(
    () =>
      selected
        ? { ...layout(all, edges, selected), placement: placement(inventory?.items ?? [], selected, key) }
        : null,
    [all, edges, selected, key, inventory],
  );
  const active = world?.placement.active;
  const wantsDetail =
    requested?.id === selected?.id &&
    (requested?.mode === 'placement' || requested?.mode === 'host' || !!requested?.position);
  const needLoad = wantsDetail && !selected?.peer && !inventory;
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
      : requested.mode === 'host' && !active?.hostKey
        ? { id: selected.id, mode: 'placement', key }
        : requested;
  const go = (next: Selection) => {
    cancel();
    if (!dragging.current) history.current = [...history.current.slice(-19), view];
    dragging.current = next.position !== undefined;
    setRequested(next);
  };
  const position = progress(view);
  const change = (mode: Selection['mode']) => go({ id: selected.id, mode, key: active?.key });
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
            selectedKeys={new Set([view.mode === 'host' ? 'placement' : view.mode])}
            onSelectionChange={(keys) => {
              const mode = [...keys][0];
              if (mode === 'services' || mode === 'callers' || mode === 'placement') change(mode);
            }}
            items={[
              { key: 'services', text: 'Services' },
              { key: 'callers', text: 'Callers' },
              ...(selected.peer ? [] : [{ key: 'placement', text: 'Placement' }]),
            ]}
          />
          <span className={s.fill} />
          <IconButton
            size="sm"
            icon={ArrowLeft}
            aria-label="Undo navigation"
            disabled={!history.current.length}
            onClick={() => {
              cancel();
              setRequested(history.current.pop());
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={Copilot}
            onClick={() => {
              cancel();
              setCopilot(!copilot);
            }}
          >
            Map guide
          </Button>
        </div>
        {copilot && (
          <form
            className={s.guide}
            onSubmit={(e) => {
              e.preventDefault();
              void ask();
            }}
          >
            <p>
              Send your question, visible service names and summary metrics to Cribl Copilot to navigate this
              map. Omit sensitive details.
            </p>
            <TextField
              aria-label="Map question"
              placeholder="Which service changed most?"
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
            {notice && <p role="status">{notice}</p>}
          </form>
        )}
        {limited && (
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
            ) : view.mode === 'host' ? (
              world.placement.members.length + ' instances with overlapping observations'
            ) : (
              'Follow observed instances from service to host.'
            )}
            {inventory?.truncated && ' Inventory limited to 1,000 groups.'}
          </div>
        )}
        <Viewport world={world} view={view} go={go} onLoss={onLoss} />
        {active && (
          <div className={s.travel}>
            <button onClick={() => change('services')}>Services</button>
            <button onClick={() => change('placement')}>Placement</button>
            {active.hostKey && <button onClick={() => change('host')}>Inside {active.host}</button>}
            <input
              type="range"
              aria-label="Placement depth"
              min={0}
              max={active.hostKey ? 100 : 50}
              value={position}
              onChange={(event) => {
                const pos = Number(event.currentTarget.value);
                go({
                  id: selected.id,
                  key: active.key,
                  mode: pos < 29 ? 'services' : pos < 73 ? 'placement' : 'host',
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
      </div>
      <Inspector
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
