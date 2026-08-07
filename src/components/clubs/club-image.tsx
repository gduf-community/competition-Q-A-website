import Image from "next/image";

import { cn } from "@/lib/utils";

interface ClubImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  sizes?: string;
  fallbackClassName?: string;
}

function isExternalUrl(src: string) {
  return src.startsWith("http://") || src.startsWith("https://");
}

/** 用于社团封面 / 内容封面等展示位，兼容站内上传路由与外部 https 链接。 */
export function ClubImage({
  src,
  alt,
  className,
  sizes = "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw",
  fallbackClassName,
}: ClubImageProps) {
  if (!src) {
    return (
      <div
        className={cn(
          "flex size-full items-center justify-center bg-muted/40 text-xs text-muted-foreground",
          fallbackClassName,
        )}
      >
        暂无封面图
      </div>
    );
  }

  const isDynamicUploadRoute =
    src.startsWith("/api/uploads?") || src.includes("/api/uploads?");
  const isExternal = isExternalUrl(src);

  return (
    <Image
      src={src}
      alt={alt}
      fill
      unoptimized={isDynamicUploadRoute || isExternal}
      loading="lazy"
      quality={70}
      sizes={sizes}
      className={cn("object-cover", className)}
    />
  );
}
