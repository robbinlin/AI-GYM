// 高爾夫的介面入口（規格 docs/swing-sports/SPEC.md 9.7）。流程與結果頁共用 swing-sport.js／swing-result.js。
import { createSwingSport } from './swing-sport.js';
import { analyzeGolf, golfCsv, EVENTS, VIEWS, ALGO, MANUAL_EVENTS } from '../sports/golf/session.js';
import { METRICS } from '../sports/golf/metrics.js';
import { demoGolfRaw } from '../sports/golf/demo.js';
import { findSwings } from '../sports/golf/swing.js';
import { buildSwingSeries } from '../sports/swing/series.js';
import { bodyScale } from '../sports/swing/plane.js';
import { handFn, speed2 } from '../sports/swing/events.js';
import { JUDGE_MODE } from '../sports/golf/diagnose.js';
import { attachGolfView } from './golf-view.js';

const def = {
  title: '高爾夫揮桿', label: '揮桿', metrics: METRICS, events: EVENTS, views: VIEWS, mainEvent: 'IMP', maxReps: 10,
  manualEvents: MANUAL_EVENTS, manualMinFps: 60, manualNote: '起桿要人看過才算（自動找的起桿在實拍影片上誤差太大）：找到桿頭剛開始往後移動的那一格，按「確認是這一格」，這一次的上桿時間與節奏才會算出來。',
  csv: golfCsv, noRepMsg: '找不到揮桿。請確認拍攝角度、影片速度（慢動作倍率）有選對，而且從準備到收桿都在畫面裡。',
  noteText: { noAddress: '找不到靜止的準備姿勢' },
  chartTitle: '手速與事件',
  chartSeries: (S, r) => {
    const U = bodyScale(S, { prefer: 'B' }).U, v = speed2(S, handFn(S, 'two'), U);
    const a = Math.max(0, r.a), b = Math.min(S.n - 1, r.b), x = [], y = [];
    for (let i = a; i <= b; i++) { x.push(S.t0 + i / S.fps); y.push(v[i]); }
    return { series: [{ name: '手速', color: getComputedStyle(document.documentElement).getPropertyValue('--coral').trim() || '#FF7A59', x, y }], unit: '身高／秒' };
  },
  methodText: (res) => [
    `版本 ${ALGO}，判定模式「${JUDGE_MODE === 'number' ? '只顯示數字' : '判定'}」。沒有偵測球桿與球：擊球時刻是從「手回到準備位置」推估的（正面看手的左右位置越過準備時的位置；後方看手離準備位置最近的那一格），標「估計」。`,
    '準備：揮桿前手幾乎不動（0.2 秒的位移換算 < 0.05 身高／秒）、持續 0.4 秒以上的最後一段。起桿：手離開準備位置的距離在剛起桿時大約和時間的平方成正比，取離開了一小段（抖動的 4 倍到 0.06 身高）的那幾格配一條線、往回推到距離 0 的時刻；± 值包含這個外插的不確定。起桿很慢，自動找的在實拍上不準，要人確認（見下）。上桿頂點：手停下來、開始往回揮的那一刻（手的速度投影到停之前的移動方向，找它由正轉負的時刻）。後方視角的起桿、頂點、收桿改用 3D 手的位置與速度，因為那時手主要是朝鏡頭或遠離鏡頭移動。',
    '節奏＝上桿時間 ÷ 下桿時間，不受慢動作倍率影響；上桿、下桿的秒數會（倍率選錯就錯）。在公開影片上，自動找的起桿和人看的差了 2–13 格（30 fps），所以起桿要在逐格檢視手動確認，確認之後才算上桿時間與節奏。每秒 60 格以下的影片下桿只有 7–9 格、頂點差 1–4 格，下桿時間會差 50–160 毫秒，所以上桿時間、下桿時間、節奏都要每秒 60 格以上才給數字。',
    '轉肩、轉髖（正面）：準備時肩線（髖線）在畫面平面內，轉動後畫面上的寬度變成 cos(轉角) 倍，用 acos 換回角度，並用軀幹長的上下分量修正人離鏡頭的遠近。小於 25° 時太不準，只寫「小於 25°」。和 3D 估計差超過 30° 時不給數字。',
    '位移類（頭、骨盆）都除以身高像素（腳踝到頭的肢段長度相加），單位是「倍身高」；填了身高才會換算成約略的公分。鏡頭在動而且背景的位移量得準時，先扣掉背景位移再算（信心最多「中」）；量不準時不給數字。',
    '量不到的：球桿的一切（桿頭速度、桿面、揮桿平面、桿身前傾）、手腕角度、重心與壓力的轉移、真正的 X-factor 與下桿初期的變化、球的飛行。',
    '3D 人形用的是模型推估的 3D 座標（深度是推估的），用來看形狀，不拿來量角度。示意球桿是從雙手中點沿兩隻前臂的平均方向畫一支 1 公尺的虛線，不是偵測到的，任何數字都不用它。',
    '下桿的動力鏈：上桿頂點到估計擊球之間，骨盆與軀幹（左右髖、左右肩連線在水平面上的朝向）轉得最快、引導手的上臂轉得最快、引導手的手腕移動得最快的時刻；峰值時刻的誤差約 ±1 格，每秒不到 120 格不列順序，相隔不到 2 格的兩段標「分不出先後」。手的峰值速度＝手腕的 3D 速度峰值 × 身高 ÷ 模型裡的身高，± 由比例尺（±5 %）、深度與平滑（約 ±10 %）、身高（±1 公分）傳遞，不是桿頭速度。骨盆與軀幹的角速度、下桿初期分離角的再增加量程式有算，但沒有辦法檢查，不顯示。',
    '頭部位移的約略公分數＝倍身高 × 你填的身高，± 由該項的量測雜訊、身高 ±1 公分、身高像素兩種算法的差傳遞；誤差超過數值的 30 % 時寫「這支影片估不準」。紀錄只存在這台裝置；兩次對照的結論只有「數字變大、數字變小、差不多、無法判定」。',
    `這一段影片：視角 ${res.view.declared === 'side' ? '後方沿目標線' : '正面'}，身高像素 ${Math.round(res.U || 0)} px，人約佔畫面高度的 ${Math.round((res.quality.sizeFrac || 0) * 100)}%。`,
  ],
};

export function createSport(ctx) {
  return createSwingSport(ctx, {
    id: 'golf', title: '高爾夫揮桿', label: '揮桿', views: VIEWS, def,
    analyze: (raw, opts) => analyzeGolf(raw, opts),
    demoRaw: (st) => demoGolfRaw(st.view === 'side' ? 'side' : 'front'),
    detect: (raw30, st) => {
      const S = buildSwingSeries(raw30);
      if (!S.n) return [];
      const U = bodyScale(S, { prefer: 'B' }).U;
      return findSwings(S, { U, declared: st.view, hand: st.hand || null }).reps.map(r => r.events.IMP?.t).filter(Number.isFinite);
    },
    window: () => ({ pre: 3.0, post: 1.0 }),
    tips: ['正面：站在球員正對面（胸口朝鏡頭），鏡頭垂直於目標線。後方沿目標線：站在球員手的後方，沿目標線往目標看。', '從準備姿勢停一下開始拍，拍到收桿結束。'],
    attach: (o) => attachGolfView(o),
    homeNote: (st) => (st.view === 'side' ? '後方沿目標線量：節奏、準備時的軀幹前傾與膝蓋、前傾的變化、骨盆與頭往球的方向移動。' : '正面量：節奏、頭與骨盆的左右移動、轉肩與轉髖（估計）、擊球時軀幹側傾。'),
  });
}
