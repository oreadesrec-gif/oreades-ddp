import type { SourceDesc } from './source';
import type { Analysis } from './analysis';

export interface TrackIndex { index: number; frame: number }

export interface Track {
  number: number;
  title?: string;
  performer?: string;
  songwriter?: string;
  composer?: string;
  arranger?: string;
  message?: string;
  isrc?: string;
  /** Timeline frame of INDEX 00 (pause start), if the track has one. */
  index0?: number;
  /** Timeline frame of INDEX 01. */
  index1: number;
  /** Timeline frame where the track ends (next INDEX 01, or lead-out). */
  end: number;
  /** Pause length in sample frames as declared by the PQ sheet. */
  pregapFrames: number;
  indexes: TrackIndex[];
  preEmphasis: boolean;
  copyPermitted: boolean;
}

export interface AlbumInfo {
  title?: string;
  performer?: string;
  songwriter?: string;
  composer?: string;
  arranger?: string;
  message?: string;
  genre?: string;
  discId?: string;
  upc?: string;
}

export interface DdpFileEntry { name: string; size: number; role: string }

export interface DdpChecksum { file: string; expected: string; actual?: string; ok?: boolean }

export interface DdpInfo {
  level: string;
  ddpidUpc?: string;
  masterId?: string;
  pqUpc?: string;
  cdTextUpc?: string;
  imageSectors: number;
  declaredSectors?: number;
  leadOutSectors?: number;
  /** Absolute time (in CD sectors) of the first sector stored in the image. */
  imageStartSector: number;
  hasPq: boolean;
  hasCdText: boolean;
  cdTextCrcErrors: number;
  cdTextPacks: number;
  cdTextLanguageBlocks: number;
  files: DdpFileEntry[];
  /** Files referenced by DDPMS that were not found in the import. */
  missingFiles: string[];
  /** Structural problems found while parsing. */
  problems: string[];
  pq: PqEntry[];
  checksums: DdpChecksum[];
  imageByteRemainder: number;
}

export interface PqEntry {
  track: string;
  index: number;
  /** Absolute time in CD sectors (1/75 s). */
  sector: number;
  control: number;
  isrc?: string;
  upc?: string;
}

export interface FileInfo {
  container: string;
  codec: string;
  size: number;
  tags: Record<string, string>;
}

export interface Master {
  id: string;
  name: string;
  kind: 'ddp' | 'file';
  source: SourceDesc;
  tracks: Track[];
  album: AlbumInfo;
  ddp?: DdpInfo;
  file?: FileInfo;
  analysis?: Analysis;
  analysisProgress?: number;
  analysisError?: string;
}
