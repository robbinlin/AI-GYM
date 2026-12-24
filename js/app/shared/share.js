// 存檔與分享。平台共用模組：實作在羽球的分享相關檔案，這裡只重新匯出（原檔不搬、不改名）。
//   saveBlob(getDownloads, filename, blob, host?) → 'saved'｜'downloaded'｜'declined'
//   cardBlob(canvas) → Promise<Blob>（PNG）
//   canShareFile(file)、shareFile(file, title)：系統分享
//   saveFile(getDownloads, filename, text, type, onText) → 'saved'｜'downloaded'｜'text'｜'declined'
//   exportSupport()、recordRange(o)：把畫面錄成影片
export { saveBlob, cardBlob, canShareFile, shareFile } from '../badminton-share-card.js';
export { saveFile } from '../badminton-dom.js';
export { exportSupport, recordRange } from '../badminton-share-export.js';
