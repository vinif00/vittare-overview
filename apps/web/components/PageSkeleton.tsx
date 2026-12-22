/** Esqueleto mostrado na hora do clique, enquanto a página nova ainda busca os dados. */
export function PageSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <p className="sr-only">Carregando a página</p>
      <div className="h-6 w-48 rounded-full bg-line animate-pulse" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="rounded-lg border border-line bg-surface p-4 space-y-3">
            <div className="h-3 w-20 rounded-full bg-line animate-pulse" />
            <div className="h-7 w-28 rounded-full bg-line animate-pulse" />
          </div>
        ))}
      </div>
      <div className="rounded-lg border border-line bg-surface overflow-hidden">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex gap-4 px-3 py-3 border-b border-line last:border-b-0">
            <div className="h-3 w-32 rounded-full bg-line animate-pulse" />
            <div className="h-3 flex-1 rounded-full bg-line animate-pulse" />
            <div className="h-3 w-16 rounded-full bg-line animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}
