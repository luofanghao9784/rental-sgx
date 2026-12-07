'use client';

import React, { useRef, useState } from 'react';
import QRCode from 'qrcode';
import { ImagePlus, Mic, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useSessionRequest } from '@/lib/use-session-request';

export interface QftAttachmentValue {
  url: string;
  name: string;
}

interface QftAttachmentUploaderProps {
  roomId: string;
  spaceTag: string;
  value: QftAttachmentValue[];
  onChange: (next: QftAttachmentValue[]) => void;
  mode?: 'IMAGE' | 'AUDIO';
  maxCount?: number;
  maxBytes?: number;
  showLimits?: boolean;
  enableQr?: boolean;
  disabled?: boolean;
}

interface UploadedAttachment {
  id: string;
  url: string;
  fileName: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('无法读取文件内容'));
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif']);

export function QftAttachmentUploader({
  roomId,
  spaceTag,
  value,
  onChange,
  mode = 'IMAGE',
  maxCount,
  maxBytes = 10 * 1024 * 1024,
  showLimits = false,
  enableQr = false,
  disabled = false,
}: QftAttachmentUploaderProps) {
  const apiRequest = useSessionRequest();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [qr, setQr] = useState<{ svg: string; uploadPath: string; loading: boolean; error: string | null }>({
    svg: '',
    uploadPath: '',
    loading: false,
    error: null,
  });

  const uploadFiles = async (files: File[]) => {
    if (disabled || files.length === 0) return;
    setError(null);
    if (maxCount && value.length + files.length > maxCount) {
      setError(`最多上传 ${maxCount} 张`);
      return;
    }
    setUploading(true);
    try {
      const next = [...value];
      for (const file of files) {
        const validType = mode === 'AUDIO' ? file.type.startsWith('audio/') : IMAGE_MIMES.has(file.type);
        if (!validType) {
          throw new Error(mode === 'AUDIO' ? `录音「${file.name}」格式不支持` : `图片「${file.name}」仅支持 png、jpg、GIF 格式`);
        }
        if (file.size === 0 || file.size > maxBytes) {
          throw new Error(`文件「${file.name}」不能为空且不可超过 ${Math.round(maxBytes / 1024 / 1024)}M`);
        }
        const dataBase64 = await readFileAsDataUrl(file);
        const res = await apiRequest<UploadedAttachment>(`/api/v1/rooms/${roomId}/media`, {
          method: 'POST',
          body: {
            mediaCategory: 'ATTACHMENT',
            spaceTag,
            fileName: file.name || `${spaceTag}-${Date.now()}`,
            mimeType: file.type,
            dataBase64,
          },
        });
        next.push({ url: res.data.url, name: res.data.fileName });
      }
      onChange(next);
    } catch (err) {
      setError((err as Error).message || '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const refreshAttachments = async () => {
    setError(null);
    try {
      const res = await apiRequest<UploadedAttachment[]>(
        `/api/v1/rooms/${roomId}/attachments?spaceTag=${encodeURIComponent(spaceTag)}`,
      );
      const merged = [...value];
      const exists = new Set(merged.map((item) => item.url));
      for (const item of res.data) {
        if (!exists.has(item.url)) {
          merged.push({ url: item.url, name: item.fileName });
          exists.add(item.url);
        }
      }
      onChange(merged);
    } catch (err) {
      setError((err as Error).message || '刷新附件失败');
    }
  };

  const generateQr = async () => {
    setQr((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await apiRequest<{ uploadPath: string }>(`/api/v1/rooms/${roomId}/media/qr-token`, {
        method: 'POST',
        body: { mediaCategory: 'ATTACHMENT', spaceTag },
      });
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const svg = await QRCode.toString(`${origin}${res.data.uploadPath}`, {
        type: 'svg',
        margin: 1,
        width: 96,
        color: { dark: '#1d2129', light: '#ffffff' },
      });
      setQr({ svg, uploadPath: res.data.uploadPath, loading: false, error: null });
    } catch (err) {
      setQr((prev) => ({ ...prev, loading: false, error: (err as Error).message || '生成二维码失败' }));
    }
  };

  const removeAt = (index: number) => {
    onChange(value.filter((_, idx) => idx !== index));
  };

  return (
    <div
      className="space-y-2"
      data-qft-attachment-uploader={mode}
      onPaste={(event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length > 0) {
          event.preventDefault();
          void uploadFiles(files);
        }
      }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple={mode === 'IMAGE'}
        accept={mode === 'AUDIO' ? 'audio/*' : 'image/png,image/jpeg,image/gif'}
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          void uploadFiles(files);
        }}
      />
      {mode === 'AUDIO' ? (
        <button
          type="button"
          disabled={disabled || uploading}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-[8px] border border-dashed border-mw-border bg-mw-surfaceSubtle px-3 py-2 text-[12px] text-mw-cobalt hover:border-mw-cobalt disabled:opacity-50"
        >
          <Mic className="h-3.5 w-3.5" />
          {uploading ? '上传中…' : '点击上传录音'}
        </button>
      ) : (
        <div className="flex flex-wrap items-start gap-2">
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) {
                event.preventDefault();
                setDragOver(true);
              }
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              setDragOver(false);
              event.preventDefault();
              if (event.dataTransfer.files.length > 0) void uploadFiles(Array.from(event.dataTransfer.files));
            }}
            className={`flex h-[104px] w-[126px] flex-col items-center justify-center rounded-[8px] border border-dashed px-2 text-center text-[11.5px] ${
              dragOver ? 'border-mw-cobalt bg-mw-selectedBg' : 'border-mw-border bg-mw-surfaceSubtle'
            } disabled:opacity-50`}
          >
            <ImagePlus className="mb-1 h-4 w-4 text-mw-cobalt" />
            <span className="font-medium text-mw-ink">点击上传</span>
            <span className="text-mw-ink3">拖拽 / 复制上传</span>
          </button>
          {enableQr && (
            <div className="w-[190px] rounded-[8px] border border-mw-border bg-mw-surfaceSubtle p-2 text-[11px]">
              <div className="flex items-center gap-2">
                <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded border border-mw-line bg-white">
                  {qr.svg ? (
                    <div className="h-full w-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                  ) : (
                    <button type="button" onClick={() => void generateQr()} className="px-1 text-[10px] text-mw-cobalt">
                      {qr.loading ? '生成中…' : '生成二维码'}
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  <div className="font-semibold text-mw-ink">扫码微信上传</div>
                  <button
                    type="button"
                    onClick={() => void refreshAttachments()}
                    className="inline-flex items-center gap-0.5 text-mw-ink2 hover:text-mw-ink"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    刷新附件
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {showLimits && (
        <p className="text-[11px] text-mw-ink3">最多上传30张，支持png、jpg、GIF格式，每张不超过5M</p>
      )}
      {error && <p className="text-[11px] text-mw-dangerInk">{error}</p>}
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {value.map((item, index) => (
            <li key={`${item.url}-${index}`} className="relative rounded-[8px] border border-mw-line bg-white p-1">
              {mode === 'AUDIO' ? (
                <span className="inline-flex max-w-[180px] items-center gap-1 truncate px-1 text-[11px] text-mw-ink2">
                  <Upload className="h-3 w-3 shrink-0" />
                  {item.name}
                </span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.url} alt={item.name} className="h-12 w-16 rounded object-cover" />
              )}
              <button
                type="button"
                aria-label={`移除 ${item.name}`}
                onClick={() => removeAt(index)}
                className="absolute -right-1 -top-1 rounded-full bg-mw-dangerInk p-0.5 text-white"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}