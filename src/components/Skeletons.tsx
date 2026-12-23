export function SkeletonKpiGrid({ count = 4 }: { count?: number }) {
  return (
    <div
      className={`grid grid-cols-1 gap-3.5 sm:grid-cols-2 ${
        count === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4'
      }`}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <div className="h-3 w-24 rounded-md bg-slate-200" />
          <div className="mt-3 h-7 w-28 rounded-lg bg-slate-200" />
          <div className="mt-2 h-2.5 w-36 rounded-md bg-slate-100" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonCardList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="flex animate-pulse items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3.5">
            <div className="keep-circle h-11 w-11 shrink-0 rounded-full bg-slate-200" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-4 w-48 max-w-[65%] rounded-md bg-slate-200" />
              <div className="h-3 w-32 max-w-[45%] rounded-md bg-slate-100" />
            </div>
          </div>
          <div className="hidden gap-2 sm:flex">
            <div className="h-7 w-20 rounded-lg bg-slate-100" />
            <div className="h-7 w-24 rounded-lg bg-slate-200" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SkeletonTableRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 bg-slate-50 px-5 py-3">
        <div className="h-3.5 w-44 animate-pulse rounded-md bg-slate-200" />
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="flex animate-pulse items-center justify-between gap-4 px-5 py-3.5"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3.5 w-52 max-w-[60%] rounded-md bg-slate-200" />
              <div className="h-2.5 w-32 rounded-md bg-slate-100" />
            </div>
            <div className="h-6 w-20 rounded-lg bg-slate-100" />
            <div className="h-6 w-16 rounded-lg bg-slate-200" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SkeletonChartPanel() {
  return (
    <div className="space-y-4">
      <SkeletonKpiGrid count={4} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="animate-pulse rounded-3xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-2">
          <div className="h-4 w-48 rounded-md bg-slate-200" />
          <div className="mt-6 flex h-44 items-end gap-3">
            {[42, 68, 55, 84, 62, 95, 74, 58].map((h, i) => (
              <div
                key={i}
                className="flex-1 rounded-t-xl bg-slate-200/90"
                style={{ height: `${h}%` }}
              />
            ))}
          </div>
        </div>
        <div className="animate-pulse space-y-3 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="h-4 w-40 rounded-md bg-slate-200" />
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="space-y-1.5 pt-2">
              <div className="flex justify-between">
                <div className="h-3 w-32 rounded bg-slate-200" />
                <div className="h-3 w-10 rounded bg-slate-100" />
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SkeletonPatientDetail() {
  return (
    <div className="mx-auto max-w-5xl animate-pulse space-y-5 p-4 sm:p-8">
      <div className="h-14 w-full rounded-2xl bg-slate-200/80" />
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2.5">
            <div className="h-3 w-24 rounded bg-slate-200" />
            <div className="h-7 w-64 rounded-lg bg-slate-200" />
            <div className="h-3.5 w-48 rounded bg-slate-100" />
          </div>
          <div className="flex gap-2">
            <div className="h-9 w-36 rounded-xl bg-slate-200" />
            <div className="h-9 w-28 rounded-xl bg-slate-100" />
          </div>
        </div>
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-20 rounded-2xl bg-slate-100" />
          ))}
        </div>
      </div>
      <SkeletonCardList rows={3} />
    </div>
  );
}
