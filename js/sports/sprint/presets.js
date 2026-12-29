// 短跑 v2：跑道上標準畫線的距離。純資料。規格：docs/sprint/SPEC_V2.md 4.4。
// 只提供距離與放法，點還是使用者點；「自訂」不在清單裡（沒有選預設就是使用者自己填）。分道寬（1.22 m）垂直於跑的方向，不拿來當比例尺。
//
// 【待核對】下面每一個距離都是規劃者寫的「世界田徑規則」數值，現行規則的條號與數值還沒有對過原文（SPEC_V2 15.2）。
// 核對之前不可以在介面寫成「規則規定」；介面用 note 的說法，請使用者自己量過。
//
//   { id, name, marks: [公尺…]（第一個是 0）, place（預設的放法）, places（可以選的放法）, sdM（距離的不確定度，公尺）, note }
//   欄架記號畫在分道線上：兩側的記號都點＝放法 (b)，只點一側＝放法 (c)。
const NOTE = '只適用標準 400 m 跑道；學校操場的畫線可能不準，最好用皮尺量過再用。';
const line = (id, name, m, places = ['b'], extra = '') => ({ id, name, marks: [0, m], place: 'b', places, sdM: 0.02, note: extra + NOTE });
const HURDLE = ['b', 'c'], ONE_SIDE = '欄架記號在分道線上：兩側都點，或只點一側並選「靠鏡頭／遠離鏡頭」。';

export const TRACK_PRESETS = [
  line('start-110h-100', '110 m 欄起跑線 ↔ 100 m 起跑線', 10.00),                      // 待核對
  line('w100h-first', '女子 100 m 欄：起跑線 → 第一欄', 13.00, HURDLE, ONE_SIDE),       // 待核對
  line('w100h-between', '女子 100 m 欄：相鄰兩欄', 8.50, HURDLE, ONE_SIDE),             // 待核對
  line('m110h-first', '男子 110 m 欄：起跑線 → 第一欄', 13.72, HURDLE, ONE_SIDE),       // 待核對
  line('m110h-between', '男子 110 m 欄：相鄰兩欄', 9.14, HURDLE, ONE_SIDE),             // 待核對
  line('relay-4x100', '4×100 m 接力區（兩端的線）', 30.00),                             // 待核對
];
