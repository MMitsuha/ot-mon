export default function EmptyChart({ large = false }: { large?: boolean }) {
  const count = large ? 24 : 16;

  return (
    <div
      role="status"
      className={
        large
          ? "flex h-80 flex-col items-center justify-center gap-3"
          : "flex h-48 flex-col items-center justify-center gap-2"
      }
    >
      <div
        aria-hidden="true"
        className={`flex items-end ${large ? "gap-1" : "gap-0.5"}`}
      >
        {Array.from({ length: count }).map((_, index) => (
          <div
            key={index}
            className={`${large ? "w-1.5" : "w-1"} rounded-full bg-[#222]`}
            style={{
              height: `${Math.round(
                (large ? 20 : 12) +
                  Math.sin(index * (large ? 0.5 : 0.7)) * (large ? 16 : 10) +
                  Math.sin(index * (large ? 1.3 : 1.1)) * (large ? 8 : 5),
              )}px`,
            }}
          />
        ))}
      </div>
      <p className={`${large ? "text-sm" : "text-xs"} text-[#555]`}>
        Waiting for data...
      </p>
    </div>
  );
}
