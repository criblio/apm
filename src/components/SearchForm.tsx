import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@capra/core';
import { listServices, listOperations } from '../api/search';
import { LOOKBACK_OPTIONS, type SearchFormState } from './searchFormState';
import s from './SearchForm.module.css';

interface Props {
  state: SearchFormState;
  onSubmit: (next: SearchFormState) => void;
  onChange: (next: SearchFormState) => void;
  loading: boolean;
}

export default function SearchForm({ state: draft, onChange, onSubmit, loading }: Props) {
  const [services, setServices] = useState<string[]>([]);
  const [operations, setOperations] = useState<string[]>([]);
  const [servicesError, setServicesError] = useState<string | null>(null);

  // Fetch services on mount and whenever lookback changes
  useEffect(() => {
    let cancelled = false;
    setServicesError(null);
    listServices(draft.lookback)
      .then((svcs) => {
        if (!cancelled) setServices(svcs);
      })
      .catch((err) => {
        if (!cancelled) setServicesError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [draft.lookback]);

  // Fetch operations whenever the selected service changes
  useEffect(() => {
    let cancelled = false;
    if (!draft.service) {
      setOperations([]);
      return;
    }
    listOperations(draft.service, draft.lookback)
      .then((ops) => {
        if (!cancelled) setOperations(ops);
      })
      .catch(() => {
        if (!cancelled) setOperations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [draft.service, draft.lookback]);

  function update<K extends keyof SearchFormState>(key: K, value: SearchFormState[K]) {
    onChange({ ...draft, [key]: value, ...(key === 'service' && { operation: '' }) });
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(draft);
  }

  return (
    <form className={s.form} onSubmit={handleSubmit}>
      <div className={s.formHeader}>
        <span className={s.formTitle}>Search</span>
        <span className={s.formHint}>{services.length} services</span>
      </div>

      <div className={s.field}>
        <label className={s.label}>Service</label>
        <select
          className={s.select}
          value={draft.service}
          onChange={(e) => update('service', e.target.value)}
          disabled={loading}
        >
          <option value="">
            {servicesError ? 'Error loading services' : 'Select a service…'}
          </option>
          {services.map((svc) => (
            <option key={svc} value={svc}>
              {svc}
            </option>
          ))}
        </select>
      </div>

      <div className={s.field}>
        <label className={s.label}>Operation</label>
        <select
          className={s.select}
          value={draft.operation}
          onChange={(e) => update('operation', e.target.value)}
          disabled={loading || !draft.service}
        >
          <option value="">All operations</option>
          {operations.map((op) => (
            <option key={op} value={op}>
              {op}
            </option>
          ))}
        </select>
      </div>

      <div className={s.field}>
        <label className={s.label}>Lookback</label>
        <select
          className={s.select}
          value={draft.lookback}
          onChange={(e) => update('lookback', e.target.value)}
          disabled={loading}
        >
          {LOOKBACK_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Min + Max duration are semantically one filter — pair them
       * in a single row so it reads "duration between X and Y ms". */}
      <div className={s.durationRow}>
        <div className={s.field}>
          <label className={s.label}>Min ms</label>
          <input
            className={s.input}
            type="number"
            min="0"
            step="1"
            placeholder="0"
            value={draft.minDuration}
            onChange={(e) => update('minDuration', e.target.value)}
            disabled={loading}
          />
        </div>
        <div className={s.field}>
          <label className={s.label}>Max ms</label>
          <input
            className={s.input}
            type="number"
            min="0"
            step="1"
            placeholder="∞"
            value={draft.maxDuration}
            onChange={(e) => update('maxDuration', e.target.value)}
            disabled={loading}
          />
        </div>
      </div>

      <div className={`${s.field} ${s.numericField}`}>
        <label className={s.label}>Limit</label>
        <input
          className={`${s.input} ${s.numericInput}`}
          type="number"
          min="1"
          max="1000"
          value={draft.limit}
          onChange={(e) => update('limit', Number(e.target.value) || 20)}
          disabled={loading}
        />
      </div>

      <Button
        type="submit"
        variant="primary"
        pending={loading}
        disabled={!draft.service && !draft.kqlPredicate.trim() &&
          !draft.filters.some(row => row.attr.trim() && row.value.trim())}
      >
        {loading ? 'Searching…' : 'Find Traces'}
      </Button>
    </form>
  );
}
