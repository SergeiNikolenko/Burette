import { FileBlank } from "./app-icons";

export function FileThumbnailFallback({
  extension,
}: {
  extension: string | null;
}) {
  return (
    <div
      data-slot="file-thumbnail-fallback"
      className="absolute inset-0 flex flex-col items-center justify-center gap-1.5"
    >
      <FileBlank className="size-1/3 opacity-40" aria-hidden />
      {extension ? (
        <span className="max-w-[80%] truncate text-[0.625rem] font-medium tracking-wide uppercase opacity-70">
          {extension}
        </span>
      ) : null}
    </div>
  );
}
