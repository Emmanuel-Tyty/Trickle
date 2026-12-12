export function ComingSoon({ title }: { title: string }) {
  return (
    <section aria-labelledby="coming-soon-heading">
      <h2 id="coming-soon-heading" className="font-display text-2xl font-medium">
        {title}
      </h2>
      <p className="mt-3 max-w-[60ch] text-text-muted">This screen is on its way.</p>
    </section>
  );
}
