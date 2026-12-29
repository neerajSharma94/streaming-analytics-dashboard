import { useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export interface Column<T> {
  key: string;
  header: ReactNode;
  width: string;
  align?: 'left' | 'right';
  render: (row: T, index: number) => ReactNode;
  sortable?: boolean;
}

/**
 * Windowed table: only the ~30 visible rows are in the DOM, so 10,000-row
 * breakdowns or an endless event stream scroll at 60 fps. Uses CSS grid rows
 * (not <table>) because virtualized rows are absolutely positioned.
 */
export function VirtualTable<T>({
  rows,
  columns,
  rowKey,
  height = 520,
  rowHeight = 40,
  sort,
  onSort,
  onRowClick,
  onEndReached,
  footer,
  label,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T, i: number) => string;
  height?: number;
  rowHeight?: number;
  sort?: { key: string; dir: 'asc' | 'desc' };
  onSort?: (key: string) => void;
  onRowClick?: (row: T) => void;
  onEndReached?: () => void;
  footer?: ReactNode;
  label: string;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  const template = columns.map((c) => c.width).join(' ');
  const items = virtualizer.getVirtualItems();
  const last = items.at(-1);
  if (onEndReached && last && last.index >= rows.length - 20) queueMicrotask(onEndReached);

  return (
    <div className="vtable" role="table" aria-label={label} aria-rowcount={rows.length}>
      <div className="vtable-head" role="row" style={{ gridTemplateColumns: template }}>
        {columns.map((c) => {
          const active = sort?.key === c.key;
          return (
            <div key={c.key} role="columnheader" className={`vth ${c.align === 'right' ? 'num' : ''}`} aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
              {c.sortable && onSort ? (
                <button type="button" className="sort-btn" onClick={() => onSort(c.key)}>
                  {c.header}
                  <span className="sort-ind" aria-hidden="true">
                    {active ? (sort!.dir === 'asc' ? '▲' : '▼') : ''}
                  </span>
                </button>
              ) : (
                c.header
              )}
            </div>
          );
        })}
      </div>
      <div className="vtable-body" ref={parentRef} style={{ height }}>
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {items.map((vi) => {
            const row = rows[vi.index]!;
            return (
              <div
                key={rowKey(row, vi.index)}
                role="row"
                aria-rowindex={vi.index + 1}
                className={`vtr${onRowClick ? ' clickable' : ''}`}
                style={{ gridTemplateColumns: template, height: rowHeight, transform: `translateY(${vi.start}px)` }}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(row) : undefined}
              >
                {columns.map((c) => (
                  <div key={c.key} role="cell" className={`vtd ${c.align === 'right' ? 'num' : ''}`}>
                    {c.render(row, vi.index)}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {footer && <div className="vtable-foot">{footer}</div>}
    </div>
  );
}
