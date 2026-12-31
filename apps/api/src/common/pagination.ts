export interface PaginationParams {
  page: number;
  pageSize: number;
  from: number;
  to: number;
}

export function parsePagination(
  pageRaw?: string,
  limitRaw?: string,
  defaultLimit = 10,
  maxLimit = 100,
): PaginationParams {
  const parsedPage = parseInt(String(pageRaw || '1'), 10);
  const parsedLimit = parseInt(String(limitRaw || String(defaultLimit)), 10);
  const page = Number.isFinite(parsedPage) ? Math.max(parsedPage, 1) : 1;
  const pageSize = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), maxLimit)
    : defaultLimit;
  const from = (page - 1) * pageSize;
  return { page, pageSize, from, to: from + pageSize - 1 };
}

export function pageMeta(total: number, page: number, pageSize: number) {
  const safeTotal = Math.max(Number(total) || 0, 0);
  return {
    total: safeTotal,
    page,
    pageSize,
    totalPages: safeTotal > 0 ? Math.ceil(safeTotal / pageSize) : 0,
  };
}
