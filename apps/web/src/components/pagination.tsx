'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';

type PaginationProps = {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
  compact?: boolean;
};

function buildPageItems(totalPages: number, currentPage: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const pages = new Set<number>([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
  if (currentPage <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (currentPage >= totalPages - 2) {
    pages.add(totalPages - 1);
    pages.add(totalPages - 2);
    pages.add(totalPages - 3);
  }

  const sorted = [...pages].filter((page) => page >= 1 && page <= totalPages).sort((a, b) => a - b);
  const result: Array<number | 'ellipsis'> = [];
  sorted.forEach((page, index) => {
    if (index > 0 && page - sorted[index - 1] > 1) result.push('ellipsis');
    result.push(page);
  });
  return result;
}

export function Pagination({ page, pageSize, total, onPageChange, className = '', compact = false }: PaginationProps) {
  const safePageSize = Math.max(pageSize, 1);
  const totalPages = Math.max(1, Math.ceil(Math.max(total, 0) / safePageSize));
  if (total <= 0 || totalPages <= 1) return null;

  const safePage = Math.min(Math.max(page, 1), totalPages);
  const rangeStart = (safePage - 1) * safePageSize + 1;
  const rangeEnd = Math.min(total, safePage * safePageSize);
  const pageItems = buildPageItems(totalPages, safePage);

  const go = (nextPage: number) => {
    const target = Math.min(Math.max(nextPage, 1), totalPages);
    if (target !== safePage) onPageChange(target);
  };

  const navButtonClass = 'inline-flex h-8 w-8 items-center justify-center rounded-lg border text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className={`flex flex-col gap-2 border-t border-slate-200 px-1 py-3 text-xs dark:border-slate-700 ${compact ? '' : 'sm:flex-row sm:items-center sm:justify-between'} ${className}`}>
      <span className="text-slate-500 dark:text-slate-400">
        {rangeStart}–{rangeEnd} / {total} kayıt
      </span>

      <div className={`flex items-center justify-between gap-2 ${compact ? '' : 'sm:justify-end'}`}>
        <button
          type="button"
          onClick={() => go(safePage - 1)}
          disabled={safePage === 1}
          aria-label="Önceki sayfa"
          className={`${navButtonClass} border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700`}
        >
          <ChevronLeft size={14} />
        </button>

        <div className={`${compact ? 'hidden' : 'hidden sm:flex'} items-center gap-1`}>
          {pageItems.map((item, index) =>
            item === 'ellipsis' ? (
              <span key={`ellipsis-${index}`} className="px-1 text-slate-400">…</span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => go(item)}
                aria-current={item === safePage ? 'page' : undefined}
                className={`h-8 min-w-8 rounded-lg px-2 text-xs font-semibold transition-colors ${
                  item === safePage
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {item}
              </button>
            ),
          )}
        </div>

        <select
          value={safePage}
          onChange={(event) => go(Number(event.target.value))}
          aria-label="Sayfa seç"
          className={`${compact ? 'block' : 'sm:hidden'} h-8 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-600 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200`}
        >
          {Array.from({ length: totalPages }, (_, index) => index + 1).map((pageNumber) => {
            const start = (pageNumber - 1) * safePageSize + 1;
            const end = Math.min(total, pageNumber * safePageSize);
            return (
              <option key={pageNumber} value={pageNumber}>
                {start}–{end}
              </option>
            );
          })}
        </select>

        <button
          type="button"
          onClick={() => go(safePage + 1)}
          disabled={safePage === totalPages}
          aria-label="Sonraki sayfa"
          className={`${navButtonClass} border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700`}
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
