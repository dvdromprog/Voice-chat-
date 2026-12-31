import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Globe,
  Loader2,
  Lock,
} from 'lucide-react';
import type { FileAttachmentMeta, IpfsSettings } from '../types/volna';
import { getFileBlob, getFileBlobByCid, saveFileBlob } from '../lib/db';
import {
  buildIpfsGatewayUrl,
  fetchFromIpfsGateways,
  formatBytes,
} from '../lib/ipfs';

interface MessageAttachmentProps {
  file: FileAttachmentMeta;
  roomId: string;
  ipfsSettings: IpfsSettings;
  progress?: number;
}

function getFileIcon(mimeType: string) {
  if (mimeType.startsWith('image/')) return FileImage;
  if (mimeType.startsWith('audio/')) return FileAudio;
  if (mimeType.startsWith('video/')) return FileVideo;
  if (mimeType.includes('zip') || mimeType.includes('tar') || mimeType.includes('rar')) {
    return FileArchive;
  }
  return FileText;
}

export function MessageAttachment({
  file,
  roomId,
  ipfsSettings,
  progress,
}: MessageAttachmentProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [hasLocalBlob, setHasLocalBlob] = useState(false);
  const [loadingIpfs, setLoadingIpfs] = useState(false);
  const [ipfsError, setIpfsError] = useState<string | null>(null);
  const [copiedCid, setCopiedCid] = useState(false);

  const isImage = file.mimeType.startsWith('image/');
  const isAudio = file.mimeType.startsWith('audio/');
  const isVideo = file.mimeType.startsWith('video/');

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    async function load() {
      let blob = await getFileBlob(file.fileId);
      if (!blob && file.cid) {
        blob = await getFileBlobByCid(file.cid);
      }
      if (!active) return;
      if (blob) {
        setHasLocalBlob(true);
        if (isImage || isAudio || isVideo) {
          createdUrl = URL.createObjectURL(blob);
          setObjectUrl(createdUrl);
        }
      } else {
        setHasLocalBlob(false);
      }
    }
    void load();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [file.fileId, file.cid, isImage, isAudio, isVideo, progress]);

  const handleDownload = async () => {
    setIpfsError(null);
    let blob = await getFileBlob(file.fileId);
    if (!blob && file.cid) {
      blob = await getFileBlobByCid(file.cid);
    }
    if (!blob && file.cid) {
      setLoadingIpfs(true);
      try {
        const res = await fetchFromIpfsGateways(file.cid, ipfsSettings);
        blob = res.blob;
        await saveFileBlob({
          fileId: file.fileId,
          roomId,
          cid: file.cid,
          name: file.name,
          mimeType: res.mimeType || file.mimeType,
          blob,
        });
        setHasLocalBlob(true);
        if ((isImage || isAudio || isVideo) && !objectUrl) {
          setObjectUrl(URL.createObjectURL(blob));
        }
      } catch (err) {
        setIpfsError(err instanceof Error ? err.message : 'Ошибка загрузки IPFS');
        setLoadingIpfs(false);
        return;
      }
      setLoadingIpfs(false);
    }

    if (!blob) {
      setIpfsError('Файл пока недоступен локально. Попробуйте шлюз IPFS.');
      return;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopyCid = async () => {
    if (!file.cid) return;
    try {
      await navigator.clipboard.writeText(file.cid);
      setCopiedCid(true);
      setTimeout(() => setCopiedCid(false), 1600);
    } catch {
      // ignore
    }
  };

  const Icon = getFileIcon(file.mimeType);
  const effectiveProgress = typeof progress === 'number' ? progress : file.transferProgress;
  const showProgress = typeof effectiveProgress === 'number' && effectiveProgress < 100;
  const gatewayHref = file.cid
    ? buildIpfsGatewayUrl(file.cid, file.gatewayUrl || ipfsSettings.gatewayUrl)
    : null;

  return (
    <div className="mt-2 max-w-md rounded-xl border border-white/[0.08] bg-[#151A22] overflow-hidden">
      {isImage && objectUrl && (
        <div className="bg-[#0B0E13] max-h-72 overflow-hidden flex items-center justify-center">
          <img
            src={objectUrl}
            alt={file.name}
            className="max-h-72 w-full object-contain"
            referrerPolicy="no-referrer"
          />
        </div>
      )}

      {isAudio && objectUrl && (
        <div className="px-3 pt-3">
          <audio src={objectUrl} controls preload="metadata" className="w-full h-9" />
        </div>
      )}

      {isVideo && objectUrl && (
        <div className="bg-[#0B0E13]">
          <video
            src={objectUrl}
            controls
            preload="metadata"
            className="max-h-64 w-full"
          />
        </div>
      )}

      <div className="flex items-center gap-3 p-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#1F2632] text-[#9BB6F7]">
          <Icon className="h-5 w-5" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-[#E8EDF4]" title={file.name}>
            {file.name}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#8B95A5] tabular-nums">
            <span>{formatBytes(file.size)}</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              {file.transferMode === 'ipfs' ? (
                <>
                  <Globe className="h-3 w-3 text-[#3B82F6]" />
                  IPFS{file.ipfsPinned ? ' закреплён' : ''}
                </>
              ) : (
                <>
                  <Lock className="h-3 w-3 text-[#22C55E]" />
                  {file.transferMode === 'p2p' ? 'P2P E2EE' : 'Локально'}
                </>
              )}
            </span>
            {hasLocalBlob && (
              <>
                <span aria-hidden="true">·</span>
                <span>В кэше</span>
              </>
            )}
          </div>
          {file.cid && (
            <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-[#6B7687]">
              <span className="truncate max-w-[200px]" title={file.cid}>
                {file.cid.slice(0, 14)}…{file.cid.slice(-6)}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCid()}
                className="inline-flex items-center text-[#8B95A5] hover:text-white transition-colors"
                title="Скопировать IPFS CID"
              >
                {copiedCid ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
              </button>
              {gatewayHref && (
                <a
                  href={gatewayHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center text-[#8B95A5] hover:text-white transition-colors"
                  title="Открыть через IPFS-шлюз"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleDownload()}
          disabled={loadingIpfs}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#1C222D] text-[#E8EDF4] hover:bg-[#262E3D] disabled:opacity-50 transition-colors"
          title={hasLocalBlob ? 'Сохранить файл' : 'Загрузить из IPFS'}
        >
          {loadingIpfs ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </button>
      </div>

      {showProgress && (
        <div className="px-3 pb-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full bg-[#3B82F6] transition-transform origin-left duration-150"
              style={{ transform: `scaleX(${Math.max(0.03, (effectiveProgress || 0) / 100)})` }}
            />
          </div>
          <div className="mt-1 text-[11px] text-[#8B95A5] tabular-nums">
            Передача… {effectiveProgress}%
          </div>
        </div>
      )}

      {ipfsError && (
        <div className="border-t border-white/[0.06] bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
          {ipfsError}
        </div>
      )}
    </div>
  );
}
