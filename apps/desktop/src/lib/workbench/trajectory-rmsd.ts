import { rotationFromCovariance } from "./rigid-rotation";

export type Sample = { frame: number; time: number | null; positions: Float32Array };
export type RmsdScan = { token: string; key: string; count: number; measure: number; elements: string[]; fit: number; label: string; atoms: number; periodic: boolean };
export type FrameSet = { scan: RmsdScan; samples: Sample[] };

export function sampleFrames(count: number, stride: number) {
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(stride) || stride < 1 || count < 2 || stride >= count) throw new Error("Choose a stride that includes at least two frames.");
  const n = Math.ceil(count / stride);
  if (n > 500) throw new Error(`Choose stride ${Math.ceil(count / 500)} or higher (500 sampled frames maximum).`);
  return Array.from({ length: n }, (_, i) => i * stride);
}

function center(p: Float32Array, count: number) {
  const sum = [0,0,0];
  for (let k=0; k<count*3; k+=3) {
    sum[0]+=p[k]; sum[1]+=p[k+1]; sum[2]+=p[k+2];
  }
  return sum.map(x => x/count);
}

export function pairTransform({ samples, scan }: FrameSet, i: number, j: number) {
  if (!scan.fit) return [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const a = samples[i].positions, b = samples[j].positions;
  const ca = center(a,scan.fit), cb = center(b,scan.fit);
  const s = [[0,0,0],[0,0,0],[0,0,0]];
  for (let k=0; k<scan.fit*3; k+=3) {
    const x = a[k]-ca[0], y = a[k+1]-ca[1], z = a[k+2]-ca[2];
    for (let d=0; d<3; d++) {
      const v = b[k+d]-cb[d];
      s[d][0]+=v*x; s[d][1]+=v*y; s[d][2]+=v*z;
    }
  }
  if (scan.fit !== scan.atoms) {
    const norm = s.flat().reduce((v,x) => v+x*x,0);
    const minor = s.some((r,i) => s.some((q,j) => j>i && r.some((v,k) =>
      q.some((w,l) => l>k && Math.abs(v*w-q[k]*r[l]) > norm*1e-10))));
    if (!minor) throw new Error("The fit is degenerate. Select a non-collinear backbone or change the fit.");
  }
  const [x,y,z] = rotationFromCovariance(s);
  const t = [x,y,z].map((r,d) => ca[d] - r[0]*cb[0] - r[1]*cb[1] - r[2]*cb[2]);
  return [x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,...t,1];
}

export function rmsdMatrix(data: FrameSet, progress?: (done: number) => void) {
  const { scan, samples } = data, n = samples.length;
  if (n < 2 || n > 500 || scan.atoms > 10000 || scan.measure < 1 || scan.fit > scan.atoms || scan.measure > scan.atoms ||
      samples.some(s => s.positions.length !== scan.atoms * 3 || !s.positions.every(Number.isFinite))) throw new Error("Invalid frame coordinates or atom counts.");
  const values = new Float64Array(n * n);
  let peak = 0, farthest: [number, number] = [0, 1];
  for (let i = 0; i < n; i++) {
    const a = samples[i].positions;
    for (let j = 0; j < i; j++) {
      const b = samples[j].positions, m = pairTransform(data, i, j);
      let error = 0;
      for (let k = (scan.atoms - scan.measure) * 3; k < a.length; k += 3) {
        for (let d = 0; d < 3; d++) {
          error += (b[k]*m[d] + b[k+1]*m[d+4] + b[k+2]*m[d+8] + m[12+d] - a[k+d]) ** 2;
        }
      }
      const value = Math.sqrt(error / scan.measure);
      if (!Number.isFinite(value)) throw new Error("Invalid frame alignment.");
      values[i*n+j] = values[j*n+i] = value;
      if (value > peak) { peak = value; farthest = [j, i]; }
    }
    if (i % 8 === 0) progress?.(i + 1);
  }
  return { values, peak, farthest };
}

export type RmsdResult = ReturnType<typeof rmsdMatrix> & FrameSet;
export function clusters(values: Float64Array, cutoff: number) {
  if (!Number.isFinite(cutoff) || cutoff < 0) throw new Error("Invalid RMSD cutoff.");
  const n = Math.sqrt(values.length);
  const ids = Array.from({ length: n }, (_, i) => i);
  const within = (i: number, j: number) => values[i*n+j] <= cutoff;
  const counts = ids.map(i => ids.filter(j => within(i,j)).length);
  const remaining = new Set(ids), groups: { members: number[]; medoid: number }[] = [];
  while (remaining.size) {
    const center = [...remaining].reduce((a,b) => counts[b] > counts[a] ? b : a);
    const members = [...remaining].filter(i => within(i, center));
    for (const i of members) remaining.delete(i);
    for (const i of members) for (const j of remaining) if (within(i,j)) counts[j]--;
    const sum = (i: number) => members.reduce((total,j) => total + values[i*n+j],0);
    groups.push({ members, medoid: members.reduce((a,b) => sum(b) < sum(a) ? b : a) });
  }
  return groups;
}

export function matrixCsv({ values, samples, scan }: RmsdResult) {
  const n = samples.length;
  return [`# RMSD (angstrom),${scan.label},${scan.measure} measured,${scan.fit} fitted`,
    ["frame","time_ps",...samples.map(s => s.frame + 1)].join(","),
    ...samples.map((s,i) => [s.frame+1,s.time,...values.subarray(i*n,(i+1)*n)].join(","))].join("\n") + "\n";
}

export function clusterCsv(data: RmsdResult, states: ReturnType<typeof clusters>, cutoff: number) {
  const rows = ["frame,time_ps,cluster,medoid_frame,medoid_distance_A,cluster_sample_count,sampled_fraction,cutoff_A"];
  const n = data.samples.length;
  states.forEach(({members,medoid},i) => {
    for (const j of members) {
      const s = data.samples[j];
      rows.push([s.frame+1,s.time,i+1,data.samples[medoid].frame+1,data.values[j*n+medoid],members.length,members.length/n,cutoff].join(","));
    }
  });
  return rows.join("\n")+"\n";
}

export function medoidXyz({scan,samples}: RmsdResult, states: ReturnType<typeof clusters>) {
  if (scan.measure * states.length > 200000) throw new Error("Export up to 200,000 atoms. Increase the cutoff or select fewer atoms.");
  if (scan.elements.length !== scan.measure || scan.elements.some(e=>!/^[a-zA-Z]{1,3}$/u.test(e))) throw new Error("The measured atoms include unknown elements.");
  const rows: string[] = [];
  for (const [index,{medoid,members}] of states.entries()) {
    const {frame,positions} = samples[medoid];
    rows.push(String(scan.measure), `Cluster ${index+1} | frame ${frame+1} | ${members.length}/${samples.length} sampled | measured atoms, original coordinates (angstrom)`);
    scan.elements.forEach((element,i) => {
      const k = 3*(scan.atoms-scan.measure+i);
      rows.push([element,positions[k],positions[k+1],positions[k+2]].join(" "));
    });
  }
  return rows.join("\n")+"\n";
}
