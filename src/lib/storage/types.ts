export interface UploadedFileMeta {
  originalName: string;
  storedName: string;
  storageKey: string;
  publicUrl: string;
  sizeBytes: number;
  mimeType: string;
}

export interface UploadedFileHead {
  sizeBytes: number;
  mimeType: string;
  etag: string;
  lastModified: Date;
}

export type UploadScope =
  | "notice"
  | "competition"
  | "avatar"
  | "hall_portrait"
  | "experience_cover"
  | "award"
  | "rich_text"
  | "club";

export interface UploadFile {
  name: string;
  type: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface SaveUploadedFileInput {
  file: UploadFile;
  scope: UploadScope;
  competitionId?: string;
  mimeType?: string;
  signal?: AbortSignal;
}
