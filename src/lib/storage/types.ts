export interface UploadedFileMeta {
  originalName: string;
  storedName: string;
  storageKey: string;
  publicUrl: string;
  sizeBytes: number;
  mimeType: string;
}

export type UploadScope =
  | "notice"
  | "competition"
  | "avatar"
  | "experience_cover"
  | "award"
  | "rich_text"
  | "club";

export interface SaveUploadedFileInput {
  file: File;
  scope: UploadScope;
  competitionId?: string;
  mimeType?: string;
}
