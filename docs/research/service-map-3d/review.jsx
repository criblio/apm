import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TextField, Button, IconButton, Menu, ToggleButtonGroup } from '@capra/core';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Copilot,
  HomeOutlined,
  Minus,
  Pause,
  Play,
  Plus,
} from '@capra/icons';
import '@capra/theme/base.css';
import '@capra/core/styles.css';
import './study.css';
import { needsAttention, serviceHealth } from '../../../src/utils/health';
import { entities, byId, callers, defaultInstance, links } from './fixture.mjs';
import { sampleAgent, navigateWithAgent } from './navigation.mjs';
import { mount } from './camera.js';

const ms = (n) => n.toLocaleString('en-US') + ' ms';
const data = entities.map((e) => {
  if (e.peer) return e;
  const summary = (rate) => ({ service: e.id, errorRate: rate / 100, requests: e.rate * 900 });
  const { bucket } = serviceHealth(summary(e.error), summary(e.baseline));
  return { ...e, status: needsAttention(bucket) ? bucket : null };
});
const attention = data.filter((e) => e.status);
const byName = (id) => data.find((e) => e.id === id);
const label = (e) =>
  e.status === 'critical' ? 'High errors' : e.status ? 'Elevated errors' : e.peer ? 'Client spans' : 'Steady';
const focus = (id) => ({ id, mode: 'city', index: defaultInstance(id) });
const query = new URLSearchParams(location.search);
const light =
  query.get('theme') === 'light' ||
  (!query.has('theme') && matchMedia('(prefers-color-scheme:light)').matches);
document.documentElement.classList.toggle('dark', !light);
const modes = [
  { key: 'city', text: 'Landscape' },
  { key: 'callers', text: 'Callers' },
  { key: 'cutaway', text: 'Cutaway' },
];

function Cube() {
  return (
    <svg
      width="30"
      height="34"
      viewBox="0 0 32 36"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 2 30 10 16 18 2 10Z" fill="currentColor" opacity=".24" />
      <path d="M16 2 30 10 16 18 2 10ZM2 10v16l14 8 14-8V10M16 18v16M9 14v16m14-16v16M9 6l14 8M23 6 9 14" />
    </svg>
  );
}
function Trend({ e }) {
  const max = Math.max(...e.trend, e.prior) * 1.09;
  const y = (n) => 86 - (n * 80) / max;
  const curve = e.trend.map((n, i) => [6 + i * 10, y(n)].join(',')).join(' ');
  return (
    <div className="chart">
      <svg
        viewBox="0 0 302 96"
        role="img"
        aria-label={'P95 by 30 seconds. Prior period ' + ms(e.prior) + '. Latest sample ' + ms(e.p95)}
      >
        <defs>
          <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity=".32" />
            <stop offset="100%" stopColor="currentColor" stopOpacity=".01" />
          </linearGradient>
        </defs>
        {[12, 37, 62, 87].map((y) => (
          <path key={y} d={'M5 ' + y + 'h292'} stroke="currentColor" strokeOpacity=".15" />
        ))}
        <polygon points={'6,88 ' + curve + ' 296,88'} fill="url(#shade)" />
        <path d={'M5 ' + y(e.prior) + 'h292'} stroke={light ? '#466981' : '#9fbbd1'} strokeDasharray="4 4" />
        <polyline points={curve} stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" fill="none" />
        <circle cx="296" cy={y(e.p95)} r="4" fill="currentColor" />
      </svg>
      <div className="spread note">
        <span>14:00</span>
        <span>14:05</span>
        <span>14:10</span>
        <span>14:15</span>
      </div>
    </div>
  );
}

function Inspector({ view, go }) {
  const e = byName(view.id);
  const r = e.instances[view.index];
  const parents = links.filter((l) => l.child === e.id);
  const neighbours = r
    ? entities.flatMap((other) =>
        other.instances.flatMap((item, j) =>
          other.id !== e.id && item.host === r.host ? [{ id: other.id, index: j, name: item.id }] : [],
        ),
      )
    : [];
  const before = e.prior;
  const change = e.p95 - before;
  const sliced = view.mode === 'cutaway';
  return (
    <aside className={e.status || ''} aria-label="Selected entity">
      <div className="spread">
        <span className="eyebrow">{e.peer ? 'Database peer' : 'Service'}</span>
        <span className="status">
          {e.status ? '▲' : '●'} {label(e)}
        </span>
      </div>
      <h1>{e.id}</h1>
      <div className="summary">
        <div>
          <small>{e.peer ? 'Calls' : 'Requests'}</small>
          <strong>
            {e.rate}
            <small> /s</small>
          </strong>
        </div>
        <div>
          <small>Errors</small>
          <strong className="signal">{e.error}%</strong>
        </div>
        <div>
          <small>p95 latency</small>
          <strong>
            {e.p95}
            <small> ms</small>
          </strong>
        </div>
      </div>
      <section>
        <div className="spread">
          <h2>p95 latency</h2>
          <b className="signal">
            {change > 0 ? '+' : ''}
            {ms(change)}
          </b>
        </div>
        <Trend e={e} />
        <p className="note prev">
          Prior 15 min · {ms(before)} p95 · {e.baseline}% errors
        </p>
      </section>
      {r && (
        <section>
          <div className="spread">
            <h2>Instances</h2>
            <small>p95 latency</small>
          </div>
          <div className="rows">
            {e.instances.map((item, j) => (
              <button
                key={item.id}
                aria-pressed={view.index === j}
                className={'row ' + (item.cpu >= 90 ? 'hot' : '')}
                onClick={() => go({ ...view, index: j, mode: 'cutaway' })}
              >
                <span>{item.id}</span>
                <span className="track">
                  <i
                    style={{
                      width: Math.max(4, (item.p95 / Math.max(...e.instances.map((a) => a.p95))) * 100) + '%',
                    }}
                  />
                </span>
                <b>{ms(item.p95)}</b>
              </button>
            ))}
          </div>
          <div className="machine">
            <div className="spread">
              <b>{r.host}</b>
              <small>
                {r.runtime} · PID {r.pid}
              </small>
            </div>
            {[
              [r.cpu, 'Process CPU'],
              [r.hostCPU, 'Host CPU'],
              [r.memory, 'Host memory'],
            ].map(([v, txt]) => (
              <div key={txt} className={'meter ' + (v >= 90 ? 'hot' : '')}>
                <span>{txt}</span>
                <span className="track">
                  <i style={{ width: v + '%' }} />
                </span>
                <b>{v}%</b>
              </div>
            ))}
          </div>
          <Button
            block
            variant="secondary"
            trailingIcon={ArrowRight}
            onClick={() => go({ ...view, mode: sliced ? 'city' : 'cutaway' })}
          >
            {sliced ? 'Return to landscape' : 'Inspect infrastructure'}
          </Button>
        </section>
      )}
      {e.peer && (
        <section>
          <h2>Client perspective</h2>
          <p className="note">Only client timing is available. Host and process identity are unknown.</p>
        </section>
      )}
      {sliced ? (
        <section className="callers">
          <h2>Also on {r.host}</h2>
          {neighbours.length ? (
            neighbours.map((other) => (
              <button
                key={other.name}
                className="spread caller"
                onClick={() => go({ ...view, id: other.id, index: other.index })}
              >
                <span>{other.name}</span>
                <ArrowRight />
              </button>
            ))
          ) : (
            <p className="note">No other observed processes</p>
          )}
        </section>
      ) : (
        <section className="callers">
          <h2>Direct callers</h2>
          {parents.length ? (
            parents.map((l) => (
              <button key={l.parent} className="spread caller" onClick={() => go(focus(l.parent))}>
                <span>
                  {l.parent} <small>· {l.kind === 'messaging' ? 'producer' : l.kind.toUpperCase()}</small>
                </span>
                <ArrowRight />
              </button>
            ))
          ) : (
            <p className="note">No observed callers</p>
          )}
        </section>
      )}
    </aside>
  );
}

function Study() {
  const [view, setView] = useState(() => {
    const v = focus(byId.has(query.get('id')) ? query.get('id') : 'payment');
    const mode = query.get('mode');
    if (modes.some((m) => m.key === mode) && !(byId.get(v.id).peer && mode === 'cutaway')) v.mode = mode;
    return v;
  });
  const history = useRef([]);
  const guide = useRef(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const canvas = useRef(null),
    overlay = useRef(null),
    engine = useRef(null);
  const current = byName(view.id);
  const slice = view.mode === 'cutaway';
  const action = useRef(null);
  function go(next, text = '') {
    guide.current?.abort();
    history.current = [...history.current.slice(-19), view];
    setView(next);
    setAnswer(text);
  }
  function choose(id, index) {
    go(index === undefined ? focus(id) : { id, index, mode: 'cutaway' });
  }
  action.current = ({ id, index }) => choose(id, index);
  function undo() {
    guide.current?.abort();
    const previous = history.current.pop();
    if (previous) {
      setView(previous);
      setAnswer('');
    }
  }
  async function ask(prompt) {
    guide.current?.abort();
    const controller = new AbortController();
    guide.current = controller;
    let v;
    try {
      v = await navigateWithAgent(sampleAgent, prompt, view.id, controller.signal);
    } catch {
      if (!controller.signal.aborted) setAnswer('Map guide unavailable. Use Find entity to continue.');
      return;
    }
    if (controller.signal.aborted) return;
    setQuestion('');
    if (!v) {
      setAnswer('Try “Show payment”, “Who calls checkout?” or “Show the busiest host”.');
      return;
    }
    const e = byName(v.id),
      r = e.instances[v.index];
    const count = callers(e.id).size - 1;
    const changedChild = links
      .filter((l) => l.parent === e.id)
      .map((l) => byName(l.child))
      .find((item) => item.status);
    const result =
      v.mode === 'callers'
        ? count +
          ' upstream ' +
          (count === 1 ? 'service reaches ' : 'services reach ') +
          e.id +
          '. Arrows follow request direction.'
        : v.mode === 'cutaway'
          ? r.id +
            (v.index === defaultInstance(e.id) ? ' has the highest p95 at ' : ' has a p95 of ') +
            ms(r.p95) +
            '. ' +
            r.host +
            ' is at ' +
            r.hostCPU +
            '% CPU. Compare other processes on that host.'
          : e.id +
            ' p95 moved from ' +
            ms(e.prior) +
            ' to ' +
            ms(e.p95) +
            '. Errors moved from ' +
            e.baseline +
            '% to ' +
            e.error +
            '%.' +
            (changedChild ? ' Check ' + changedChild.id + ' next (' + ms(changedChild.p95) + ' p95).' : '');
    go(v, result);
  }
  useEffect(() => {
    try {
      engine.current = mount(
        canvas.current,
        overlay.current,
        (a) => action.current(a),
        () => setFailed(true),
      );
      return () => {
        guide.current?.abort();
        engine.current?.destroy();
      };
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    engine.current?.show(data, view, light);
  }, [view]);
  useEffect(() => {
    engine.current?.play(playing && !failed);
  }, [playing, failed]);

  return (
    <main>
      <header>
        <div className="brand">
          <Cube />
          <strong>Service Map</strong>
          <span>3D</span>
        </div>
        <ToggleButtonGroup
          aria-label="Map view"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={new Set([view.mode])}
          onSelectionChange={(keys) => {
            const mode = [...keys][0];
            if (mode === 'cutaway' && current.peer) {
              setAnswer('This peer has no observed server process. Select a service to open its cutaway.');
              return;
            }
            if (mode) go({ ...view, mode });
          }}
          items={modes}
        />
        <span className="grow" />
        <span className="demo">Sample data</span>
        <span className="period">14:00 – 14:15 UTC</span>
        <Menu
          trigger={
            <Button variant="secondary" trailingIcon={ChevronDown}>
              Find entity
            </Button>
          }
        >
          {data.map((e) => (
            <Menu.Item key={e.id} label={e.id} onClick={() => choose(e.id)} />
          ))}
        </Menu>
      </header>
      <div className="content">
        <div className="left">
          <div className="map">
            <canvas
              ref={canvas}
              tabIndex={0}
              aria-label="Service Map in 3D. Use arrow keys to orbit, plus and minus to zoom and Home to reset. Use Find entity to select a service."
            />
            <div className="pins" ref={overlay} />
            {!failed ? (
              <div className="mapTop">
                <div className="counts">
                  {slice ? (
                    <>
                      <b>{current.id}</b>
                      <span>{current.instances.length} processes</span>
                      <span>{new Set(current.instances.map((r) => r.host)).size} hosts</span>
                    </>
                  ) : view.mode === 'callers' ? (
                    <>
                      <b>Upstream of {current.id}</b>
                      <span>{callers(current.id).size - 1} callers</span>
                    </>
                  ) : (
                    <>
                      <b>{data.filter((e) => !e.peer).length} services</b>
                      <span>{data.filter((e) => e.peer).length} peers</span>
                      <span className="warnCount">▲ {attention.length} elevated</span>
                    </>
                  )}
                </div>
                <div className="actions">
                  <IconButton
                    size="sm"
                    icon={playing ? Pause : Play}
                    aria-label={playing ? 'Pause flow' : 'Animate flow'}
                    onClick={() => setPlaying(!playing)}
                  />
                  <IconButton
                    size="sm"
                    icon={Minus}
                    aria-label="Zoom out"
                    onClick={() => engine.current.zoom(1 / 1.2)}
                  />
                  <IconButton
                    size="sm"
                    icon={Plus}
                    aria-label="Zoom in"
                    onClick={() => engine.current.zoom(1.2)}
                  />
                  <IconButton
                    size="sm"
                    icon={HomeOutlined}
                    aria-label="Reset camera"
                    onClick={() => engine.current.reset()}
                  />
                </div>
              </div>
            ) : (
              <div className="fallback">
                <h2>3D is unavailable</h2>
                <p>Use the list to explore the same sample metrics.</p>
                {data.map((e) => (
                  <button key={e.id} className="caller spread" onClick={() => choose(e.id)}>
                    {e.id}
                    <b>{ms(e.p95)}</b>
                  </button>
                ))}
              </div>
            )}
            {slice && !failed && (
              <div className="layers">
                {['Service', 'Processes', 'Hosts'].map((s) => (
                  <span key={s}>{s}</span>
                ))}
              </div>
            )}
            {!failed && (
              <div className="key">
                <span>
                  {slice ? (
                    'Lines show placement'
                  ) : (
                    <>
                      <i /> Taller = slower p95 <em /> RPC <em className="dashed" /> Messaging{' '}
                      <em className="db" /> Database
                    </>
                  )}
                </span>
                <span>Drag to orbit</span>
              </div>
            )}
          </div>
          <div className="guide">
            <div className="guideTop">
              <span className="guideName">
                <Copilot /> Map guide <small>Simulation</small>
              </span>
              <div className="examples">
                {['What changed?', 'Trace callers', 'Show hot host'].map((s) => (
                  <button key={s} onClick={() => ask(s)}>
                    {s}
                  </button>
                ))}
              </div>
              <IconButton
                size="sm"
                icon={ArrowLeft}
                aria-label="Undo navigation"
                disabled={!history.current.length}
                onClick={undo}
              />
            </div>
            <div role="status">{answer && <p className="answer">{answer}</p>}</div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                ask(question);
              }}
              className="prompt"
            >
              <TextField
                aria-label="Map question"
                placeholder="Ask about a service…"
                value={question}
                onChange={setQuestion}
              />
              <Button type="submit" variant="primary" trailingIcon={ArrowRight} disabled={!question.trim()}>
                Show me
              </Button>
            </form>
          </div>
        </div>
        <Inspector view={view} go={go} />
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<Study />);
