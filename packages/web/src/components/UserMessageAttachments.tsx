import { Download, Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import type { ParsedStagedImage } from './ChatMessageContent.js';

export interface LightboxImageTarget {
  src: string;
  downloadUrl: string;
  filename: string;
}

/** Builds the authenticated session upload URL for inline viewing or file download. */
export function sessionUploadUrl(
  sessionId: string,
  stagedId: string,
  opts?: { download?: boolean; filename?: string },
): string {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(stagedId)}`;
  if (!opts?.download) return base;
  const qs = new URLSearchParams({ download: '1' });
  if (opts.filename) qs.set('filename', opts.filename);
  return `${base}?${qs.toString()}`;
}

interface ThumbnailItemProps {
  sessionId: string;
  image: ParsedStagedImage;
  showDownloadLink?: boolean;
  onOpen: (target: LightboxImageTarget) => void;
}

function StagedImageTile({ sessionId, image, showDownloadLink, onOpen }: ThumbnailItemProps) {
  const [failed, setFailed] = useState(false);

  if (!image.stagedId || failed) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-100 px-2.5 py-0.5 text-[10px] font-medium text-stone-600">
        <ImageIcon className="h-3 w-3 shrink-0 text-stone-400" />
        <span className="max-w-[160px] truncate">{image.filename}</span>
      </span>
    );
  }

  const viewUrl = sessionUploadUrl(sessionId, image.stagedId);
  const downloadUrl = sessionUploadUrl(sessionId, image.stagedId, {
    download: true,
    filename: image.filename,
  });

  return (
    <div className="group inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white p-1 shadow-[0_1px_2px_rgba(28,25,23,0.05)]">
      <button
        type="button"
        onClick={() => onOpen({ src: viewUrl, downloadUrl, filename: image.filename })}
        title={`View ${image.filename}`}
        className="flex items-center gap-1.5 text-left focus:outline-none"
      >
        <img
          src={viewUrl}
          alt={image.filename}
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-11 w-11 shrink-0 rounded-md border border-stone-200/80 bg-stone-900 object-cover transition group-hover:opacity-90"
        />
        <span className="max-w-[140px] truncate pr-1 text-[11px] font-medium text-stone-700 group-hover:text-stone-950">
          {image.filename}
        </span>
      </button>
      {showDownloadLink && (
        <a
          href={downloadUrl}
          download={image.filename}
          title={`Download ${image.filename}`}
          aria-label={`Download ${image.filename}`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-stone-400 transition hover:bg-stone-100 hover:text-stone-900"
        >
          <Download className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}

interface UserMessageAttachmentsProps {
  sessionId: string;
  images: readonly ParsedStagedImage[];
  align?: 'start' | 'end';
  showDownloadLink?: boolean;
  onOpenImage: (target: LightboxImageTarget) => void;
}

/**
 * Clickable thumbnail strip for user-attached photos/screenshots and agent `screenshot_page` captures.
 * Clicking any thumbnail opens `ImageLightbox` with zoom + Download.
 */
export function UserMessageAttachments({
  sessionId,
  images,
  align = 'end',
  showDownloadLink = false,
  onOpenImage,
}: UserMessageAttachmentsProps) {
  if (images.length === 0) return null;
  return (
    <div
      className={`flex max-w-full flex-wrap gap-1.5 ${
        align === 'end' ? 'max-w-[85%] justify-end' : 'justify-start'
      }`}
    >
      {images.map((img, idx) => (
        <StagedImageTile
          key={img.stagedId ?? `${img.filename}-${idx}`}
          sessionId={sessionId}
          image={img}
          showDownloadLink={showDownloadLink}
          onOpen={onOpenImage}
        />
      ))}
    </div>
  );
}
