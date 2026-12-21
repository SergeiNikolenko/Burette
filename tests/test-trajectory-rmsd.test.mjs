import { expect, test } from "bun:test";
import { fixture, closeRuntime } from "./fixtures/retained-trajectory-native.mjs";
import { sampleFrames, rmsdMatrix, clusters, matrixCsv, clusterCsv, medoidXyz, pairTransform } from "../apps/desktop/src/lib/workbench/trajectory-rmsd";

test("BIMP trajectory: match independent SVD reference, leave playback untouched until comparison, and clean up overlays", async () => {
  try {
    const f = await fixture(await Bun.file("samples/structures/demo/bimp.v000.xyz").text());
    const scene = f.scope.BuretteSceneFiles;
    const contours = [];
    const request = (args) => scene.trajectoryMatrix(f.viewer,args,f.execute,(m)=>m,()=>contours.push(scene.hasMatrixOverlay(f.plugin)));
    const scan = await request({ mode:"start", atoms:"auto", fit:"same", count:20 });
    expect([scan.atoms,scan.measure,scan.fit]).toEqual([100,100,100]);
    const call = (mode,args = {}) => request({ mode, token:scan.token,...args });
    const samples = [];
    for (const frames of [sampleFrames(20,1).slice(0,10),sampleFrames(20,1).slice(10)]) {
      samples.push(...(await call("sample",{frames})).samples);
    }
    expect(f.index()).toBe(0);
    const data = { scan,samples };
    const result = rmsdMatrix(data);
    expect(result.peak).toBeCloseTo(0.15809672,6);
    expect(result.values[3*20+14]).toBeCloseTo(0.11066767,6);
    expect(result.values[3*20+14]).toBe(result.values[14*20+3]);
    expect(result.values[21]).toBe(0);
    expect(matrixCsv({...data,...result})).toContain("frame,time_ps,1,2,3");
    const groups = clusters(result.values,0.053);
    expect(groups).toHaveLength(3);
    expect(clusterCsv({...data,...result},groups,0.053).trim().split("\n")).toHaveLength(21);
    expect(medoidXyz({...data,...result},groups).trim().split("\n")).toHaveLength(306);
    const visible = new Set();
    Object.defineProperty(f.plugin,"canvas3d",{value:{add:(repr)=>visible.add(repr),update:repr=>expect(visible.has(repr)).toBe(true),remove:(repr)=>visible.delete(repr)},configurable:true});
    try {
      const [a,b] = result.farthest;
      await call("compare",{a,b,start:0,matrix:pairTransform(data,a,b)});
      expect([f.index(),visible.size]).toEqual([a,1]);
      const [overlay] = visible;
      for (const flat of [true, false, true]) {
        await scene.setMatrixLighting(f.plugin,flat);
        expect(overlay.props.ignoreLight).toBe(flat);
      }
      await call("close");
      expect(contours).toEqual([true,false]);
      expect(visible.size).toBe(0);
      await expect(call("sample",{frames:[0]})).rejects.toThrow("trajectory changed");
    } finally { delete f.plugin.canvas3d; }
  } finally { await closeRuntime(); }
});

test("Fit the scaffold but score ligand displacement, preserve chirality and enforce sampling limits", () => {
  const scan = {token:"t",key:"selection",label:"Ligand",count:2,periodic:false,fit:3,measure:1,atoms:4,elements:["C"]};
  const samples = [[0,0,0,1,0,0,0,1,0,0,0,1],[1,1,1,1,2,1,0,1,1,1,1,0]].map((p,frame)=>({frame,time:null,positions:new Float32Array(p)}));
  expect(rmsdMatrix({scan,samples}).peak).toBeCloseTo(2);
  expect(rmsdMatrix({scan:{...scan,fit:0},samples}).peak).toBeCloseTo(Math.sqrt(3));
  expect(rmsdMatrix({scan:{...scan,fit:4,measure:4},samples}).peak).toBeGreaterThan(0);
  samples[1].positions[11] = 2;
  expect(rmsdMatrix({scan:{...scan,fit:4,measure:4},samples}).peak).toBeCloseTo(0);
  samples[0].positions[7] = 0;
  expect(()=>rmsdMatrix({scan,samples})).toThrow("degenerate");
  samples[0].positions[0] = NaN;
  expect(()=>rmsdMatrix({scan,samples})).toThrow("Invalid frame");
  expect(sampleFrames(10,4)).toEqual([0,4,8]);
  expect(()=>sampleFrames(501,1)).toThrow("500");
  expect(clusters(new Float64Array([0,1,2,8,1,0,1,7,2,1,0,6,8,7,6,0]),1)).toEqual([
    {members:[0,1,2],medoid:1},{members:[3],medoid:3}
  ]);
});
