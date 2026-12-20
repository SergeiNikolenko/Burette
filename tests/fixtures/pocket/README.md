# Pocket round-trip control

This six-atom synthetic system uses independent harmonic external forces. It tests
selection and coordinate transfer, not physical ligand energetics. The incomplete
residues are labels for exercising the PDB selector, not a prepared protein.

Open control.pdb, choose Compute → Minimize pocket, keep LIG B:101 and 5 Å, and
export the job. With OpenMM 8 installed, run the exported script alongside the
fixture System: `python minimize.py system.xml --confirm-order`. Import the new
result.json or the checked-in OpenMM 8.6.1 control. Four particles are mobile;
the distant GLY and nearby water stay fixed. Moving both ligand atoms by −0.5 Å
in x lowers the potential from 250 to 0 kJ/mol. Open a copy; both tabs must remain.
