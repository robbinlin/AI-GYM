// 體能檢測的介面文字與設定定義（純資料；規格第 2、3 節）。
// 用語：「有效」「無效」「嘗試次數」；不用「合格／不合格」「正常／異常」，不做任何臨床判讀。

export const TEST_ORDER = ['sts30', 'tug', 'sls', 'pushup', 'pullup'];
export const TEST_LABEL = { sts30: '椅子坐站', tug: '起身行走', sls: '單腳站立', pushup: '伏地挺身', pullup: '引體向上' };
export const TEST_TITLE = { sts30: '30 秒椅子坐站', tug: '起身行走（計時）', sls: '單腳站立', pushup: '伏地挺身', pullup: '引體向上' };
export const TEST_WHAT = {
  sts30: '30 秒內從椅子站起、坐下的有效次數。',
  tug: '從椅子站起、走到標記、轉身走回來坐下的總時間與各段時間。',
  sls: '單腳站立的秒數與結束原因。',
  pushup: '伏地挺身的有效次數與嘗試次數，每一下的無效原因。',
  pullup: '引體向上的有效次數與嘗試次數，每一下的無效原因。',
};

/** 拍攝指引（規格第 3 節）。 */
export const GUIDE_COMMON = ['手機固定（放腳架或靠著東西），全身入鏡：腳和頭頂上方都要留一點空間。', '畫面裡只有受測者；光線足，不要逆光，不要用超廣角鏡頭。'];
export const GUIDE = {
  sts30: { angle: '正側面最好；斜前方 45° 以內也可以', where: '離 2.5–3.5 公尺，鏡頭在腰的高度', more: ['椅子靠牆、沒有扶手、椅面約 43 公分高；雙手交叉抱胸。', '影片從坐好不動開始，拍到 30 秒結束之後再停。'] },
  tug: { angle: '正側面（鏡頭垂直於行走路線）', where: '離 5–7 公尺；整條路線和椅子都在畫面裡，左右各留半公尺', more: ['地上在椅子前緣與終點（預設 3 公尺）各貼一條膠帶或放標記。', '影片從坐好不動開始，拍到坐回去為止。'] },
  sls: { angle: '正面', where: '離 2–3 公尺，鏡頭在腰到胸的高度', more: ['赤腳或穿平底鞋；影片從雙腳站好開始。', '一次抬一腳，可以連續做幾次。'] },
  pushup: { angle: '正側面', where: '離 2–3 公尺，鏡頭離地 20–40 公分', more: ['頭到腳都在畫面裡；從手臂伸直的撐體姿勢開始。'] },
  pullup: { angle: '正面或背面（看得到雙手與下巴）；側面也可以', where: '離 3–4 公尺，鏡頭在胸的高度', more: ['單槓和懸垂時的腳尖都在畫面裡；從手臂伸直的懸垂開始。'] },
};

/** 每個測驗的設定（規格 2.1）。type：select｜check｜number。 */
export const SETTINGS = {
  common: [
    { name: 'slow', label: '影片速度', type: 'select', def: '1', options: [['1', '一般速度'], ['2', '慢動作 2 倍'], ['4', '慢動作 4 倍'], ['8', '慢動作 8 倍']], help: '用手機「慢動作」模式拍的影片請選對倍率，否則時間會不對。' },
    { name: 'model', label: '姿勢模型', type: 'select', def: 'full', options: [['lite', '快速（舊手機）'], ['full', '標準'], ['heavy', '精準（較慢）']], help: '人在畫面裡很小時，「精準」比較穩，但分析時間約多一倍。' },
  ],
  sts30: [],
  tug: [{ name: 'L', label: '路徑長度（公尺）', type: 'number', def: '3', min: 2, max: 10, step: 0.01, help: '椅子前緣到終點標記的距離。' }],
  sls: [
    { name: 'eyes', label: '眼睛', type: 'select', def: 'open', options: [['open', '睜眼'], ['closed', '閉眼']], help: '只是標籤，寫進結果；影片看不出眼睛有沒有閉上。' },
    { name: 'handsRule', label: '「雙手叉腰」規則', type: 'check', def: false, help: '開啟時，手離開腰超過 0.3 秒就結束計時。' },
    { name: 'limit', label: '時間上限', type: 'select', def: '60', options: [['30', '30 秒'], ['45', '45 秒'], ['60', '60 秒'], ['120', '120 秒']] },
  ],
  pushup: [
    { name: 'knees', label: '姿勢', type: 'select', def: 'no', options: [['no', '標準式'], ['yes', '膝蓋著地']] },
    { name: 'timed', label: '計時方式', type: 'select', def: 'no', options: [['no', '不限時'], ['yes', '60 秒']] },
  ],
  pullup: [{ name: 'view', label: '拍攝方向', type: 'select', def: 'auto', options: [['auto', '自動判斷'], ['front', '正面（看得到臉）'], ['back', '背面'], ['side', '側面']], help: '背面拍時看不到下巴，只算次數。自動判斷不一定分得出正面或背面，背面拍請選「背面」。' }],
};
export function defaultSettings(test) {
  const out = {};
  for (const s of [...SETTINGS.common, ...(SETTINGS[test] || [])]) out[s.name] = s.def;
  return out;
}

/** 結果頁的固定說明（規格第 1、2.3、5 節的限制）。 */
export const NOTES = {
  all: '這裡只給量到的數字、量法與限制，不是醫療或臨床判讀。常模因族群與測驗手冊而異，請對照你使用的手冊。',
  timer: '起點是從影片裡的動作判斷的，和聽口令按碼表的結果會差零點幾秒。',
  sts30: '「最後一下」：30 秒到的那一刻已經站起超過一半，依一般的測驗手冊算一次。',
  tug: '「有沒有走到」與步行速度只用合成資料驗證過（公開影片都沒有距離標記）。',
  sls: '「身體晃動」是兩肩中點左右位置的變化，不是重心軌跡，不能和測力板的數字比較，只適合比較同一個人、同樣拍法的前後變化。',
  pullup: '抬頭硬把下巴伸過槓，用關節點的方法仍會算有效——這是這個方法的限制。',
  pushup: '手肘角是畫面上的 2D 角度；請從正側面拍，斜拍時角度會偏。',
};
/** 只給數字時的說明：怎麼算一次嘗試（不談有效與否）。 */
export const ATTEMPT_EXPLAIN = {
  pushup: '從手臂撐直開始，手肘彎到 130° 以下、再推回 140° 以上，算一次嘗試。影片開頭已經在下降、或結束時還沒推回來的那一下不算。',
  pullup: '從手臂伸直的懸垂開始，肩上升超過身高的 10% 再降回，算一次嘗試。影片結束時還在上面的那一下不算。',
  sts30: '從坐著站起到髖的高度超過站姿的 60%，算一次嘗試。',
};
/** 只給數字時取代 NOTES.all：次數是嘗試次數，不是測驗成績，不能和常模比較。 */
export const NOTES_NUMBERS = '這裡的次數是「嘗試次數」：每一下有沒有做到位沒有判定，所以不是測驗成績，請不要拿去和常模表比較。這不是醫療或臨床判讀。';
/** 依上線分級的測驗說明（首頁）：只給數字時不說「有效次數」「無效原因」。 */
export const TEST_WHAT_NUMBERS = {
  pushup: '伏地挺身的嘗試次數（每一下有沒有做到位目前不判定）。',
  pullup: '引體向上的嘗試次數（下巴有沒有過槓目前不判定）。',
  sts30: '30 秒內從椅子站起的嘗試次數。',
};
export const NO_MODEL = '體能檢測需要姿勢模型。請先在上面的「姿勢模型」卡片載入模型檔，再選影片。';
