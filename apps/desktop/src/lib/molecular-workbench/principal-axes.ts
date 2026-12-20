import { atomicNumber } from "./elements";
import { symmetricEigen } from "./normal-modes";
import type { MolecularAtom, Vec3 } from "./types";

const weights = [1.008,4.0026,6.94,9.0122,10.81,12.011,14.007,15.999,18.998,20.18,22.99,24.305,26.982,28.085,30.974,32.06,35.45,39.948,39.098,40.078,44.956,47.867,50.942,51.996,54.938,55.845,58.933,58.693,63.546,65.38,69.723,72.63,74.922,78.971,79.904,83.798,85.468,87.62,88.906,91.224,92.906,95.95,98,101.07,102.91,106.42,107.87,112.41,114.82,118.71,121.76,127.6,126.9,131.29,132.91,137.33,138.91,140.12,140.91,144.24,145,150.36,151.96,157.25,158.93,162.5,164.93,167.26,168.93,173.05,174.97,178.49,180.95,183.84,186.21,190.23,192.22,195.08,196.97,200.59,204.38,207.2,208.98,209,210,222,223,226,227,232.04,231.04,238.03,237,244,243,247,247,251,252,257,258,259,266,267,268,269,270,269,278,281,282,285,286,289,290,293,294,294];
const dot = (a: Vec3,b: Vec3) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];

export function principalAxes(atoms: (MolecularAtom & {isotope?: number | null})[], geometric = false) {
  if (atoms.length < 2) throw new Error("Choose at least two atoms.");
  const center: Vec3 = [0,0,0];
  let sum = 0;
  const masses = atoms.map(({element,isotope,x,y,z})=>{
    if (![x,y,z].every(Number.isFinite)) throw new Error("Invalid atomic position.");
    const mass = geometric ? 1 : isotope || (element === "D" ? 2.014 : element === "T" ? 3.016 : weights[atomicNumber(element)-1]);
    center[0]+=x*mass; center[1]+=y*mass; center[2]+=z*mass;
    sum+=mass;
    return mass;
  });
  for(let k=0;k<3;k++) center[k]/=sum;
  const inertia = new Float64Array(9);
  const points = atoms.map(({x,y,z},i)=>{
    const p: Vec3=[x-center[0],y-center[1],z-center[2]];
    const r2=dot(p,p);
    for(let j=0;j<3;j++) for(let k=0;k<3;k++) inertia[j*3+k]+=masses[i]*((j===k?r2:0)-p[j]*p[k]);
    return p;
  });
  const {values,vectors}=symmetricEigen(inertia,3);
  if (!(values[2]>1e-12)) throw new Error("The atoms have no spatial extent.");
  function axis(k:number):Vec3 {
    const v:Vec3=[vectors[k],vectors[k+3],vectors[k+6]];
    let sign=0;
    for(const point of points) {
      const projection=dot(point,v);
      if(Math.abs(projection)>Math.abs(sign)+1e-9) sign=projection;
    }
    return sign<0?[-v[0],-v[1],-v[2]]:v;
  }
  const a=axis(0), b=axis(1);
  const c:Vec3=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  return {axes:[a,b,c],moments:values,coordinates:points.map((p):Vec3=>[dot(p,a),dot(p,b),dot(p,c)])};
}
