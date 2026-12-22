export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="bg-surface border border-dashed border-line rounded-lg p-8 text-center">
      <p className="font-medium font-display">{title}</p>
      {children && <p className="text-sm text-muted mt-1">{children}</p>}
    </div>
  );
}
