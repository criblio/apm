import { useCallback, useState } from 'react';
import { Button, Table, defineColumns } from '@capra/core';
import { Link } from 'react-router-dom';
import type { Application, Registry, Binding } from '../api/applications';
import {
  activeLinks,
  readSources,
  selectRevision,
  signalKey,
  verifyLink,
  type EditSource,
  type Source,
  type SignalLink,
} from '../api/mappedSignals';
import { assignments, recoverMapping, type Recipe } from '../api/mappingRecipe';
import { measureMapping, sampleRange } from '../api/mappingPreview';
import { datasetQuery } from '../api/telemetryMapping';
import { usePanelRead } from '../hooks/usePanelRead';
import { labels, useMappingTask } from './useMappingTask';
import { mappedPath, signalPath } from './paths';
import MapTelemetry from './MapTelemetry';
import s from './ApplicationsPage.module.css';

type Props = { app: Application; registry: Registry; binding: Binding };
type Edit = EditSource & { recipe?: Recipe };

function Definition({ link, revise }: { link: SignalLink; revise?: (recipe?: Recipe) => void }) {
  const [refresh, retry] = useState(0);
  const [result, setResult] = useState('');
  const { busy, run, status } = useMappingTask();
  const read = useCallback(
    async (signal: AbortSignal) => {
      const { query } = await verifyLink(link, AbortSignal.any([signal, AbortSignal.timeout(12000)]));
      return { query: String(query), recipe: recoverMapping(String(query), link.type) };
    },
    [link],
  );
  const { data, error, loading } = usePanelRead(read, refresh);
  if (error)
    return (
      <div>
        <p role="alert">{error}</p>
        <Button variant="secondary" onClick={() => retry((v) => v + 1)}>
          Retry verification
        </Button>
      </div>
    );
  if (loading || !data) return <p role="status">Checking access and verifying the saved query…</p>;
  const { recipe, query } = data;
  return (
    <>
      <div className={s.actions}>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run('Testing the last 10 settled minutes', async (signal) => {
              setResult('');
              await verifyLink(link, signal);
              const range = sampleRange(10);
              const started = performance.now();
              const { full, half } = await measureMapping(datasetQuery(link.view), link.type, range, signal);
              await verifyLink(link, signal);
              const time = (t: number) => new Date(t * 1000).toLocaleTimeString();
              setResult(
                'Verified ' +
                  full.mapped.toLocaleString() +
                  ' records from ' +
                  time(range.start) +
                  ' to ' +
                  time(range.end) +
                  '. The last five minutes matched (' +
                  half.mapped.toLocaleString() +
                  ' records). Two searches took ' +
                  Math.ceil((performance.now() - started) / 100) / 10 +
                  ' s.',
              );
            })
          }
        >
          Test mapping
        </Button>
        {revise && (
          <>
            <Button variant="secondary" onClick={() => revise()}>
              Remap from scratch
            </Button>
            {recipe && (
              <Button variant="primary" onClick={() => revise(recipe)}>
                Edit mapping
              </Button>
            )}
          </>
        )}
      </div>
      <span>
        Test mapping checks fields and event times with two searches over the last 10 minutes of settled data.
      </span>
      {status}
      {result && <p role="status">{result}</p>}
      {recipe ? (
        <>
          <p>
            Source dataset <strong>{recipe.dataset}</strong> · No fixed time filter · Verified query
          </p>
          <dl className={s.assignments}>
            {Array.from(assignments(recipe), ([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p>
          This definition cannot be restored exactly in the field editor. Inspect the query or start a
          replacement.
        </p>
      )}
      <details>
        <summary>Generated KQL</summary>
        <pre tabIndex={0}>{query}</pre>
      </details>
    </>
  );
}

type Row = { id: string; source: Source; index: number; type: string; view: string; revision: string };
export default function ApplicationSources({ app, registry, binding }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [edit, setEdit] = useState<Edit | 'new'>();
  const [selected, select] = useState<{ index: number; revision: number }>();
  const [confirm, setConfirm] = useState<number | null>();
  const [notice, setNotice] = useState('');
  const { run, busy, status, clear } = useMappingTask();
  const read = useCallback(
    (signal: AbortSignal) => readSources(app, AbortSignal.any([signal, AbortSignal.timeout(12000)])),
    [app],
  );
  const { data: book, error, loading } = usePanelRead(read, refresh);
  function reset(message = '') {
    setConfirm(undefined);
    select(undefined);
    setEdit(undefined);
    setNotice(message);
    clear();
  }
  function reload(message = '') {
    reset(message);
    setRefresh((n) => n + 1);
  }
  if (edit)
    return (
      <MapTelemetry
        registry={registry}
        binding={binding}
        destination={app}
        revision={edit === 'new' ? undefined : edit}
        close={() => reset()}
        saved={(_, link) => reload('Saved ' + link.view + ' for ' + app.name + '.')}
      />
    );
  const rows: Row[] = (book ?? []).map((source, index) => {
    const { active, revisions } = source;
    const link = revisions[active ?? revisions.length - 1];
    return {
      id: revisions[0].view,
      source,
      index,
      type: labels[link.type],
      view: link.view,
      revision: active === null ? 'Unlinked' : 'Active · ' + (active + 1) + ' of ' + revisions.length,
    };
  });
  const links = activeLinks(book ?? []);
  const row = selected && rows[selected.index];
  const link = row && row.source.revisions[selected.revision];
  const active = row && activeLinks([row.source])[0];
  const columns = defineColumns<Row>([
    { id: 'type', label: 'Signal' },
    {
      id: 'view',
      label: 'Dataset View',
      render: (value, item) => (
        <Button
          variant="tertiary"
          size="sm"
          disabled={busy}
          onClick={() => {
            reset();
            select({ index: item.index, revision: item.source.active ?? item.source.revisions.length - 1 });
          }}
        >
          {value}
        </Button>
      ),
    },
    { id: 'revision', label: 'Revision' },
    {
      id: 'id',
      label: 'Actions',
      render: (_, item) => (
        <div className={s.actions}>
          {item.source.active !== null && (
            <Link to={signalPath(app.id, item.source.revisions[item.source.active])}>Explore</Link>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            aria-label={'Manage ' + item.view}
            onClick={() => {
              reset();
              select({ index: item.index, revision: item.source.active ?? item.source.revisions.length - 1 });
            }}
          >
            Manage
          </Button>
        </div>
      ),
    },
  ]);
  return (
    <>
      <div className={s.lead}>
        <div>
          <h2>{app.name} · Data sources</h2>
          <p>
            Registered {app.kind === 'view' ? 'view' : 'dataset'} · {app.dataset}
          </p>
        </div>
        <div className={s.actions}>
          {!!links.length && <Link to={mappedPath(app.id, links[0].view, 'services')}>Explore services</Link>}
          <Button
            variant="primary"
            disabled={!book || !!error || loading || busy}
            onClick={() => {
              reset();
              setEdit('new');
            }}
          >
            Add source
          </Button>
        </div>
      </div>
      <p>
        Choose a view to inspect its fields, edit the mapping or restore an earlier revision. Changes apply to
        everyone using this application. Monitoring and event history stay in place.
      </p>
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading data sources…</p>}
      {error && (
        <div>
          <p role="alert">{error}</p>
          <Button variant="secondary" onClick={() => reload()}>
            Retry sources
          </Button>
        </div>
      )}
      {book &&
        (rows.length ? (
          <div className={s.scroll}>
            <Table
              aria-label="Data sources"
              columns={columns}
              items={rows}
              visibleColumns={columns.map((c) => c.id)}
              appearance="flat"
            />
          </div>
        ) : (
          <p>No additional sources. Add logs, metrics or traces to this application.</p>
        ))}
      {book && row && link && !loading && !error && (
        <section className={s.mapper} aria-label="Mapping details">
          <div className={s.lead}>
            <h2>{link.view}</h2>
            <label>
              Revision
              <select
                disabled={busy}
                value={selected.revision}
                onChange={(e) => {
                  reset();
                  select({ index: row.index, revision: Number(e.target.value) });
                }}
              >
                {row.source.revisions.map((l, i) => (
                  <option key={l.view} value={i}>
                    {i + 1} · {l.view}
                    {l === active ? ' (active)' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {confirm === undefined ? (
            <>
              <Definition
                key={link.view}
                link={link}
                revise={
                  link === active
                    ? (recipe) => setEdit({ before: book, index: row.index, recipe })
                    : undefined
                }
              />
              <div className={s.lead}>
                {link === active ? (
                  <Button variant="tertiary" appearance="danger" onClick={() => setConfirm(null)}>
                    Unlink source
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => setConfirm(selected.revision)}>
                    Restore revision
                  </Button>
                )}
                <Button variant="secondary" onClick={() => reset()}>
                  Close details
                </Button>
              </div>
            </>
          ) : (
            <>
              <p role="status">
                {confirm === null ? 'Unlink ' : 'Restore '}
                <strong>{link.view}</strong>
                {confirm !== null && active && (
                  <>
                    {' '}
                    in place of <strong>{active.view}</strong>
                  </>
                )}{' '}
                for everyone using {app.name} in <code>{signalKey(app)}</code>? Inactive view links will stop
                opening. All Dataset Views remain in Search. You can restore a revision if you have access.
              </p>
              <div className={s.actions}>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    clear();
                    setConfirm(undefined);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void run('Verifying the shared configuration', async (signal) => {
                      await selectRevision(
                        { app, registry, binding, before: book },
                        row.index,
                        confirm,
                        signal,
                      );
                      reload(
                        (confirm === null ? 'Unlinked ' : 'Restored ') + link.view + ' for ' + app.name + '.',
                      );
                    })
                  }
                >
                  {confirm === null ? 'Confirm unlink' : 'Confirm restore'}
                </Button>
              </div>
              {status}
            </>
          )}
        </section>
      )}
    </>
  );
}
