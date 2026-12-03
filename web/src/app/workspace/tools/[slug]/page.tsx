'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Notice, Spinner } from '@/components/ui/primitives';
import { api } from '@/lib/api';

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

  useEffect(() => {
    api.get<StaticPageMeta[]>('/api/v1/static-pages')
      .then((list) => {
        const found = (Array.isArray(list) ? list : []).find((item) => item.slug === slug) || null;
        setMeta(found);
      })
      .catch(() => setMeta(null))
      .finally(() => setLoading(false));
  }, [slug]);

  return (
    <PageShell>
      <PageHeader
        title={meta?.title || slug || 'Custom Tool'}
        description={meta?.hint || 'Mounted static HTML page'}
      />
      {loading ? (
        <div className="flex items-center gap-2 py-8 text-[12px] text-text-dim">
          <Spinner /> Loading tool...
        </div>
      ) : !meta ? (
        <Notice tone="bad">
          No static HTML page matches &quot;{slug}&quot;.
        </Notice>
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
