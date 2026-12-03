import type { NamedBlob } from '../core/ddp';

export const named = (files: Iterable<File>): NamedBlob[] =>
  [...files].map((f) => ({ name: (f as any).webkitRelativePath || f.name, blob: f }));

export const canPickFolder = typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input') && !/iPhone|iPad|Android/i.test(navigator.userAgent);
