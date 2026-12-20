import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { ShellActions } from "../types";
import type { ViewerDocument } from "../../types";
import { requestViewerAction } from "../../lib/viewer-bridge";
import { runWorkerTask } from "../../lib/molecular-workbench/worker-task";
import type { TrajectoryFrameState } from "../../lib/workbench/source";
import { saveBytes } from "../../lib/workbench/scene-media";
import { clusters, clusterCsv, matrixCsv, medoidXyz, pairTransform, sampleFrames, type RmsdResult, type RmsdScan, type Sample } from "../../lib/workbench/trajectory-rmsd";
import { useCancellableJob } from "./use-workbench-source";
import { Button } from "../ui/button";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { ScrubNumberField } from "../ui/scrub-number-input";
import "./workbench-layout.css";
import "./plots.css";

const groups: Record<string,string> = {auto:"Automatic",ca:"Cα",backbone:"Backbone",heavy:"Heavy · no water",ligand:"Ligands · heavy",selection:"3D selection",all:"All atoms"};
const fits: Record<string,string> = {same:"Fit measured atoms",backbone:"Fit backbone",none:"No fit"};
type Pair = [number,number];
const colors = ["#272455","#254f91","#197d98","#179d91","#65bf72","#c7d653","#ffe478"];

function drawMap(canvas: HTMLCanvasElement, data: RmsdResult) {
  const ctx = canvas.getContext("2d")!, n = data.samples.length;
  const gradient = ctx.createLinearGradient(0,0,256,0);
  colors.forEach((color,i) => gradient.addColorStop(i/(colors.length-1),color));
  ctx.fillStyle = gradient;
  ctx.fillRect(0,0,256,1);
  const lut = ctx.getImageData(0,0,256,1).data;
  const image = ctx.createImageData(n,n);
  data.values.forEach((d,i) => {
    const index = Math.round(255*d/(data.peak || 1))*4;
    image.data.set(lut.subarray(index,index+4),i*4);
  });
  const pixels = document.createElement("canvas");
  pixels.width = pixels.height = n;
  pixels.getContext("2d")!.putImageData(image,0,0);
  ctx.clearRect(0,0,800,800);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,800,800);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(pixels,90,80,620,620);
  ctx.fillStyle = "#182238";
  ctx.font = "30px system-ui";
  ctx.textAlign = "center";
  ctx.fillText(data.scan.label+" · RMSD (Å)",400,45,750);
  for (const i of new Set([0,Math.floor(n/2),n-1])) {
    const position = 620*(i+.5)/n, label = String(data.samples[i].frame+1);
    ctx.fillText(label,90+position,736);
    ctx.fillText(label,45,88+position);
  }
  ctx.fillStyle = gradient;
  ctx.save();
  ctx.translate(166,762);
  ctx.scale(1.8,1);
  ctx.fillRect(0,0,256,16);
  ctx.restore();
  ctx.fillStyle = "#182238";
  ctx.fillText("0",130,780);
  ctx.fillText(data.peak.toFixed(3)+" Å",700,780);
}

export default function TrajectoryRmsdPanel({document: doc,event,actions}: {document:ViewerDocument;event:TrajectoryFrameState;actions:ShellActions}) {
  const [atoms,setAtoms] = useState("auto"), [fit,setFit] = useState("same");
  const [stride,setStride] = useState(Math.ceil(event.frameCount/200));
  const [cutoff,setCutoff] = useState(1), [status,setStatus] = useState("");
  const [data,setData] = useState<RmsdResult|null>(null), [pair,setPair] = useState<Pair|null>(null), [hover,setHover] = useState<Pair|null>(null);
  const canvas = useRef<HTMLCanvasElement>(null), token = useRef("");
  const job = useCancellableJob();
  const call = (mode: string, args: Record<string,unknown> = {}, signal?: AbortSignal) => requestViewerAction(doc.id,{type:"trajectory_rmsd",mode,token:token.current,...args},30000,signal);
  const close = () => {
    if (token.current) void call("close").catch(() => {});
    token.current = "";
  };
  const reset = () => { close(); setHover(null); setPair(null); setData(null); job.setError(null); };
  const compute = async () => {
    reset();
    const result = await job.run("Compute",async signal => {
      const frames = sampleFrames(event.frameCount,stride);
      setStatus("Reading atom groups…");
      const scan = await call("start",{atoms,fit,count:event.frameCount},signal) as RmsdScan;
      signal.throwIfAborted();
      token.current = scan.token;
      scan.label = groups[scan.key]+" · "+fits[fit];
      const samples: Sample[] = [];
      for (let i=0; i<frames.length; i+=16) {
        setStatus(`Reading ${i}/${frames.length} frames…`);
        const batch = frames.slice(i,i+16);
        const page = (await call("sample",{frames:batch},signal)).samples as Sample[];
        if (page.length!==batch.length || page.some((s,j)=>s.frame!==batch[j] || !(s.positions instanceof Float32Array))) throw new Error("Unexpected frame data.");
        samples.push(...page);
      }
      setStatus("Computing pairwise RMSD…");
      const matrix = await runWorkerTask<Pick<RmsdResult,"values"|"farthest"|"peak">,number>(()=>new Worker(new URL("../../lib/workbench/trajectory-rmsd-worker.ts",import.meta.url),{type:"module"}),{scan,samples},
        {signal,onProgress:done=>setStatus(`Computed ${done}/${frames.length} rows…`)});
      return {scan,samples,...matrix};
    });
    if (result) {
      setData(result);
      setCutoff(Math.max(0.001,Number((result.peak/3).toPrecision(2))));
    }
  };
  useEffect(() => () => close(), [doc.id]);
  useEffect(() => { if (data && canvas.current) drawMap(canvas.current,data); },[data]);
  const states = useMemo(()=>data ? clusters(data.values,cutoff) : [],[data,cutoff]);
  const compare = async (indices: Pair|null) => {
    if (!data || job.running) return;
    setPair(null);
    const [i,j] = indices ?? [0,0];
    const ok = await job.run("Compare",signal=>indices ? call("compare",{a:data.samples[i].frame,b:data.samples[j].frame,
      start:event.segmentStartFrame,trace:data.scan.key==="ca",matrix:pairTransform(data,i,j)},signal) : call("clear",{},signal));
    if (ok && indices && i!==j) setPair(indices);
  };
  useEffect(() => {
    if (pair && data && (event.playing || event.frameIndex!==data.samples[pair[0]].frame)) {
      setPair(null);
      void call("clear").catch(()=>{});
    }
  },[event.frameIndex,event.playing,pair,data]);
  const n = data?.samples.length ?? 0;
  const hit = (e:PointerEvent):Pair => {
    const bounds = e.currentTarget.getBoundingClientRect();
    const pos = (fraction:number) => Math.min(n-1,Math.max(0,Math.floor(fraction*n)));
    return [pos((e.clientY-bounds.top)/bounds.height),pos((e.clientX-bounds.left)/bounds.width)];
  };
  const [row,col] = hover ?? pair ?? (data ? data.farthest : [0,0]);
  const frame = (i:number) => {
    if (!data) return "";
    const s = data.samples[i];
    return String(s.frame+1)+(s.time===null ? "" : ` (${s.time.toFixed(2)} ps)`);
  };
  const title = doc.title.replace(/\.[^.]+$/u,"")+"-rmsd";
  return <div className="dock-content workbench-plots">
    <div className="workbench-row">
      <NativeSelect size="sm" aria-label="Measure atoms" disabled={!!job.running} value={atoms} onChange={e=>{reset();setAtoms(e.currentTarget.value);}}>
        {Object.entries(groups).map(([key,value])=><NativeSelectOption key={key} value={key}>{value}</NativeSelectOption>)}
      </NativeSelect>
      <NativeSelect size="sm" aria-label="Fit atoms" disabled={!!job.running} value={fit} onChange={e=>{reset();setFit(e.currentTarget.value);}}>
        {Object.entries(fits).map(([key,value])=><NativeSelectOption key={key} value={key}>{value}</NativeSelectOption>)}
      </NativeSelect>
      <span>Stride</span>
      <ScrubNumberField aria-label="Frame stride" disabled={!!job.running} min={1} max={event.frameCount-1} step={1} value={stride} onValueChange={v=>{reset();setStride(Math.round(v));}}/>
      <span className="workbench-value">{Math.ceil(event.frameCount/stride)} of {event.frameCount} frames</span>
      {job.running==="Compute" ? <><span role="status">{status}</span><Button size="xs" variant="ghost" onClick={job.cancel}>Cancel</Button></> :
        <Button size="xs" variant="outline" disabled={!!job.running} onClick={()=>void compute()}>{data?"Recompute":"Compute matrix"}</Button>}
    </div>
    {job.error && <p className="workbench-error" role="alert">{job.error}</p>}
    {data && <div className="rmsd-layout">
      <div className="rmsd-plot">
        <canvas ref={canvas} width={800} height={800} aria-hidden="true"/>
        <div className="rmsd-grid" role="grid" tabIndex={0} aria-label="RMSD matrix by frame" aria-rowcount={n} aria-colcount={n}
          onPointerMove={e=>setHover(hit(e))} onPointerLeave={()=>setHover(null)} onPointerDown={e=>{if (e.button===0) void compare(hit(e));}}
          onKeyDown={e=>{
            const move = {ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]}[e.key];
            if (move) setHover([Math.min(n-1,Math.max(0,row+move[0])),Math.min(n-1,Math.max(0,col+move[1]))]);
            else if (e.key==="Enter" || e.key===" ") void compare([row,col]);
            else if (e.key==="Escape") void compare(null);
            else return;
            e.preventDefault(); e.stopPropagation();
          }}>
          <span style={{top:`${100*(row+.5)/n}%`}}/><span style={{left:`${100*(col+.5)/n}%`}}/>
        </div>
      </div>
      <section className="rmsd-readout">
        <span className="workbench-value">{data.scan.label} · {data.scan.measure} atoms</span>
        <strong aria-live="polite">{hover?"Frames":pair?"Comparing":"Farthest"} {frame(row)} ↔ {frame(col)} · {data.values[row*n+col].toFixed(3)} Å</strong>
        <div className="workbench-row">
          {pair ? <><Button variant="outline" size="xs" onClick={()=>void compare([pair[1],pair[0]])}>Swap</Button>
            <Button variant="ghost" size="xs" onClick={()=>void compare(null)}>Clear comparison</Button></> :
            <Button variant="outline" size="xs" disabled={!!job.running} onClick={()=>void compare(data.farthest)}>Compare farthest</Button>}
          {job.running==="Compare" && <span role="status">Comparing…</span>}
        </div>
        <div className="workbench-row" title="Greedy clusters around the frame with the most unassigned neighbors within the cutoff. The medoid minimizes the sum of distances to all members.">{states.length} clusters at
          <ScrubNumberField aria-label="Cluster cutoff in angstroms" min={0} max={Math.max(1,data.peak)} step={0.001} value={cutoff} onValueChange={setCutoff}/> Å
        </div>
        <div className="workbench-row">
          Medoid
          <NativeSelect size="sm" aria-label="Cluster medoid" disabled={!!job.running} value={String(states.find(({medoid})=>data.samples[medoid].frame===event.frameIndex)?.medoid ?? -1)}
            onChange={e=>{const i=Number(e.currentTarget.value); void compare([i,i]);}}>
            <NativeSelectOption value="-1" disabled>Choose frame</NativeSelectOption>
            {states.map(({medoid,members})=>
              <NativeSelectOption key={medoid} value={String(medoid)}>{`#${data.samples[medoid].frame+1} · ${members.length}/${n} sampled (${(100*members.length/n).toFixed(1)}%)`}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <div className="workbench-row">
          <Button size="xs" variant="ghost" onClick={()=>void job.run("Export",()=>actions.saveKetcherExportFile({title:title+".csv",extension:"csv",text:matrixCsv(data)}))}>Export CSV</Button>
          <Button size="xs" variant="ghost" onClick={()=>void job.run("Export",()=>actions.saveKetcherExportFile({title:title+"-clusters.csv",extension:"csv",text:clusterCsv(data,states,cutoff)}))}>Clusters CSV</Button>
          <Button size="xs" variant="ghost" title="Export the measured atoms of every representative frame in original coordinates" onClick={()=>void job.run("Export",()=>actions.saveKetcherExportFile({title:title+"-medoids.xyz",extension:"xyz",text:medoidXyz(data,states)}))}>Medoids XYZ</Button>
          <Button size="xs" variant="ghost" onClick={()=>void job.run("Export",()=>saveBytes(title+".png",canvas.current!.toDataURL().split(",")[1],"image/png",{name:"PNG",extensions:["png"]}))}>Export PNG</Button>
        </div>
        <span className="workbench-value">No periodic correction. Use whole, unwrapped molecules.</span>
      </section>
    </div>}
  </div>;
}
