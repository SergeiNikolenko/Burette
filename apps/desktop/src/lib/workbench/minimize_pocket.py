"""Burette external OpenMM job. Requires a trusted System matching the PDB atom order."""
import argparse
import base64
import hashlib
import json
import math
from pathlib import Path
import tempfile

import openmm as mm
from openmm import unit

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("system_xml", type=Path)
parser.add_argument("--confirm-order", action="store_true", required=True,
                    help="I verified that System particle order matches the prepared PDB exactly.")
args = parser.parse_args()
data = json.loads(base64.b64decode("BURETTE_JOB_BASE64"))
xml = args.system_xml.read_bytes()
system = mm.XmlSerializer.deserialize(xml.decode("utf-8"))
positions = data["positions"]
mobile = set(data["mobile"])
if not isinstance(system, mm.System) or system.getNumParticles() != len(positions):
    parser.error("Provide the matching OpenMM System XML, with exactly one particle per PDB atom.")
if system.getNumConstraints() or system.usesPeriodicBoundaryConditions() or not system.getNumForces():
    parser.error("A parameterized, nonperiodic system with no constraints is required.")
for i in range(len(positions)):
    if system.isVirtualSite(i) or system.getParticleMass(i).value_in_unit(unit.dalton) <= 0:
        parser.error("Virtual or massless sites are not supported.")
    if i not in mobile:
        system.setParticleMass(i, 0 * unit.dalton)

context = mm.Context(system, mm.VerletIntegrator(0.001), mm.Platform.getPlatformByName("CPU"), {"Threads": "1"})
context.setPositions(positions * unit.angstrom)
energy = unit.kilojoule_per_mole
initial = context.getState(energy=True).getPotentialEnergy().value_in_unit(energy)
mm.LocalEnergyMinimizer.minimize(context, tolerance=10, maxIterations=500)
state = context.getState(energy=True, positions=True, forces=True)
final = state.getPotentialEnergy().value_in_unit(energy)
forces = state.getForces().value_in_unit(energy / unit.nanometer)
rms = math.sqrt(sum(f*f for i in mobile for f in forces[i]) / (3 * len(mobile)))
result = [list(p) for p in state.getPositions().value_in_unit(unit.angstrom)]
if final > initial or any(math.dist(p, result[i]) > 1e-6 for i, p in enumerate(positions) if i not in mobile):
    parser.error("Potential energy increased or frozen atoms moved.")
report = json.dumps(dict(job=data["job"], system=hashlib.sha256(xml).hexdigest(), openmm=mm.__version__,
                         initial=initial, final=final, rmsForce=rms, positions=result), allow_nan=False)
path = Path(tempfile.mkdtemp(prefix="pocket-", dir=".")) / "result.json"
with path.open("x", encoding="utf-8") as output:
    output.write(report)
print(f"{initial:.4f} → {final:.4f} kJ/mol. Import {path} into Burette.")
