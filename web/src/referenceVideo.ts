export interface VideoInfo {
  duration: number;
  width: number;
  height: number;
  has_audio: boolean;
}
export interface ArchivedVideo extends VideoInfo {
  id: string;
  url: string;
  size: number;
}
