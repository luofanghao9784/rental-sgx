'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { isDateStr } from '@/prototype/date';
import { DEFAULT_TODAY, setToday } from '@/prototype/store';

/**
 * 把 `?today=YYYY-MM-DD` 同步到原型基准今天。
 *
 * 不传参数时回到需求基线 §2.0 固定的 2026-12-08。
 * 必须包在 `<Suspense>` 里，否则 `next build` 会因为 `useSearchParams` 报错。
 */
export function PrototypeTodaySync() {
  const searchParams = useSearchParams();
  const today = searchParams.get('today');

  useEffect(() => {
    setToday(today && isDateStr(today) ? today : DEFAULT_TODAY);
  }, [today]);

  return null;
}
