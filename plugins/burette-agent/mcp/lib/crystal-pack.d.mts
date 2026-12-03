export interface PackedCifResult {
  text: string;
  operators: number;
  sites: number;
  atoms: number;
  spaceGroup: string | null;
}

export function parseCif(text: string): {
  tags: Map<string, string>;
  loops: Array<{ header: string[]; rows: string[][] }>;
};

export function parseSymmetryOperator(operatorText: string): number[][] | null;

export function packSmallMoleculeCif(text: string): PackedCifResult | null;

