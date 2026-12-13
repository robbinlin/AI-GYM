#!/bin/sh
# 平行跑所有合成條件，再合併成 tests/synth_report.json
cd "$(dirname "$0")/.." || exit 1
rm -f tests/.synth_part_*.json
seq 0 15 | xargs -P 4 -I{} node tests/run_synth.mjs --only {} "$@"
node -e "
const fs=require('fs');const r=[];for(let i=0;i<=15;i++){const f='tests/.synth_part_'+i+'.json';if(fs.existsSync(f)){r.push(JSON.parse(fs.readFileSync(f)));fs.unlinkSync(f);}}
fs.writeFileSync('tests/synth_report.json',JSON.stringify({generatedAt:new Date().toISOString(),results:r},null,2));
console.log('conditions:',r.length);
"
