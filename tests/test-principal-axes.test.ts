import { expect, test } from "bun:test";
import { principalAxes } from "../apps/desktop/src/lib/molecular-workbench/principal-axes";
test("a translated linear molecule has equal transverse moments", () => {
  const { coordinates, moments } = principalAxes(
    ["O", "C", "O"].map((element, i) => ({ element, x: 2, y: 4 + i, z: 9 })),
  );
  expect(moments[0]).toBeCloseTo(0, 9);
  expect(moments[1]).toBeCloseTo(31.998, 8);
  expect(moments[2]).toBeCloseTo(moments[1], 9);
  expect(coordinates[0][0]).toBeCloseTo(1, 9);
});
test("a chiral frame stays right-handed and stable", () => {
  const atoms = ["C", "Cl", "F", "Br"].map((element, i) => ({
    element,
    x: +(i === 1),
    y: +(i === 2),
    z: +(i === 3),
  }));
  const {
    coordinates,
    axes: [a, b, c],
  } = principalAxes(atoms);
  expect(
    a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]),
  ).toBeCloseTo(1, 9);
  const again = principalAxes(
    coordinates.map(([x, y, z], i) => ({ element: atoms[i].element, x, y, z })),
  );
  coordinates.flat().forEach((x, i) => expect(again.coordinates.flat()[i]).toBeCloseTo(x, 8));
});

test("display-order isotope annotations shift the origin to the center of mass", () => {
  const result = principalAxes([1, 2].map((isotope, i) => ({ element: "H", isotope, x: i * 3, y: 0, z: 0 })));
  expect(result.coordinates[0][0]).toBeCloseTo(2, 9);
  expect(result.coordinates[1][0]).toBeCloseTo(-1, 9);
});
