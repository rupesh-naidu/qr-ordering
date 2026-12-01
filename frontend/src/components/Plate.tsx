/** The enamel number plate you would see on a table. Used wherever we say which table this is. */
export default function Plate({ number, className = "" }: { number: number | string; className?: string }) {
  return (
    <div
      className={`flex min-w-12 shrink-0 flex-col items-center rounded-lg bg-brand px-2.5 pb-1.5 pt-1 text-white outline outline-1 -outline-offset-[3px] outline-white/40 ${className}`}
      aria-label={`Table ${number}`}
    >
      <span className="text-[11px] font-medium leading-tight text-white/80">Table</span>
      <span className="font-display text-2xl font-bold leading-none">{number}</span>
    </div>
  );
}
