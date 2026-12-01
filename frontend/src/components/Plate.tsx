/** The enamel number plate you would see on a table. Used wherever we say which table this is. */
export default function Plate({
  number,
  size = "md",
  className = "",
}: {
  number: number | string;
  size?: "sm" | "md";
  className?: string;
}) {
  const small = size === "sm";
  return (
    <div
      className={`flex shrink-0 flex-col items-center rounded-lg bg-brand text-white outline outline-1 -outline-offset-[3px] outline-white/40 ${
        small ? "min-w-11 px-2 pb-1 pt-0.5" : "min-w-12 px-2.5 pb-1.5 pt-1"
      } ${className}`}
      aria-label={`Table ${number}`}
    >
      <span className={`${small ? "text-[10px]" : "text-[11px]"} font-medium leading-tight text-white/80`}>Table</span>
      <span className={`font-display font-bold leading-none ${small ? "text-xl" : "text-2xl"}`}>{number}</span>
    </div>
  );
}
