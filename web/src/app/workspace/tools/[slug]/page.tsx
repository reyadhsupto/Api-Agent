'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { NotFoundState, Skeleton } from '@/components/ui/primitives';
import { ApiError, api } from '@/lib/api';

interface StaticPageMeta {
  slug: string;
  title: string;
  hint: string;
}

export default function StaticToolPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params?.slug || '');
  const [meta, setMeta] = useState<StaticPageMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<StaticPageMeta[]>('/api/v1/static-pages')
      .then((list) => {
        const found = (Array.isArray(list) ? list : []).find((item) => item.slug === slug) || null;
        setMeta(found);
      })
      .catch((caught) => {
        if (caught instanceof ApiError && (caught.status === 403 || caught.status === 404)) setMeta(null);
        else setError(caught instanceof Error ? caught.message : 'Could not load this tool.');
      })
      .finally(() => setLoading(false));
  }, [slug]);

  return (
    <PageShell>
      <PageHeader
        title={meta?.title || slug || 'Custom Tool'}
        description={meta?.hint || 'Mounted static HTML page'}
      />
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-8 w-1/3" />
          <Skeleton className="h-[min(65vh,44rem)] w-full rounded-xl" />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-bad/30 bg-bad/5 p-4 text-body text-bad">{error}</div>
      ) : !meta ? (
        <NotFoundState />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-panel shadow-1" style={{ height: 'calc(100vh - 10rem)' }}>
          <iframe
            title={meta.title}
            src={`/api/v1/static-pages/${encodeURIComponent(slug)}`}
            sandbox="allow-scripts allow-forms allow-popups"
            className="h-full w-full border-0 bg-white"
          />
        </div>
      )}
    </PageShell>
  );
}
