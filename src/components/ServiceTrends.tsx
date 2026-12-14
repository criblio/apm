import { useEffect, useRef, useState } from 'react';
import type { ServiceBucket, ServiceSummary } from '../api/types';
import { formatDurationUs } from '../utils/spans';
import Sparkline from './Sparkline';
import s from './ServiceTrends.module.css';

/** All map views use the same preloaded buckets. The 2D card already
 * shows totals separately, while the 3D inspector and preview need them. */
export default function ServiceTrends({
  summary,
  buckets,
  compact = false,
}: {
  summary: ServiceSummary;
  buckets: ServiceBucket[];
  compact?: boolean;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(compact ? 138 : 272);
  useEffect(() => {
    if (!plot.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, []);

  const requests = buckets.map((b) => ({ t: b.bucketMs, v: b.requests }));
  const errors = buckets
    .filter((b) => b.requests > 0)
    .map((b) => ({ t: b.bucketMs, v: (100 * b.errors) / b.requests }));
  const latency = buckets.filter((b) => b.p95Us > 0).map((b) => ({ t: b.bucketMs, v: b.p95Us }));
  const rows = [
    {
      label: 'Requests',
      value: summary.requests.toLocaleString(),
      points: requests,
      name: 'request rate',
      color: 'var(--trend-requests)',
    },
    {
      label: 'Error rate',
      value: summary.requests ? (summary.errorRate * 100).toFixed(2) + '%' : '—',
      points: errors,
      name: 'error rate',
      color: 'var(--trend-errors)',
    },
    {
      label: 'p95 latency',
      value: summary.p95Us > 0 ? formatDurationUs(summary.p95Us) : '—',
      points: latency,
      name: 'p95',
      color: 'var(--trend-duration)',
    },
  ];

  return (
    <dl className={s.trends} data-compact={compact}>
      {rows.map(({ label, value, points, name, color }, index) => (
        <div key={label} className={s.row}>
          <dt>
            {label}
            {!compact && ' over time'}
          </dt>
          {compact && <dd className={s.value}>{value}</dd>}
          <dd className={s.plot}>
            <div ref={index === 0 ? plot : undefined}>
              {points.length >= 2 ? (
                <Sparkline
                  data={points}
                  width={width}
                  height={compact ? 32 : 28}
                  color={color}
                  fill
                  ariaLabel={summary.service + ' ' + name + ' sparkline'}
                />
              ) : (
                <span>Insufficient samples</span>
              )}
            </div>
          </dd>
        </div>
      ))}
    </dl>
  );
}
