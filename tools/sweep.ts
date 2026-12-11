// One-axis sweep (research only): each value of each axis is run on the real 6-hour slices and on
// bootstrap windows from each contiguous half, so a value is kept only where its neighbours hold up
// too (a plateau), and judged by worst window, p10 and max drawdown before the mean.
//
//   node tools/sweep.ts <kit dir> '<base overrides json>' '{"harvestAt":[1.4,1.6,1.8]}' [--boot=20]
//   An axis may name a rung field as "rungs.<i>.<field>".

import { fmtSummary, loadLab, run, summarize } from './lab.ts';
import { PARAMS } from '../params.ts';
import type { RelayParams } from '../src/relay.ts';

const [kit, baseJson, axesJson] = process.argv.slice(2);
if (kit === undefined || axesJson === undefined) {
  console.error("usage: node tools/sweep.ts <kit dir> '<base json>' '<axes json>' [--boot=20]");
  process.exit(2);
}
const boot = Number(process.argv.find((a) => a.startsWith('--boot='))?.split('=')[1] ?? 20);
const lab = await loadLab(kit, boot, 'both');
const base: RelayParams = { ...PARAMS, ...JSON.parse(baseJson!) };
const axes: Record<string, unknown[]> = JSON.parse(axesJson);

function withValue(p: RelayParams, key: string, v: unknown): RelayParams {
  const q: RelayParams = structuredClone(p);
  const path = key.split('.');
  let o: any = q;
  for (const k of path.slice(0, -1)) o = o[k];
  o[path[path.length - 1]!] = v;
  return q;
}

for (const [key, values] of Object.entries(axes)) {
  for (const v of values) {
    const s = summarize(run(lab, withValue(base, key, v)));
    console.log(`${key}=${JSON.stringify(v).padEnd(8)} ${fmtSummary(s)}`);
  }
}
