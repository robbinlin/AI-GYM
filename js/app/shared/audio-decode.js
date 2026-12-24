// 讀影片的聲音（解碼一段、取單聲道、判斷有沒有聲音）。平台共用模組：實作在 badminton-auto-observe.js，這裡只重新匯出。
export { decodeSegmentAudio, monoSlice, hasSignal } from '../badminton-auto-observe.js';
