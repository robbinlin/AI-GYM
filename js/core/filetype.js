// 從檔案開頭幾個位元組判斷是哪一種影片容器。只用來把「讀不出來」的原因講清楚，不決定能不能分析。

/**
 * b：檔案開頭至少 12 個位元組（Uint8Array）。
 * 回傳 'mp4'（含 MOV）、'webm'（含 MKV）、'avi'、'flv'、'asf'（WMV）、'mpeg'、'ogg'，認不出來回傳 'unknown'。
 */
export function sniffContainer(b) {
  if (!b || b.length < 12) return 'unknown';
  const s = (i, n) => String.fromCharCode(...b.slice(i, i + n));
  if (['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'pnot'].includes(s(4, 4))) return 'mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'AVI ') return 'avi';
  if (s(0, 3) === 'FLV') return 'flv';
  if (b[0] === 0x30 && b[1] === 0x26 && b[2] === 0xb2 && b[3] === 0x75) return 'asf';
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && (b[3] === 0xba || b[3] === 0xb3)) return 'mpeg';
  if (s(0, 4) === 'OggS') return 'ogg';
  return 'unknown';
}

/** 影片載入失敗時，依容器種類給比較貼切的說明；回傳 null 表示沿用原本的訊息（MP4／MOV／WebM 解不出來，多半是編碼不支援）。 */
export function loadFailureMessage(kind) {
  if (kind === 'unknown') return '這個檔案看起來不是影片，或檔案內容已損壞。請選擇手機拍攝的影片檔（MP4 或 MOV）。';
  const names = { avi: 'AVI', flv: 'FLV', asf: 'WMV', mpeg: 'MPEG', ogg: 'Ogg' };
  if (names[kind]) return `這是 ${names[kind]} 格式的影片，瀏覽器無法播放。請先轉成 MP4（H.264），或用手機內建相機重新錄製。`;
  return null;
}
